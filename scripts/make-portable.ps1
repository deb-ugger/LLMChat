[CmdletBinding()]
param([switch]$BackendOnly, [switch]$Distribution)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "build-incremental.ps1")
. (Join-Path $PSScriptRoot "prepare-portable-resources.ps1")
$root = Split-Path -Parent $PSScriptRoot
# Prefer CARGO_TARGET_DIR when set (Cursor sandbox may redirect builds).
$targetRoot = if ($env:CARGO_TARGET_DIR -and (Test-Path $env:CARGO_TARGET_DIR)) {
    $env:CARGO_TARGET_DIR
} else {
    Join-Path $root "frontend\src-tauri\target"
}
$release = Join-Path $targetRoot "release"
$out = Join-Path $root "dist-portable"
$exe = Join-Path $release "llmchat.exe"

$sidecarNamed = Join-Path $root 'frontend/src-tauri/binaries/llmchat-backend-x86_64-pc-windows-msvc.exe'
$sidecarRelease = Join-Path $release 'llmchat-backend.exe'

function Stop-PortableProcesses {
    . (Join-Path $PSScriptRoot 'stop-project-processes.ps1')
    $paths = @('llmchat.exe','llmchat-backend.exe','llmchat-backend-x86_64-pc-windows-msvc.exe') |
        ForEach-Object { Join-Path $out $_ }
    Stop-ProjectProcesses -ExecutablePaths $paths -CloseTimeoutSeconds 60
}

function Publish-PortableWorkers {
    $prepare = Join-Path $PSScriptRoot 'prepare-workers.ps1'
    if ([IO.File]::Exists($exe)) { & $prepare -Profile release }
    $changed = & $prepare -Destination $out
    if ($changed) { $script:BuildCopiedFiles.Add($changed) }
}

function Publish-PortableBackend([string]$Source) {
    Copy-BuildFile $Source (Join-Path $out 'llmchat-backend-x86_64-pc-windows-msvc.exe')
    Copy-BuildFile $Source (Join-Path $out 'llmchat-backend.exe')
}

function Write-PortableUpdateManifest {
    New-Item -ItemType Directory -Path $script:BuildCacheRoot -Force | Out-Null
    ConvertTo-Json -InputObject @($script:BuildCopiedFiles) |
        Set-Content -LiteralPath (Join-Path $script:BuildCacheRoot 'portable-updated-files.json') -Encoding UTF8
    Write-Output ('Updated {0} program/resource files.' -f $script:BuildCopiedFiles.Count)
}

