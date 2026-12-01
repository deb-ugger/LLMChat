[CmdletBinding()]
param([string]$Destination)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$desktopResources = Join-Path $root 'frontend/src-tauri/resources/training'
if (!$Destination) { $Destination = $desktopResources }
$relativeWeights = 'torch/hub/checkpoints/mobilenet_v3_small-047dcff4.pth'
$weights = Join-Path $Destination $relativeWeights
New-Item -ItemType Directory -Force -Path (Split-Path $weights -Parent) | Out-Null
if (!(Test-Path -LiteralPath $weights)) {
    $cache = Join-Path $env:USERPROFILE '.cache/torch/hub/checkpoints/mobilenet_v3_small-047dcff4.pth'
    $bundled = Join-Path $desktopResources $relativeWeights
    if (Test-Path -LiteralPath $bundled) { Copy-Item -LiteralPath $bundled -Destination $weights }
    elseif (Test-Path -LiteralPath $cache) { Copy-Item -LiteralPath $cache -Destination $weights }
    else { Invoke-WebRequest -Uri 'https://download.pytorch.org/models/mobilenet_v3_small-047dcff4.pth' -OutFile $weights }
}
if (!(Get-FileHash -LiteralPath $weights -Algorithm SHA256).Hash.StartsWith('047DCFF4')) {
    throw 'Training pretrained weights checksum verification failed.'
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'training-requirements.txt') -Destination (Join-Path $destination 'requirements.txt')
foreach ($name in @('mosaic-region-training.ps1', 'train-mosaic-region-classifier.py', 'region_classifier.py', 'training-results.py')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $destination $name)
}
