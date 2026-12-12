$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'build-incremental.ps1')

# Read just the cache selector. Executing build.ps1 would start a desktop build.
$tokens = $null
$errors = $null
$file = Join-Path $PSScriptRoot 'build.ps1'
$ast = [Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw $errors[0] }
$selector = $ast.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-PortableDesktopCacheArguments'
}, $true)
. ([scriptblock]::Create($selector.Extent.Text))

$projectRoot = Split-Path -Parent $PSScriptRoot
$desktop = Get-PortableDesktopCacheArguments (Join-Path $projectRoot 'frontend/src-tauri/target')
$watched = @(Get-BuildFiles $desktop.Inputs | ForEach-Object { $_.FullName })
foreach ($source in Get-ChildItem -LiteralPath (Join-Path $projectRoot 'frontend/src-tauri/src') -Filter '*.rs') {
    foreach ($match in [regex]::Matches([IO.File]::ReadAllText($source.FullName), 'include_(?:str|bytes)!\("([^"]+)"\)')) {
        $path = [IO.Path]::GetFullPath((Join-Path $source.DirectoryName $match.Groups[1].Value))
        if ($path -notin $watched) { throw "Desktop cache misses embedded input: $path" }
    }
}
foreach ($required in @('frontend/src-tauri/native-ocr/Cargo.toml','frontend/src-tauri/model-runtime/src/lib.rs',
        'frontend/src-tauri/file-core/src/lib.rs','frontend/src-tauri/speech-core/src/lib.rs','frontend/src-tauri/native-ocr/src/lib.rs','scripts/build-rust.ps1','scripts/build-artifacts.ps1')) {
    if ([IO.Path]::GetFullPath((Join-Path $projectRoot $required)) -notin $watched) { throw "Unwatched build dependency $required" }
}
foreach ($worker in @('frontend/src-tauri/src/style_redraw.py','frontend/src-tauri/src/scheme_test.py','frontend/src-tauri/src/redraw_geometry.py','scripts/jasna-auto-detect.py')) {
    if ((Join-Path $projectRoot $worker) -in $watched) { throw "Worker forces desktop rebuild: $worker" }
}
if ((Join-Path $PSScriptRoot 'test-build-inventory.ps1') -in $watched) { throw 'Test-only edits invalidate the desktop build.' }
if ((Join-Path $projectRoot 'tools/dsh-runtime/package-lock.json') -notin $watched) { throw 'Missing DSH runtime lockfile.' }

$temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$fixture = Join-Path $temporaryRoot ('llmchat-cache-check-' + [guid]::NewGuid().ToString('N'))
try {
    $script:BuildCacheRoot = Join-Path $fixture 'cache'
    $source = Join-Path $fixture 'src'
    $null = [IO.Directory]::CreateDirectory($source)
    $paths = @('IL2CPPDUMPER-LICENSE.txt','Il2CppDumper.exe','NotoSansSymbols[wght].ttf','notosanssymbols-OFL.txt',
        ([char]0x56fe + 'script.rs')) | ForEach-Object { Join-Path $source $_ }
    foreach ($path in $paths) { [IO.File]::WriteAllText($path, 'one') }
    $inventory = Get-BuildInventory (@($source) + $paths) -Inputs
    $names = @($inventory -split "`n" | ForEach-Object { $_.Split('|')[0] })
    if ($names.Count -ne $paths.Count -or ($names -join '|') -cne ($paths -join '|')) {
        throw 'Every distinct path must appear exactly once in ordinal order.'
    }
    $outputs = @(Get-DshRuntimeFiles (Join-Path $fixture 'runtime'))
    foreach ($path in $outputs) {
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
        [IO.File]::WriteAllText($path, 'runtime')
    }
    $arguments = @{ Name = 'probe'; Inputs = @($source); Outputs = $outputs; Identity = 'same' }
    Save-BuildCache @arguments
    if (!(Test-BuildCache @arguments)) { throw 'Unchanged Unicode paths must hit the cache.' }
    $inputFile = $paths[-1]
    $stamp = [IO.File]::GetLastWriteTimeUtc($inputFile)
    [IO.File]::WriteAllText($inputFile, 'two')
    [IO.File]::SetLastWriteTimeUtc($inputFile, $stamp)
    if (Test-BuildCache @arguments) { throw 'A same-size edit with its timestamp restored must invalidate the cache.' }
    if ($script:BuildCacheReason -notlike '*changed *script.rs*') { throw "Missing invalidation reason: $script:BuildCacheReason" }
    [IO.File]::WriteAllText($inputFile, 'one')
    if (!(Test-BuildCache @arguments)) { throw 'Restoring the source contents must restore the hit.' }
    [IO.File]::Delete($outputs[-1])
    if (Test-BuildCache @arguments) { throw 'A missing DSH CLI must invalidate the cache.' }
    Write-Output "PASS: desktop inputs, stable ordering, content checks and runtime outputs on PowerShell $($PSVersionTable.PSVersion)."
} finally {
    $resolved = [IO.Path]::GetFullPath($fixture)
    if ([IO.Path]::GetDirectoryName($resolved) -ne $temporaryRoot -or
        [IO.Path]::GetFileName($resolved) -notmatch '^llmchat-cache-check-[a-f0-9]{32}$') { throw 'Unexpected cache fixture path.' }
    if ([IO.Directory]::Exists($resolved)) { Remove-Item -LiteralPath $resolved -Recurse -Force }
}
