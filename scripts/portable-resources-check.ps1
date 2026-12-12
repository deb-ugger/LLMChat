$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'build-incremental.ps1')
. (Join-Path $PSScriptRoot 'prepare-portable-resources.ps1')

$root = Split-Path -Parent $PSScriptRoot
$fixture = [IO.Path]::GetFullPath((Join-Path $root 'backend/build/portable-resource-fixture-20261212'))
if ((Test-Path -LiteralPath $fixture) -or !(Test-PortablePath $root $fixture)) {
    throw "Refusing to overwrite fixture path $fixture"
}
$portable = Join-Path $fixture 'mock-portable'
$resources = Join-Path $portable 'resources'
$source = Join-Path $fixture 'sources'
$cache = Join-Path $fixture 'records'
$script:BuildCacheRoot = $cache
$script:RunningNodes = @()
function Get-PortableDshProcesses { $script:RunningNodes }
function Write-ResourceFixture([string]$Path, [string]$Value) {
    if (!(Test-PortablePath $fixture $Path)) { throw "Invalid fixture file $Path" }
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path))
    [IO.File]::WriteAllText($Path, $Value)
}
function Assert-ResourceFile([string]$Path, [string]$Expected) {
    if (![IO.File]::Exists($Path) -or [IO.File]::ReadAllText($Path) -cne $Expected) { throw "Unexpected file: $Path" }
}
function Assert-ResourceGone([string]$Path) {
    if (Test-Path -LiteralPath $Path) { throw "Obsolete output remains: $Path" }
}
function New-DshFixture([string]$Version) {
    $directory = Join-Path $source $Version
    foreach ($file in Get-DshRuntimeFiles $directory) { Write-ResourceFixture $file $Version }
    Write-ResourceFixture (Join-Path $directory 'node_modules/test-package/dist/sub.js') $Version
    return $directory
}
try {
    $names = @('web-assets/ort/old[1].wasm','web-assets/ort/current.wasm','unity/edited.txt',
        'training/torch/hub/model.pth','training/train.py','wolf/module.dll','tools/custom.txt','web-assets/ocr/model.onnx')
    foreach ($name in $names) { Write-ResourceFixture (Join-Path $source $name) 'owned' }
    Copy-BuildTree $source $resources
    Update-PortableResources $portable $source $cache $script:BuildCopiedFiles
    $script:BuildCopiedFiles.Clear()
    foreach ($name in $names) {
        if ($name -ne 'web-assets/ort/current.wasm') { [IO.File]::Delete((Join-Path $source $name)) }
    }
    Write-ResourceFixture (Join-Path $portable 'config.ini') 'config'
    Write-ResourceFixture (Join-Path $resources 'web-assets/ort/extra.wasm') 'user'
    Write-ResourceFixture (Join-Path $resources 'unity/edited.txt') 'edits'
    $lockedPath = Join-Path $resources 'wolf/module.dll'
    $locked = [IO.File]::Open($lockedPath, 'Open', 'Read', 'None')
    try {
        Update-PortableResources $portable $source $cache $script:BuildCopiedFiles
        if (![IO.File]::Exists($lockedPath)) { throw 'Locked file removed' }
    } finally { $locked.Dispose() }
    Update-PortableResources $portable $source $cache $script:BuildCopiedFiles
    Assert-ResourceGone $lockedPath
    Assert-ResourceGone (Join-Path $resources 'web-assets/ort/old[1].wasm')
    Assert-ResourceGone (Join-Path $resources 'training/train.py')
    Assert-ResourceFile (Join-Path $resources 'web-assets/ort/current.wasm') 'owned'
    Assert-ResourceFile (Join-Path $resources 'unity/edited.txt') 'edits'
    Assert-ResourceFile (Join-Path $resources 'web-assets/ort/extra.wasm') 'user'
    Assert-ResourceFile (Join-Path $resources 'training/torch/hub/model.pth') 'owned'
    Assert-ResourceFile (Join-Path $resources 'web-assets/ocr/model.onnx') 'owned'
    Assert-ResourceFile (Join-Path $resources 'tools/custom.txt') 'owned'
    Assert-ResourceFile (Join-Path $portable 'config.ini') 'config'
    $external = Join-Path $fixture 'external'
    Write-ResourceFixture (Join-Path $external 'protected.txt') 'protected'
    $link = Join-Path $resources 'web-assets/redirect'
    New-Item -ItemType Junction -Path $link -Target $external | Out-Null
    try {
        $null = Remove-PublishedFile $portable $resources 'web-assets\redirect\protected.txt' (Get-PortableDigest (Join-Path $external 'protected.txt'))
        Assert-ResourceFile (Join-Path $external 'protected.txt') 'protected'
    } finally { [IO.Directory]::Delete($link, $false) }
    $bad = Join-Path $cache 'invalid.files'
    Save-PortableInventory $bad $resources @{ 'web-assets\..\..\config.ini' = ('A' * 64) }
    $refused = $false
    try { $null = Read-PortableInventory $bad $resources } catch { $refused = $true }
    if (!$refused) { throw 'Escaping inventory path accepted' }
    Write-Output 'PASS: obsolete resources, edits, user files, models, locks, junctions and malformed inventory.'

    $a = 'A' * 64; $b = 'B' * 64; $c = 'C' * 64
    $versions = Join-Path $resources 'dsh-runtime'
    $pointer = Join-Path $versions 'current.txt'
    $first = Join-Path $versions $a
    $second = Join-Path $versions $b
    $legacy = Join-Path $versions ('D' * 64)
    Write-ResourceFixture (Join-Path $legacy 'node_modules/.llmchat-lock') ('D' * 64)
    Publish-PortableDsh $portable (New-DshFixture $a) $cache $a
    Assert-ResourceFile $pointer $a
    $writeTime = [IO.File]::GetLastWriteTimeUtc($pointer)
    Publish-PortableDsh $portable (Join-Path $fixture 'no-source') $cache $a
    if ([IO.File]::GetLastWriteTimeUtc($pointer) -ne $writeTime) { throw 'Unchanged pointer rewritten' }
    Write-ResourceFixture (Join-Path $first 'node_modules/custom.txt') 'user'
    $script:RunningNodes = @([pscustomobject]@{ExecutablePath=(Join-Path $first 'node_modules/node-win-x64/bin/node.exe')})
    Publish-PortableDsh $portable (New-DshFixture $b) $cache $b
    Assert-ResourceFile $pointer $b
    Assert-ResourceFile (Join-Path $first 'node_modules/test-package/dist/sub.js') $a
    $script:RunningNodes = @()
    $lockedNode = [IO.File]::Open((Join-Path $first 'node_modules/node-win-x64/bin/node.exe'), 'Open', 'Read', 'None')
    try {
        Publish-PortableDsh $portable (Join-Path $fixture 'no-source') $cache $b
        Assert-ResourceFile (Join-Path $first 'node_modules/test-package/dist/sub.js') $a
    } finally { $lockedNode.Dispose() }
    $marker = Join-Path $first 'node_modules/.llmchat-lock'
    Write-ResourceFixture $marker 'unknown'
    Publish-PortableDsh $portable (Join-Path $fixture 'no-source') $cache $b
    Assert-ResourceFile (Join-Path $first 'node_modules/test-package/dist/sub.js') $a
    Write-ResourceFixture $marker $a
    Publish-PortableDsh $portable (Join-Path $fixture 'no-source') $cache $b
    Assert-ResourceFile (Join-Path $first 'node_modules/custom.txt') 'user'
    Assert-ResourceGone (Join-Path $first 'node_modules/test-package')
    Assert-ResourceGone (Join-Path $cache "dsh-$a.files")
    $refused = $false
    try { Publish-PortableDsh $portable (Join-Path $source $a) $cache $c } catch { $refused = $true }
    if (!$refused) { throw 'Incorrect source lock accepted' }
    Assert-ResourceFile $pointer $b
    Publish-PortableDsh $portable (New-DshFixture $c) $cache $c
    Assert-ResourceGone $second
    Assert-ResourceGone (Join-Path $cache "dsh-$b.files")
    Assert-ResourceFile (Join-Path $legacy 'node_modules/.llmchat-lock') ('D' * 64)
    Assert-ResourceFile $pointer $c
    Write-Output 'PASS: atomic DSH switch, no-op reuse, active runtime deferral, ownership and old inventory cleanup.'
} finally {
    if (Test-Path -LiteralPath $fixture) {
        $resolved = (Resolve-Path -LiteralPath $fixture).ProviderPath
        if ($resolved -ne $fixture -or !(Test-PortablePath $root $resolved) -or
            @(Get-ChildItem -LiteralPath $resolved -Recurse -Force -Attributes ReparsePoint).Count) { throw 'Unsafe fixture cleanup path' }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
