# Portable publication records live outside the distributed application. A copy
# without records never authorizes removing pre-existing files.
function Test-PortablePath([string]$Root, [string]$Path) {
    $base = [IO.Path]::GetFullPath($Root).TrimEnd('\')
    $item = [IO.Path]::GetFullPath($Path)
    if (!$item.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase)) { return $false }
    while ($item.Length -ge $base.Length) {
        if (([IO.Directory]::Exists($item) -or [IO.File]::Exists($item)) -and
            ([IO.File]::GetAttributes($item) -band [IO.FileAttributes]::ReparsePoint)) { return $false }
        $item = [IO.Path]::GetDirectoryName($item)
    }
    return $true
}

function Write-PortableRecord([string]$Path, [string]$Content) {
    $directory = [IO.Path]::GetDirectoryName($Path)
    [void][IO.Directory]::CreateDirectory($directory)
    $pending = [IO.Path]::Combine($directory, [IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($pending, $Content, [Text.UTF8Encoding]::new($false))
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($pending, $Path, [NullString]::Value) }
        else { [IO.File]::Move($pending, $Path) }
    } finally {
        if ([IO.File]::Exists($pending)) { [IO.File]::Delete($pending) }
    }
}

function Read-PortableInventory([string]$Path, [string]$Base) {
    $files = @{}
    if (![IO.File]::Exists($Path)) { return $files }
    if (!(Test-PortablePath ([IO.Path]::GetDirectoryName($Path)) $Path)) { throw "Linked portable inventory: $Path" }
    $lines = [IO.File]::ReadAllLines($Path)
    if ($lines[0] -ne "LLMChat-1|$Base") { throw "Invalid portable inventory root: $Path" }
    for ($i = 1; $i -lt $lines.Length; $i++) {
        $pair = $lines[$i].Split('|')
        if ($pair.Length -ne 2 -or $pair[0] -notmatch '^[A-F0-9]{64}$' -or !$pair[1] -or
            $pair[1] -match '[:/]|^\\|(?:^|\\)\.{1,2}(?:\\|$)|[. ](?:\\|$)') {
            throw "Invalid portable inventory entry in $Path"
        }
        $files[$pair[1]] = $pair[0]
    }
    return $files
}

function Save-PortableInventory([string]$Path, [string]$Base, [hashtable]$Files) {
    $lines = [Text.StringBuilder]::new()
    [void]$lines.AppendLine("LLMChat-1|$Base")
    foreach ($name in $Files.Keys) { [void]$lines.AppendLine($Files[$name] + '|' + $name) }
    Write-PortableRecord $Path $lines.ToString()
}

