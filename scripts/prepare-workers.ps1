[CmdletBinding(DefaultParameterSetName='Directory')]
param(
    [Parameter(Mandatory,ParameterSetName='Directory')][string]$Destination,
    [Parameter(Mandatory,ParameterSetName='Cargo')][ValidateSet('debug','release')][string]$Profile
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'prepare-portable-resources.ps1')
$project = Split-Path -Parent $PSScriptRoot
if ($Profile) {
    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $project 'frontend/src-tauri/target' }
    $Destination = Join-Path $target $Profile
}
$path = Join-Path $Destination 'resources/worker-bundle.json'
if (!(Test-PortablePath $Destination $path)) { throw "Linked worker resource: $path" }
# Preserve the relative module names used by the embedded Python loader.
$detectorSources = @{
    'scripts/jasna-auto-detect.py' = 'scripts/runtime/jasna-windows.py'
    'scripts/jasna-detect-eval.py' = 'scripts/runtime/jasna-geometry.py'
    'scripts/jasna-query-refine.py' = 'scripts/runtime/jasna-refine.py'
    'scripts/jasna-trt-parity.py' = 'scripts/runtime/jasna-tensorrt.py'
}
$files = [ordered]@{}
$hash = [Security.Cryptography.SHA256]::Create()
try {
    foreach ($name in @(
        'frontend/src-tauri/src/style_redraw.py', 'frontend/src-tauri/src/redraw_geometry.py',
        'frontend/src-tauri/src/scheme_test.py', 'frontend/src-tauri/src/jasna_resources.py',
        'frontend/src/jasnaCliOptions.json', 'scripts/region_classifier.py',
        'scripts/jasna-auto-detect.py', 'scripts/jasna-detect-eval.py',
        'scripts/jasna-query-refine.py', 'scripts/jasna-trt-parity.py'
    )) {
        $sourcePath = if ($detectorSources.ContainsKey($name)) { $detectorSources[$name] } else { $name }
        $source = [IO.File]::ReadAllText((Join-Path $project $sourcePath), [Text.UTF8Encoding]::new($false,$true))
        if ([string]::IsNullOrWhiteSpace($source)) { throw "Empty worker resource: $name" }
        $digest = $hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($source))
        $files[$name] = [ordered]@{ sha256 = [BitConverter]::ToString($digest).Replace('-','').ToLowerInvariant(); source = $source }
    }
} finally { $hash.Dispose() }
$content = ConvertTo-Json -InputObject ([ordered]@{ version = 1; files = $files }) -Depth 4 -Compress
if (![IO.File]::Exists($path) -or ![string]::Equals([IO.File]::ReadAllText($path), $content, [StringComparison]::Ordinal)) {
    Write-PortableRecord $path $content
    if ($PSCmdlet.ParameterSetName -eq 'Directory') { Write-Output $path }
}
