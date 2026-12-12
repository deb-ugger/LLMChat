$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'build-incremental.ps1')
. (Join-Path $PSScriptRoot 'build-artifacts.ps1')
. (Join-Path $PSScriptRoot 'build-rust.ps1')
$base = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$root = Join-Path $base ('llmchat-build-check-' + [guid]::NewGuid().ToString('N'))
function Write-ArtifactFixture([string]$Name) {
    $file = Join-Path $root $Name
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
    [IO.File]::WriteAllText($file,'test')
}
function Get-CimInstance { [pscustomobject]@{ FreePhysicalMemory=$script:ram * 1MB;FreeVirtualMemory=$script:commit * 1MB } }
try {
    $script:commit = 20
    $env:LLMCHAT_BUILD_ENV_PROBE = 'present'
    Set-CompilerVariable LLMCHAT_BUILD_ENV_PROBE $null
    if ($null -ne [Environment]::GetEnvironmentVariable('LLMCHAT_BUILD_ENV_PROBE')) { throw 'Compiler variable was not removed' }
    foreach ($case in @(@(1,1),@(4,1),@(6,2),@(7.7,3),@(8,3),@(9,4),@(32,4))) {
        $ram = $case[0]
        $expected = [Math]::Min([Environment]::ProcessorCount, $case[1])
        if ((Get-BuildJobs) -ne $expected) { throw "Memory policy failed: $ram" }
    }
    function Write-BuildLog([string]$Message) {}
    function cargo {
        $script:seenConfig = $env:TAURI_CONFIG
        $global:LASTEXITCODE = 0
    }
    $originalConfig = [Environment]::GetEnvironmentVariable('TAURI_CONFIG')
    Invoke-DesktopCompiler -TargetRoot $root -Tests -Filters @('fixture')
    if ($script:seenConfig -cne '{"build":{"beforeBuildCommand":""}}' -or
        [Environment]::GetEnvironmentVariable('TAURI_CONFIG') -cne $originalConfig) { throw 'Tauri configuration drift' }
    $script:commit = 3
    if ((Get-BuildJobs) -ne 1) { throw 'Low virtual memory ignored' }
    $logs = 'backend/build/incremental/logs'
    $target = 'frontend/src-tauri/target'
    $assets = "$target/release/build/llmchat-0123456789abcdef/out/tauri-codegen-assets"
    $keep = ('c' * 64) + '.js'
    $expired = ('d' * 64) + '.css'
    $current = @("$assets/$keep","$assets/user.css","$target/release/deps/llmchat_lib-1234567890123456.exe","$logs/build.log","$logs/build.temp-cleanup.json","$logs/user.png",
        "$target/cargo-timings/cargo-timing.html","$target/release/config.ini","$target/release/deps/libllmchat_lib-0123456789abcdef.rlib",
        "$target/release/deps/libonig-1234567890123456.rlib","$target/release/incremental/other/test.o")
    $obsolete = @("$assets/$expired","$logs/build-20261212-134343-845-29520.log","$logs/build-20261212-134343-845-29520.temp-cleanup.json",
        "$target/cargo-timings/cargo-timing-20261212T063446552Z-144af1dea895bdc3.html",
        "$target/release/deps/libllmchat_lib-0123456789abcde0.rlib","$target/release/incremental/llmchat_lib-1ezagm1sw1q5g/cache.bin")
    foreach ($name in $current + $obsolete) { Write-ArtifactFixture $name }
    [IO.File]::WriteAllText((Join-Path $root 'frontend/src-tauri/Cargo.toml'),"incremental = false")
    $script:CargoLibraries=@{}
    $script:CargoReasons=[Collections.Generic.HashSet[string]]::new()
    '{"reason":"compiler-artifact","filenames":["C:\\root\\libllmchat_lib-0123456789abcdef.rlib"]}' | Write-CompilerOutput
    if ($script:CargoLibraries.libllmchat_lib -ne '0123456789abcdef') { throw 'Missing Cargo library identity' }
    $depInfo = Join-Path $root "$target/release/deps/llmchat.d"
    [IO.File]::WriteAllText($depInfo, "$assets/$keep" + ':')
    $oldTest = "$target/release/deps/llmchat_lib-0000000000000000.exe"
    Write-ArtifactFixture $oldTest
    '{"reason":"compiler-artifact","profile":{"test":true},"executable":"llmchat_lib-1234567890123456.exe","filenames":[]}' | Write-CompilerOutput
    $scope=Join-Path $root $target
    $summary=Remove-BuildArtifacts $root $scope $script:CargoLibraries -ReleaseBuilt
    if ($summary.Failed -or $summary.Files -ne $obsolete.Count) { throw "Wrong cleanup count: $($summary.Files)" }
    if ((Remove-BuildArtifacts $root $scope $script:CargoLibraries -ReleaseBuilt).Files) { throw 'Second cleanup removed active files' }
    foreach ($name in $current) { if (!(Test-Path -LiteralPath (Join-Path $root $name))) { throw "Active file removed: $name" } }
    if ((Remove-BuildArtifacts $root $scope $script:CargoLibraries -TestBuilt).Files -ne 1) { throw 'Stale test output not removed' }
    if (!(Test-Path (Join-Path $root "$target/release/deps/llmchat_lib-1234567890123456.exe"))) { throw 'Current test removed' }
    [IO.File]::WriteAllText($depInfo, "$assets/$expired" + ':')
    if ((Remove-BuildArtifacts $root $scope $script:CargoLibraries -ReleaseBuilt -WarningAction SilentlyContinue).Files) { throw 'Incomplete dep-info pruned active assets' }
    $source=Join-Path $root 'src'
    $preview=Join-Path $root 'preview'
    Write-ArtifactFixture 'src/index.html'
    for ($i=0; $i -lt 5; $i++) {
        $file = "src/$i.js"
        Write-ArtifactFixture $file
        $version=Publish-FrontendAssets $preview $source
        if ($version -notin 'llmchat-a','llmchat-b') { throw 'Unexpected preview slot' }
        [IO.File]::Delete((Join-Path $root $file))
    }
    $slots = @(Get-ChildItem (Join-Path $preview 'versions') -Directory)
    if ($slots.Count -ne 2 -or @(Get-ChildItem (Join-Path $preview 'versions') -Recurse -Filter '*.js').Count -ne 2) { throw 'Preview growth' }
    Write-Output 'PASS: bounded preview, report rotation, retired release caches, live artifact protection and memory pressure.'
} finally {
    if ([IO.Directory]::Exists($root)) {
        $dir = (Resolve-Path -LiteralPath $root).ProviderPath
        if ((Split-Path -Parent $dir) -ne $base -or (Split-Path -Leaf $dir) -notmatch '^llmchat-build-check-[0-9a-f]{32}$') { throw 'Fixture cleanup scope changed' }
        Remove-Item -LiteralPath $dir -Recurse -Force
    }
}