function Get-PortableDigest([string]$Path, [switch]$Exclusive) {
    $hash = [Security.Cryptography.SHA256]::Create()
    $share = if ($Exclusive) { [IO.FileShare]::None } else { [IO.FileShare]::Read }
    try {
        $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
        try { return [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose() }
    } finally { $hash.Dispose() }
}

function Test-PortableDirectoryEmpty([string]$Path) {
    $children = [IO.Directory]::EnumerateFileSystemEntries($Path).GetEnumerator()
    try { return !$children.MoveNext() } finally { $children.Dispose() }
}

# Return false only for a retryable file lock or access failure. Modified and
# linked files lose ownership so later updates will leave them alone.
function Remove-PublishedFile([string]$Portable, [string]$Base, [string]$Relative, [string]$Digest) {
    $path = [IO.Path]::GetFullPath([IO.Path]::Combine($Base, $Relative))
    if (!$path.StartsWith($Base + '\', [StringComparison]::OrdinalIgnoreCase)) { throw "Invalid portable resource path: $Relative" }
    try {
        if (![IO.File]::Exists($path)) { return $true }
        if (!(Test-PortablePath $Portable $path) -or (Get-PortableDigest $path -Exclusive) -ne $Digest) {
            Write-Warning "Preserved changed or linked portable file: $path"
            return $true
        }
        [IO.File]::Delete($path)
        $directory = [IO.Path]::GetDirectoryName($path)
        while ($directory.Length -gt $Base.Length -and (Test-PortableDirectoryEmpty $directory)) {
            [IO.Directory]::Delete($directory, $false)
            $directory = [IO.Path]::GetDirectoryName($directory)
        }
        return $true
    } catch {
        Write-Warning "Deferred portable cleanup for $path ($($_.Exception.Message))"
        return $false
    }
}

function Test-PublishedResourceName([string]$Name) {
    return $Name -match '^(?:web-assets|ffmpeg|unity|wolf|training)\\' -and
        $Name -notmatch '\\(?:torch|models|ocr-models|cache)\\|\.(?:onnx|gguf|pth|pt|safetensors)$'
}

function Update-PortableResources([string]$Portable, [string]$Source, [string]$Cache, $Copied) {
    $base = [IO.Path]::GetFullPath((Join-Path $Portable 'resources'))
    $inventory = Join-Path $Cache 'resources.files'
    $files = Read-PortableInventory $inventory $base
    $changed = $false
    foreach ($relative in @($files.Keys)) {
        if (!(Test-PublishedResourceName $relative)) { throw "Unexpected portable resource entry: $relative" }
        $group = $relative.Split('\')[0]
        if (![IO.Directory]::Exists([IO.Path]::Combine($Source, $group)) -or [IO.File]::Exists([IO.Path]::Combine($Source, $relative))) { continue }
        if (Remove-PublishedFile $Portable $base $relative $files[$relative]) {
            $files.Remove($relative)
            $changed = $true
        }
    }
    # The normal copy pass already records exact writes. Do not scan portable
    # data, rediscover files by name or re-hash unchanged resources.
    foreach ($path in $Copied) {
        if (!$path.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase)) { continue }
        $relative = $path.Substring($base.Length + 1)
        if (!(Test-PublishedResourceName $relative) -or !(Test-PortablePath $Portable $path)) { continue }
        $files[$relative] = Get-PortableDigest $path
        $changed = $true
    }
    if ($changed) { Save-PortableInventory $inventory $base $files }
}

function Get-PublishedDshFiles([string]$Modules, [string]$Destination) {
    $files = @{}
    $repair = [IO.Directory]::Exists($Destination)
    $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $pending.Push([IO.DirectoryInfo]::new($Modules))
    while ($pending.Count) {
        foreach ($item in $pending.Pop().EnumerateFileSystemInfos()) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            if ($item -is [IO.DirectoryInfo]) { $pending.Push($item); continue }
            if ($item.Name -ne '.llmchat-lock') {
                $name = $item.FullName.Substring($Modules.Length + 1)
                if ($repair -and !(Test-PortablePath $Destination ([IO.Path]::Combine($Destination, $name)))) {
                    throw "Linked destination for DSH component: $name"
                }
                $files[$name] = Get-PortableDigest $item.FullName
            }
        }
    }
    return $files
}

function Get-PortableDshProcesses {
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -Property ExecutablePath,CommandLine -ErrorAction Stop
}

function Remove-PreviousDsh([string]$Portable, [string]$Cache, [string]$Current) {
    $root = Join-Path $Portable 'resources/dsh-runtime'
    if (![IO.Directory]::Exists($Cache)) { return }
    $checkedProcesses = $false
    foreach ($inventory in [IO.Directory]::EnumerateFiles($Cache, 'dsh-*.files')) {
        if ([IO.Path]::GetFileName($inventory) -notmatch '^dsh-([0-9A-F]{64})\.files$') { continue }
        $version = $Matches[1]
        if ($version -eq $Current) { continue }
        $folder = Join-Path $root $version
        $modules = Join-Path $folder 'node_modules'
        $marker = Join-Path $modules '.llmchat-lock'
        if (!(Test-PortablePath $Portable $marker)) { continue }
        if (![IO.Directory]::Exists($folder)) {
            $null = Read-PortableInventory $inventory $modules
            [IO.File]::Delete($inventory)
            continue
        }
        if (![IO.File]::Exists($marker)) { continue }
        if (!$checkedProcesses) {
            try { $nodes = @(Get-PortableDshProcesses) }
            catch { Write-Warning "DSH runtime cleanup deferred: $($_.Exception.Message)"; return }
            $checkedProcesses = $true
        }
        $inUse = $nodes | Where-Object {
            ([string]$_.ExecutablePath).StartsWith($folder + '\', [StringComparison]::OrdinalIgnoreCase) -or
            ([string]$_.CommandLine).Replace('/','\').IndexOf($folder + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0
        } | Select-Object -First 1
        if ($inUse) { Write-Warning "Preserved active DSH runtime: $version"; continue }
        try {
            if ([IO.File]::ReadAllText($marker).Trim() -ne $version) { continue }
            foreach ($entry in Get-DshRuntimeFiles $folder) {
                if ([IO.File]::Exists($entry)) {
                    if (!(Test-PortablePath $Portable $entry)) { throw "Linked entry: $entry" }
                    [IO.File]::Open($entry, 'Open', 'Read', 'None').Dispose()
                }
            }
        } catch { Write-Warning "Preserved unavailable DSH runtime $version ($($_.Exception.Message))"; continue }
        $files = Read-PortableInventory $inventory $modules
        $pending = @{}
        foreach ($relative in $files.Keys) {
            if (!(Remove-PublishedFile $Portable $modules $relative $files[$relative])) { $pending[$relative] = $files[$relative] }
        }
        if ($pending.Count) {
            if ($pending.Count -ne $files.Count) { Save-PortableInventory $inventory $modules $pending }
            continue
        }
        [IO.File]::Delete($marker)
        [IO.File]::Delete($inventory)
        foreach ($directory in @($modules, $folder)) {
            if (Test-PortableDirectoryEmpty $directory) { [IO.Directory]::Delete($directory, $false) }
        }
        Write-Output "Retired managed DSH runtime: $version"
    }
}

function Publish-PortableDsh([string]$Portable, [string]$Source, [string]$Cache, [string]$Version) {
    if ($Version -notmatch '^[0-9A-F]{64}$') { throw 'Invalid DSH package lock digest.' }
    $root = Join-Path $Portable 'resources/dsh-runtime'
    $pointer = Join-Path $root 'current.txt'
    $destination = Join-Path $root $Version
    $modules = Join-Path $destination 'node_modules'
    $marker = Join-Path $modules '.llmchat-lock'
    if (!(Test-PortablePath $Portable $pointer) -or !(Test-PortablePath $Portable $marker)) { throw 'Linked DSH runtime path.' }
    $inventory = Join-Path $Cache "dsh-$Version.files"
    $activate = ![IO.File]::Exists($pointer) -or [IO.File]::ReadAllText($pointer).Trim() -ne $Version
    $missing = Get-DshRuntimeFiles $destination | Where-Object { ![IO.File]::Exists($_) } | Select-Object -First 1
    if ($missing -or [IO.File]::ReadAllText($marker).Trim() -ne $Version -or ($activate -and ![IO.File]::Exists($inventory))) {
        $sourceModules = Join-Path $Source 'node_modules'
        if ([IO.File]::ReadAllText((Join-Path $sourceModules '.llmchat-lock')).Trim() -ne $Version) { throw 'DSH source version mismatch.' }
        $files = Get-PublishedDshFiles $sourceModules $modules
        & robocopy.exe $sourceModules $modules /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XJ /XF '.llmchat-lock'
        if ($LASTEXITCODE -ge 8) { throw "Unable to copy DeepSeek Harness (robocopy $LASTEXITCODE)." }
        $missing = Get-DshRuntimeFiles $destination | Where-Object { $_ -ne $marker -and ![IO.File]::Exists($_) } | Select-Object -First 1
        if ($missing) { throw 'Incomplete DSH runtime publication.' }
        Save-PortableInventory $inventory $modules $files
        Copy-BuildFile (Join-Path $sourceModules '.llmchat-lock') $marker
        if ([IO.File]::ReadAllText($marker).Trim() -ne $Version) { throw 'Incomplete DSH runtime publication.' }
    }
    if ($activate) {
        Write-PortableRecord $pointer $Version
    }
    Remove-PreviousDsh $Portable $Cache $Version
}
