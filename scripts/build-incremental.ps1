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
function Test-BuildCache([string]$Name, [string[]]$Inputs, [string[]]$Outputs, [string]$Identity) {
    $path = Join-Path $script:BuildCacheRoot "$Name.json"
    if (!(Test-Path -LiteralPath $path)) { return $false }
    try { $saved = [IO.File]::ReadAllText($path) | ConvertFrom-Json } catch { return $false }
    foreach ($output in $Outputs) { if (!(Test-Path -LiteralPath $output)) { return $false } }
    return $saved.identity -ceq $Identity -and $saved.inputs -ceq (Get-BuildInventory $Inputs -Inputs) -and $saved.outputs -ceq (Get-BuildInventory $Outputs)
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
function Get-BuildJobs {
    $cpu = [Environment]::ProcessorCount
    try { $freeGB = (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).FreePhysicalMemory / 1MB; return [Math]::Max(1,[Math]::Min(4,[Math]::Min($cpu,[Math]::Floor($freeGB / 3)))) }
    catch { return [Math]::Max(1,[Math]::Min(2,$cpu)) }
}