# Distribution is explicit: a local app update must retain its installed venv.
function Remove-PortableTrainingRuntime {
    $outputItem = Get-Item -LiteralPath $out
    if ($outputItem.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Portable output must not be a linked directory: $out" }
    $outputRoot = [IO.Path]::GetFullPath($outputItem.FullName).TrimEnd('\')
    $runtimeNames = @('training-venv', 'training-venv-cache', 'training-venv-tmp')
    $logNames = @('training-logs', 'training-venv-logs')
    $targets = @()
    foreach ($name in @($runtimeNames + $logNames)) {
        $path = [IO.Path]::GetFullPath((Join-Path $outputRoot $name))
        if (!(Test-Path -LiteralPath $path)) { continue }
        $item = Get-Item -LiteralPath $path -Force
        $resolved = (Resolve-Path -LiteralPath $path).ProviderPath
        if (!$resolved.StartsWith($outputRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or
            !$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Refusing a training runtime path outside the portable output: $path"
        }
        if (@(Get-ChildItem -LiteralPath $path -Recurse -Force -Attributes ReparsePoint).Count) {
            throw "Training runtime contains linked entries; inspect it before distribution: $path"
        }
        $targets += [pscustomobject]@{ Name = $name; Path = $resolved }
    }
    $savedLogs = Join-Path $root ('tmp/portable-runtime-logs/{0:yyyyMMdd-HHmmss-fff}-{1}' -f (Get-Date), $PID)
    foreach ($target in $targets) {
        if ($target.Name -in $logNames) {
            New-Item -ItemType Directory -Path $savedLogs -Force | Out-Null
            $destination = [IO.Path]::GetFullPath((Join-Path $savedLogs $target.Name))
            $savedRoot = [IO.Path]::GetFullPath((Join-Path $root 'tmp/portable-runtime-logs')).TrimEnd('\') + '\'
            if (!$destination.StartsWith($savedRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Runtime log destination is outside the build records directory.' }
            Move-Item -LiteralPath $target.Path -Destination $destination
            Write-Output "Excluded runtime logs (preserved): $($target.Path) -> $destination"
        } else {
            Remove-Item -LiteralPath $target.Path -Recurse -Force
            Write-Output "Excluded training runtime: $($target.Path)"
        }
    }
    if (@(Get-ChildItem -LiteralPath $outputRoot -Directory -Force -Filter 'training-venv*').Count) {
        throw 'Portable distribution still contains training-venv* directories; inspect the remaining entries.'
    }
}

if ($Distribution -and $BackendOnly) { throw 'A distribution requires a full portable package, not a backend-only update.' }

if ($BackendOnly) {
    if (!(Test-Path -LiteralPath (Join-Path $out 'llmchat.exe') -PathType Leaf)) { throw 'A full portable desktop build is required before updating just the backend.' }
    if (!(Test-Path -LiteralPath $sidecarNamed -PathType Leaf)) { throw "Missing freshly built backend: $sidecarNamed" }
    Stop-PortableProcesses
    Publish-PortableWorkers
    Publish-PortableBackend $sidecarNamed
    Write-PortableUpdateManifest
    return
}

if (-not (Test-Path $exe)) {
    Write-Error "Build Tauri first: cd frontend; npm run tauri -- build (missing $exe)"
}
Write-Output "Using release binary: $exe ($(Get-Item $exe | Select-Object -ExpandProperty LastWriteTime))"

$webAssets = Join-Path $root 'frontend\src-tauri\resources\web-assets'
foreach ($group in @('ocr', 'ort', 'manga-ort', 'wtp', 'mosaic-detector')) {
    if (!(Test-Path -LiteralPath (Join-Path $webAssets $group) -PathType Container)) {
        throw "Run the frontend build before packaging (missing runtime assets: $group)."
    }
}

$training = Join-Path $root 'frontend/src-tauri/resources/training'
$trainingScripts = @('region_classifier.py', 'train-mosaic-region-classifier.py', 'training-results.py')
$missingTrainingScript = $trainingScripts | Where-Object {
    !(Test-Path -LiteralPath (Join-Path $training $_) -PathType Leaf)
} | Select-Object -First 1
if ($missingTrainingScript) {
    & (Join-Path $PSScriptRoot 'prepare-training.ps1') -Destination $training
}
if (!(Test-Path -LiteralPath (Join-Path $training 'requirements.txt') -PathType Leaf)) { throw 'Training requirements.txt is missing; run scripts/prepare-training.ps1.' }

& node (Join-Path $root 'frontend/build/bundledAssets.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Unable to prepare the bundled Noto CJK font.' }
$dshLockHash = & (Join-Path $PSScriptRoot 'prepare-dsh.ps1')
$published = Join-Path $script:BuildCacheRoot 'portable-published'
if (!(Test-PortablePath $root $published) -or !(Test-PortablePath $root (Join-Path $out 'resources'))) {
    throw 'Portable resources and their build records must not be linked directories.'
}
Stop-PortableProcesses
Publish-PortableWorkers

New-Item -ItemType Directory -Force -Path $out | Out-Null
if ($Distribution) { Remove-PortableTrainingRuntime }
Copy-BuildFile (Join-Path $PSScriptRoot 'portable-build.cmd') (Join-Path $out 'build.cmd')

# Only refresh binaries/resources. Never wipe user data next to the portable app:
# usage-events.jsonl, conversations.json, config.ini, vendor-models.json, text-projects/, etc.
$preserveHint = @(
    "usage.db",
    "conversations.sqlite3",
    "storage-paths.json",
    "usage-events.jsonl",
    "conversations.json",
    "config.ini",
    "vendor-models.json",
    "pricing.json",
    "text-projects",
    "ocr-models"
)
Write-Output ("Preserving portable data if present: " + ($preserveHint -join ", "))
foreach ($name in $preserveHint) {
    $p = Join-Path $out $name
    if (Test-Path $p) {
        Write-Output ("  keep: $p")
    }
}

$webAssetsOutput = Join-Path $out 'resources\web-assets'
New-Item -ItemType Directory -Force -Path $webAssetsOutput | Out-Null
Copy-BuildTree $webAssets $webAssetsOutput
Copy-BuildFile $exe $out

$speechTools = Join-Path $root 'frontend\src-tauri\resources\ffmpeg'
if (!(Test-Path -LiteralPath (Join-Path $speechTools 'ffmpeg.exe'))) {
    throw 'Run scripts/prepare-speech-tools.ps1 before packaging the speech feature.'
}
$speechToolsOutput = Join-Path $out 'resources\ffmpeg'
New-Item -ItemType Directory -Force -Path $speechToolsOutput | Out-Null
Copy-BuildTree $speechTools $speechToolsOutput

$unityTools = Join-Path $root 'frontend\src-tauri\resources\unity'
$wolfTools = Join-Path $root 'frontend\src-tauri\resources\wolf'
if (Test-Path -LiteralPath $wolfTools) {
    $wolfOutput = Join-Path $out 'resources\wolf'
    New-Item -ItemType Directory -Force -Path $wolfOutput | Out-Null
    Copy-BuildTree $wolfTools $wolfOutput
}
foreach ($name in @('llmchat-unity.exe', 'Il2CppDumper.exe', 'IL2CPPDUMPER-LICENSE.txt')) {
    if (!(Test-Path -LiteralPath (Join-Path $unityTools $name) -PathType Leaf)) {
        throw "Missing Unity component $name. Run scripts/prepare-unity-tools.ps1 before packaging."
    }
}
$unityToolsOutput = Join-Path $out 'resources\unity'
New-Item -ItemType Directory -Force -Path $unityToolsOutput | Out-Null
Get-ChildItem -LiteralPath $unityTools -File | Where-Object { $_.Name -notin @('NotoSansCJKsc-Regular.otf', 'FONT-OFL.txt', 'FONT-SOURCE.txt') } | ForEach-Object { Copy-BuildFile $_.FullName $unityToolsOutput }
$symbolTools = Join-Path $unityTools 'font-symbols'
if (!(Test-Path -LiteralPath (Join-Path $symbolTools 'llmchat-font-symbols.exe'))) { throw 'Run scripts/prepare-font-symbols.ps1 before packaging font supplementation.' }
Copy-BuildTree $symbolTools (Join-Path $unityToolsOutput 'font-symbols')
$fontsOutput = Join-Path $out 'fonts'
New-Item -ItemType Directory -Force -Path $fontsOutput | Out-Null
foreach ($name in @('NotoSansCJKsc-Regular.otf','OFL.txt','SOURCE.txt')) { Copy-BuildFile (Join-Path $root ('assets\fonts\' + $name)) $fontsOutput }

if (Test-Path -LiteralPath $sidecarNamed -PathType Leaf) {
    Publish-PortableBackend $sidecarNamed
} elseif (Test-Path -LiteralPath $sidecarRelease -PathType Leaf) {
    Publish-PortableBackend $sidecarRelease
}

if (!(Test-Path (Join-Path $training 'torch/hub/checkpoints/mobilenet_v3_small-047dcff4.pth'))) { throw '请先运行 scripts/prepare-training.ps1' }
Copy-BuildTree $training (Join-Path $out 'resources/training')
Publish-PortableDsh $out (Join-Path $root 'tools/dsh-runtime') $published $dshLockHash
Copy-BuildFile (Join-Path $root 'assets/licenses/oar-ocr-LICENSE.txt') (Join-Path $out 'resources/licenses/oar-ocr-LICENSE.txt')

# Also sync font/tool caches dirs (created on first fix-font download)
New-Item -ItemType Directory -Force -Path (Join-Path $out "resources\bepinex") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $out "resources\fonts") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $out "resources\tools") | Out-Null

# Also sync the fresh exe into the project-local target so future tooling sees it.
$localRelease = Join-Path $root "frontend\src-tauri\target\release"
if ($release -ne $localRelease) {
    New-Item -ItemType Directory -Force -Path $localRelease | Out-Null
    Copy-BuildFile $exe (Join-Path $localRelease "llmchat.exe")
    if (Test-Path $sidecarRelease) {
        Copy-BuildFile $sidecarRelease (Join-Path $localRelease "llmchat-backend.exe")
    }
}

$configDst = Join-Path $out "config.ini"
if (-not (Test-Path $configDst)) {
    Copy-Item (Join-Path $root "config.ini.example") $configDst
}

Update-PortableResources $out (Join-Path $root 'frontend/src-tauri/resources') $published $script:BuildCopiedFiles
Write-Output "Portable folder ready: $out"
Get-ChildItem $out | Format-Table Name, Length

Write-PortableUpdateManifest
