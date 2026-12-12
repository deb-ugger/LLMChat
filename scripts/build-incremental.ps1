# Use the same encoding before capturing native tools in parent and worker shells.
$buildUtf8 = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $buildUtf8
[Console]::OutputEncoding = $buildUtf8
$OutputEncoding = $buildUtf8
# MSBuild's localized banner can otherwise use the Windows ANSI code page.
$env:VSLANG = '1033'
$env:DOTNET_CLI_UI_LANGUAGE = 'en-US'
$env:DOTNET_CLI_FORCE_UTF8_ENCODING = 'true'
# Shared by the build entry points; cache files contain metadata only.
$script:BuildCacheRoot = Join-Path (Split-Path -Parent $PSScriptRoot) 'backend\build\incremental'
$script:BuildCopiedFiles = [Collections.Generic.List[string]]::new()
function Get-FrontendPresetInputs([string]$ProjectRoot) {
    # Imported outside frontend/src by llamaRuntimeStatus.ts.
    Join-Path $ProjectRoot 'docs/presets/game-default-qwen4-20261208.json'
    Join-Path $ProjectRoot 'docs/presets/game-japanese-r18-qwen4-20261208.json'
}
function Get-BuildFiles([string[]]$Paths) {
    foreach ($path in $Paths) {
        if (!(Test-Path -LiteralPath $path)) { continue }
        $item = Get-Item -LiteralPath $path
        if (!$item.PSIsContainer) { $item; continue }
        $pending = [Collections.Generic.Stack[IO.DirectoryInfo]]::new(); $pending.Push($item)
        while ($pending.Count) {
            foreach ($child in $pending.Pop().EnumerateFileSystemInfos()) {
                if ($child -is [IO.DirectoryInfo]) { if ($child.Name -notin @('bin','obj','node_modules','.git','target','tests')) { $pending.Push($child) } }
                else { $child }
            }
        }
    }
}
function Get-BuildInventory([string[]]$Paths, [switch]$Inputs) {
    # The Windows PowerShell and pwsh collation rules differ for punctuation in
    # paths. Use the same ordering for every producer and consumer of the cache.
    $files = [Collections.Generic.SortedDictionary[string,IO.FileInfo]]::new([StringComparer]::Ordinal)
    foreach ($file in Get-BuildFiles $Paths) { $files[$file.FullName] = $file }
    $hasher = if ($Inputs) { [Security.Cryptography.SHA256]::Create() }
    try {
        $rows = @(foreach ($file in $files.Values) {
            $digest = ''
            if ($Inputs -and ($file.Name -like '.env*' -or $file.Extension -in @('.ts','.tsx','.js','.mjs','.cjs','.css','.html','.cs','.csproj','.json','.toml','.ps1','.cmd','.py','.txt','.props','.targets','.rs','.lock'))) {
                $stream = [IO.File]::OpenRead($file.FullName)
                try { $digest = [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-','') }
                finally { $stream.Dispose() }
            }
            $stamp = if ($digest) { 0 } else { $file.LastWriteTimeUtc.Ticks }
            '{0}|{1}|{2}|{3}' -f $file.FullName,$file.Length,$stamp,$digest
        })
        return ($rows -join "`n")
    } finally {
        if ($hasher) { $hasher.Dispose() }
    }
}
function Get-BuildDifference([string]$Before, [string]$After) {
    $saved = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    foreach ($row in ($Before -split "`n")) {
        if ($row) { $saved[$row.Split('|')[0]] = $row }
    }
    $changes = @(foreach ($row in ($After -split "`n")) {
        if (!$row) { continue }
        $file = $row.Split('|')[0]
        if (!$saved.ContainsKey($file)) { "added $file" }
        elseif ($saved[$file] -cne $row) { "changed $file" }
        [void]$saved.Remove($file)
    })
    $changes += @($saved.Keys | ForEach-Object { "removed $_" })
    $extra = if ($changes.Count -gt 5) { " (+$($changes.Count - 5) more)" } else { '' }
    return (($changes | Select-Object -First 5) -join ', ') + $extra
}

function Test-BuildCache([string]$Name, [string[]]$Inputs, [string[]]$Outputs, [string]$Identity) {
    $script:BuildCacheReason = 'no saved inventory'
    $path = Join-Path $script:BuildCacheRoot "$Name.json"
    if (!(Test-Path -LiteralPath $path)) { return $false }
    try { $saved = [IO.File]::ReadAllText($path) | ConvertFrom-Json } catch {
        $script:BuildCacheReason = 'unreadable inventory'
        return $false
    }
    if ($saved.identity -cne $Identity) { $script:BuildCacheReason = 'toolchain, environment or target changed'; return $false }
    foreach ($output in $Outputs) {
        if (!(Test-Path -LiteralPath $output)) { $script:BuildCacheReason = "missing output $output"; return $false }
    }
    $current = Get-BuildInventory $Inputs -Inputs
    if ($saved.inputs -cne $current) {
        $script:BuildCacheReason = 'inputs: ' + (Get-BuildDifference $saved.inputs $current)
        return $false
    }
    $current = Get-BuildInventory $Outputs
    if ($saved.outputs -cne $current) {
        $script:BuildCacheReason = 'outputs: ' + (Get-BuildDifference $saved.outputs $current)
        return $false
    }
    $script:BuildCacheReason = 'unchanged'
    return $true
}
function Get-DshRuntimeFiles([string]$Directory) {
    foreach ($relative in @('node_modules/.llmchat-lock', 'node_modules/node-win-x64/bin/node.exe',
        'node_modules/node-win-x64/LICENSE', 'node_modules/@deepseek-ai/dsh/lib/bin.js')) {
        Join-Path $Directory $relative
    }
}
function Save-BuildCache([string]$Name, [string[]]$Inputs, [string[]]$Outputs, [string]$Identity) {
    foreach ($output in $Outputs) { if (!(Test-Path -LiteralPath $output)) { throw "Missing build output: $output" } }
    New-Item -ItemType Directory -Path $script:BuildCacheRoot -Force | Out-Null
    $value = @{ identity=$Identity; inputs=(Get-BuildInventory $Inputs -Inputs); outputs=(Get-BuildInventory $Outputs) } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText((Join-Path $script:BuildCacheRoot "$Name.json"),$value,[Text.UTF8Encoding]::new($false))
}
function Copy-BuildFile([string]$Source, [string]$Destination) {
    $from = Get-Item -LiteralPath $Source
    if (Test-Path -LiteralPath $Destination -PathType Container) { $Destination = Join-Path $Destination $from.Name }
    $to = Get-Item -LiteralPath $Destination -ErrorAction SilentlyContinue
    if ($to -and $to.Length -eq $from.Length -and $to.LastWriteTimeUtc.Ticks -eq $from.LastWriteTimeUtc.Ticks) { return }
    New-Item -ItemType Directory -Path (Split-Path -Parent $Destination) -Force | Out-Null
    Copy-Item -LiteralPath $Source -Destination $Destination -Force
    $script:BuildCopiedFiles.Add([IO.Path]::GetFullPath($Destination))
}
function Copy-BuildTree([string]$Source, [string]$Destination) {
    $prefix = (Get-Item -LiteralPath $Source).FullName.TrimEnd('\') + '\'
    foreach ($file in Get-ChildItem -LiteralPath $Source -Recurse -File) { Copy-BuildFile $file.FullName (Join-Path $Destination $file.FullName.Substring($prefix.Length)) }
}
function Get-BuildParallelism {
    $cpu = [Environment]::ProcessorCount
    try {
        $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
        $free = [double]$os.FreePhysicalMemory / 1MB
        # Keep 2 GiB available, allow one job per 1.75 GiB of remaining RAM.
        # Also respect commit headroom on systems with a small pagefile.
        if ($null -ne $os.FreeVirtualMemory) { $free = [Math]::Min($free, [double]$os.FreeVirtualMemory / 1MB) }
        $jobs = [Math]::Max(1, [Math]::Min(4, [int][Math]::Floor(($free - 2) / 1.75)))
        $reason = ('available={0:N1} GiB, cpu={1}' -f $free,$cpu)
    } catch { $jobs = 2; $reason = 'memory query unavailable' }
    [pscustomobject]@{ Count=[Math]::Min($cpu,$jobs); Reason=$reason }
}
function Get-BuildJobs { (Get-BuildParallelism).Count }
