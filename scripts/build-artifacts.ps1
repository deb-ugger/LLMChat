# Never traverse a junction in an output tree. Only generated files with known
# names are candidates; user data also lives in release/ and dist-portable/.
function Test-ArtifactDirectory([string]$Root, [string]$Directory) {
    $rootPath = [IO.Path]::GetFullPath($Root).TrimEnd('\')
    $path = [IO.Path]::GetFullPath($Directory).TrimEnd('\')
    if (!$path.StartsWith($rootPath + '\',[StringComparison]::OrdinalIgnoreCase)) { return $false }
    while ($path -ne $rootPath) {
        if (![IO.Directory]::Exists($path) -or ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint)) { return $false }
        $path = [IO.Path]::GetDirectoryName($path)
    }
    return $true
}

function Remove-BuildArtifacts([string]$Root, [string]$TargetRoot, [hashtable]$Libraries, [switch]$ReleaseBuilt, [switch]$TestBuilt) {
    $stats = @{ Files=0; Bytes=0L; Failed=0 }
    function Remove-GeneratedItem([IO.FileSystemInfo]$Entry) {
        try {
            if ($Entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked output skipped" }
            if ($Entry -is [IO.DirectoryInfo]) {
                foreach ($child in $Entry.GetFileSystemInfos()) { Remove-GeneratedItem $child }
                $Entry.Delete()
            } else {
                $size = $Entry.Length
                $Entry.Delete()
                $stats.Files++
                $stats.Bytes += $size
            }
        } catch {
            $stats.Failed++
            Write-Warning "Build artifact kept: $($Entry.FullName) - $($_.Exception.Message)"
        }
    }
    $logs = Join-Path $Root 'backend/build/incremental/logs'
    if (Test-ArtifactDirectory $Root $logs) {
        foreach ($file in ([IO.DirectoryInfo]$logs).EnumerateFiles('build-*')) {
            if ($file.Name -match '^build-(?:speed-)?\d{8}-\d{6}-\d{3}-\d+\.(?:log|cargo\.html|temp-cleanup\.json)$') {
                Remove-GeneratedItem $file
            }
        }
    }
    $cache = Split-Path -Parent $logs
    if (Test-ArtifactDirectory $Root $cache) {
        foreach ($file in ([IO.DirectoryInfo]$cache).EnumerateFiles('integration-frontend-*.json')) {
            if ($file.Name -match '^integration-frontend-[a-f0-9]{64}\.json$') { Remove-GeneratedItem $file }
        }
    }
    # External/shared Cargo targets can belong to more than one checkout.
    $owned = Join-Path $Root 'frontend/src-tauri/target'
    if ($TargetRoot -and [IO.Path]::GetFullPath($TargetRoot) -eq [IO.Path]::GetFullPath($owned)) {
        $timings = Join-Path $owned 'cargo-timings'
        if (Test-ArtifactDirectory $Root $timings) {
            foreach ($file in ([IO.DirectoryInfo]$timings).EnumerateFiles('cargo-timing-*.html')) {
                if ($file.Name -match '^cargo-timing-\d{8}T\d{6,9}Z(?:-[a-f0-9]{16})?\.html$') { Remove-GeneratedItem $file }
            }
        }
        $deps = Join-Path $owned 'release/deps'
        if ($ReleaseBuilt -and $Libraries.Count -and (Test-ArtifactDirectory $Root $deps)) {
            foreach ($file in ([IO.DirectoryInfo]$deps).EnumerateFiles('*llmchat*')) {
                if ($file.Name -match '^(libllmchat_(?:lib|native_ocr|file_core|speech_core|model_runtime))-([a-f0-9]{16})\.(?:rlib|rmeta)$' -and
                    $Libraries.ContainsKey($Matches[1]) -and $Libraries[$Matches[1]] -ne $Matches[2]) {
                    Remove-GeneratedItem $file
                }
            }
        }
        # Rust dep-info records exactly the compressed assets embedded by
        # tauri-codegen. Do not prune a partial or unrecognised dependency file.
        $build = Join-Path $owned 'release/build'
        $manifest = Join-Path $deps 'llmchat.d'
        if ($ReleaseBuilt -and (Test-ArtifactDirectory $Root $build) -and
            (Test-ArtifactDirectory $Root $deps) -and [IO.File]::Exists($manifest)) {
            $assetPattern = '[a-f0-9]{64}(?:\.[A-Za-z0-9_-]+)?'
            $keep = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            $pattern = '(llmchat-[a-f0-9]{16})[\\/]out[\\/]tauri-codegen-assets[\\/](' + $assetPattern + '):$'
            $recognized = $true
            foreach ($line in [IO.File]::ReadAllLines($manifest)) {
                if (!$line.EndsWith(':') -or !$line.Contains('tauri-codegen-assets')) { continue }
                if ($line -notmatch $pattern) { $recognized = $false; break }
                $dir = Join-Path $build "$($Matches[1])\out\tauri-codegen-assets"
                $file = Join-Path $dir $Matches[2]
                if (![IO.File]::Exists($file)) { $recognized = $false; break }
                [void]$keep.Add($file)
            }
            if ($recognized -and $keep.Count) {
                foreach ($folder in ([IO.DirectoryInfo]$build).EnumerateDirectories('llmchat-*')) {
                    if ($folder.Name -notmatch '^llmchat-[a-f0-9]{16}$') { continue }
                    $assets = Join-Path $folder.FullName 'out\tauri-codegen-assets'
                    if (!(Test-ArtifactDirectory $Root $assets)) { continue }
                    foreach ($file in ([IO.DirectoryInfo]$assets).EnumerateFiles()) {
                        if (!$keep.Contains($file.FullName) -and $file.Name -match ('^' + $assetPattern + '$')) {
                            Remove-GeneratedItem $file
                        }
                    }
                }
            } else { Write-Warning 'No complete Tauri dependency list; keeping existing embedded asset cache.' }
        }
        # Only a fresh Cargo test-artifact record identifies the executable to keep.
        if ($TestBuilt -and $Libraries['test'] -and (Test-ArtifactDirectory $Root $deps)) {
            foreach ($file in ([IO.DirectoryInfo]$deps).EnumerateFiles('llmchat_*-*')) {
                if ($file.Name -match '^(llmchat_(?:lib|native_ocr|file_core|speech_core|model_runtime))-([a-f0-9]{16})\.(?:exe|pdb|exp|lib)$') {
                    $key = if ($Matches[1] -eq 'llmchat_lib') { 'test' } else { $Matches[1] }
                    if ($Libraries[$key] -and $Matches[2] -ne $Libraries[$key]) { Remove-GeneratedItem $file }
                }
            }
        }
        # Release incremental compilation was retired after MSVC link failures.
        $incremental = Join-Path $owned 'release/incremental'
        if ($ReleaseBuilt -and !$env:CARGO_INCREMENTAL -and !$env:CARGO_PROFILE_RELEASE_INCREMENTAL -and
            (Test-ArtifactDirectory $Root $incremental) -and
            ([IO.File]::ReadAllText((Join-Path $Root 'frontend/src-tauri/Cargo.toml')) -match '(?m)^incremental\s*=\s*false\s*$')) {
            foreach ($folder in ([IO.DirectoryInfo]$incremental).EnumerateDirectories()) {
                if ($folder.Name -match '^(?:llmchat(?:_lib|_native_ocr|_file_core|_speech_core|_model_runtime)?|build_script_build)-[a-z0-9]{13}$') {
                    Remove-GeneratedItem $folder
                }
            }
        }
    }
    return [pscustomobject]$stats
}

function Publish-FrontendAssets([string]$PreviewRoot, [string]$Source) {
    if (!(Test-Path -LiteralPath (Join-Path $Source 'index.html') -PathType Leaf)) { throw 'Missing compiled frontend entry.' }
    $pointer = Join-Path $PreviewRoot 'active-version'
    $current = if ([IO.File]::Exists($pointer)) { [IO.File]::ReadAllText($pointer).Trim() }
    # Keep the active snapshot stable during the copy. No new version directories on repeated builds.
    $version = if ($current -eq 'llmchat-a') { 'llmchat-b' } else { 'llmchat-a' }
    $folder = Join-Path $PreviewRoot "versions\$version"
    $marker = Join-Path $folder '.llmchat-preview'
    if (Test-Path -LiteralPath $folder) {
        if (!(Test-ArtifactDirectory $PreviewRoot $folder) -or ![IO.File]::Exists($marker)) { throw "Not a managed preview: $folder" }
        $pendingFolders = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
        $pendingFolders.Push([IO.DirectoryInfo]$folder)
        while ($pendingFolders.Count) {
            foreach ($file in $pendingFolders.Pop().GetFileSystemInfos()) {
                if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked preview file: $file" }
                if ($file -is [IO.DirectoryInfo]) { $pendingFolders.Push($file) }
            }
        }
        # Use the previous manifest to prune only superseded generated assets.
        foreach ($relative in [IO.File]::ReadAllLines($marker)) {
            $destination = [IO.Path]::GetFullPath((Join-Path $folder $relative))
            if (!$destination.StartsWith([IO.Path]::GetFullPath($folder)+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid preview inventory.' }
            if (![IO.File]::Exists((Join-Path $Source $relative)) -and [IO.File]::Exists($destination)) {
                if (!(Test-ArtifactDirectory $PreviewRoot ([IO.Path]::GetDirectoryName($destination)))) { throw 'Linked preview directory.' }
                Remove-Item -LiteralPath $destination -ErrorAction Stop
            }
        }
    } else {
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
        if (!(Test-ArtifactDirectory $PreviewRoot $folder)) { throw 'Invalid preview output.' }
    }
    $files = @(Get-ChildItem -LiteralPath $Source -Recurse -File | ForEach-Object { $_.FullName.Substring($Source.TrimEnd('\').Length+1) })
    [IO.File]::WriteAllLines($marker,[string[]]$files)
    Copy-BuildTree $Source $folder
    $pending = Join-Path $PreviewRoot 'active-version.tmp'
    [IO.File]::WriteAllText($pending,$version,[Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($pointer)) { [IO.File]::Replace($pending,$pointer,(Join-Path $PreviewRoot 'previous-version')) }
    else { [IO.File]::Move($pending,$pointer) }
    return $version
}
