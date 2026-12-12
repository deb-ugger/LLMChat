param([switch]$CloseOnly)
$ErrorActionPreference = 'Stop'
$testShell = (Get-Process -Id $PID).Path
. (Join-Path $PSScriptRoot 'stop-project-processes.ps1')
function Assert-Build($Value, [string]$Message) { if (!$Value) { throw $Message } }
$script:mockProcesses = @{}
$script:stopped = @()
$script:closed = @()
$script:graceful = $false
function Get-CimInstance {
    [CmdletBinding()]param([Parameter(Position=0)][string]$ClassName, [string]$Filter)
    $script:mockProcesses.Values
}
function Get-Process {
    [CmdletBinding()]param([int]$Id)
    if (!$script:mockProcesses.ContainsKey($Id)) { return }
    [pscustomobject]@{ Id = $Id }
}
function Request-ProjectCloseWindow($Process) {
    $script:closed += $Process.Id
    if ($script:graceful) { $script:mockProcesses.Clear() }
    return 'WM_CLOSE queued; waiting for application exit'
}
function Stop-Process {
    [CmdletBinding()]param([int]$Id, [switch]$Force)
    $script:stopped += $Id
    $script:mockProcesses.Remove($Id)
}
function Wait-Process { [CmdletBinding()]param([int]$Id, [int]$Timeout) }
$ownMain = 'C:\fixture checkout\dist-portable\llmchat.exe'
$ownBackend = 'C:\fixture checkout\dist-portable\llmchat-backend.exe'
$script:mockProcesses[100] = [pscustomobject]@{ ProcessId=100; Name='llmchat-backend.exe'; ExecutablePath=$ownBackend }
$script:mockProcesses[101] = [pscustomobject]@{ ProcessId=101; Name='llmchat-backend.exe'; ExecutablePath='D:\another checkout\llmchat-backend.exe' }
$script:mockProcesses[102] = [pscustomobject]@{ ProcessId=102; Name='llmchat.exe'; ExecutablePath=$null }
Stop-ProjectProcesses -ExecutablePaths @($ownMain, $ownBackend) -KillRemaining -CloseTimeoutSeconds 0
Assert-Build ($script:stopped.Count -eq 1 -and $script:stopped[0] -eq 100) 'Only an exact verified executable path may be killed.'
Assert-Build ($script:mockProcesses.ContainsKey(101) -and $script:mockProcesses.ContainsKey(102)) 'Unrelated and unverifiable processes must survive.'
$script:mockProcesses.Clear(); $script:stopped = @()
$script:mockProcesses[103] = [pscustomobject]@{ ProcessId=103; Name='llmchat.exe'; ExecutablePath=$ownMain }
$script:graceful = $true
Stop-ProjectProcesses -ExecutablePaths @($ownMain) -KillRemaining -CloseTimeoutSeconds 0
Assert-Build ($script:closed -contains 103 -and !$script:stopped.Count) 'Normal close must precede any forced stop.'
$script:mockProcesses[104] = [pscustomobject]@{ ProcessId=104; Name='llmchat-backend.exe'; ExecutablePath=$ownBackend }
$rejected = $false
try { Stop-ProjectProcesses -ExecutablePaths @($ownBackend) -CloseTimeoutSeconds 0 } catch { $rejected = $true }
Assert-Build ($rejected -and !$script:stopped.Count) 'Standalone packaging must not force-kill without authorization.'
$script:mockProcesses[105] = [pscustomobject]@{ ProcessId=105; Name='llmchat.exe'; ExecutablePath=$ownMain }
$script:graceful = $false
$rejected = $false
try { $null = Stop-ProjectProcesses -ExecutablePaths @($ownMain, $ownBackend) -CloseTimeoutSeconds 0 } catch { $rejected = $true }
Assert-Build ($rejected -and $script:mockProcesses.ContainsKey(105) -and !$script:stopped.Count) 'An unaccepted close request must leave the app and data intact without forced termination.'
$closeSource = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'stop-project-processes.ps1') -Raw
Assert-Build ($closeSource.Contains('PostMessageW(window, WM_SYSCOMMAND, new UIntPtr(SC_CLOSE), IntPtr.Zero)')) 'Normal close must post the title-bar close command to the target window.'
Write-Output 'PASS: exact process ownership, normal shutdown and explicitly enabled background kill.'
if ($CloseOnly) { return }

$fixture = Join-Path ([IO.Path]::GetTempPath()) ('llmchat-build-test-' + [guid]::NewGuid().ToString('N'))
function Write-Fixture([string]$Relative, [string]$Content) {
    $path = Join-Path $fixture $Relative
    $null = New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force
    [IO.File]::WriteAllText($path, $Content)
}
try {
    $null = New-Item -ItemType Directory -Path (Join-Path $fixture 'scripts') -Force
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'build.ps1') -Destination (Join-Path $fixture 'scripts\build.ps1')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'build-incremental.ps1') -Destination (Join-Path $fixture 'scripts\build-incremental.ps1')
    foreach ($name in @('build-rust.ps1','build-artifacts.ps1')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $fixture "scripts\$name")
    }
    Write-Fixture 'assets\fixture.txt' 'fixture'
    Write-Fixture 'scripts\build-frontend.ps1' 'exit 0'
    Write-Fixture 'scripts\build-temp-cleanup.ps1' 'function Invoke-BuildTempCleanup([string]$ReportPath) { [pscustomobject]@{ ReportPath=$ReportPath; DeletedBytes=0 } }'
    Write-Fixture 'frontend\node_modules\@tauri-apps\cli\tauri.js' '// fixture'
    Write-Fixture 'frontend\src-tauri\target\release\llmchat.exe' 'fixture main'
    Write-Fixture 'frontend\src-tauri\binaries\llmchat-backend-x86_64-pc-windows-msvc.exe' 'fixture backend'
    Write-Fixture 'dist-portable\config.ini' 'user configuration'
    Write-Fixture 'scripts\file-lock.ps1' @'
param([string]$Action, [switch]$Global, [string]$Owner, [int]$WaitSeconds)
[IO.File]::AppendAllText($env:LLMCHAT_BUILD_TRACE, $Action + "`n")
if ($Action -eq 'acquire' -and $env:LLMCHAT_BUILD_LOCK_FAIL) { exit 1 }
exit 0
'@
    Write-Fixture 'scripts\stop-project-processes.ps1' @'
function Stop-ProjectProcesses {
    param([string[]]$ExecutablePaths, [switch]$KillRemaining, [int]$CloseTimeoutSeconds)
    if ($KillRemaining) { throw 'Normal builds must request graceful shutdown.' }
    [IO.File]::AppendAllText($env:LLMCHAT_BUILD_TRACE, "stop`n")
}
'@
    Write-Fixture 'scripts\prepare-sidecar.ps1' @'
[IO.File]::AppendAllText($env:LLMCHAT_BUILD_TRACE, "backend`n")
if ($env:LLMCHAT_BUILD_BACKEND_FAIL) { exit 9 }
'@
    Write-Fixture 'scripts\prepare-speech-tools.ps1' @'
param([string]$Proxy)
[IO.File]::AppendAllText($env:LLMCHAT_BUILD_TRACE, "speech`n")
'@
    Write-Fixture 'scripts\prepare-wolf-tools.ps1' @'
[IO.File]::AppendAllText($env:LLMCHAT_BUILD_TRACE, "wolf`n")
'@
    Write-Fixture 'scripts\prepare-unity-tools.ps1' @'
[IO.File]::AppendAllText($env:LLMCHAT_BUILD_TRACE, "unity`n")
[Console]::Error.WriteLine('fixture font tool warning')
if ($env:LLMCHAT_BUILD_UNITY_FAIL) { exit 8 }
'@
    Write-Fixture 'scripts\make-portable.ps1' @'
$root = Split-Path -Parent $PSScriptRoot
[IO.File]::AppendAllText($env:LLMCHAT_BUILD_TRACE, "package`n")
. (Join-Path $PSScriptRoot 'build-incremental.ps1')
$updated = @('llmchat.exe','llmchat-backend.exe') | ForEach-Object { Join-Path $root ('dist-portable\'+$_) }
ConvertTo-Json -InputObject @($updated) | Set-Content (Join-Path $script:BuildCacheRoot 'portable-updated-files.json')
Copy-Item -LiteralPath (Join-Path $root 'frontend\src-tauri\target\release\llmchat.exe') -Destination (Join-Path $root 'dist-portable\llmchat.exe')
Copy-Item -LiteralPath (Join-Path $root 'frontend\src-tauri\binaries\llmchat-backend-x86_64-pc-windows-msvc.exe') -Destination (Join-Path $root 'dist-portable\llmchat-backend.exe')
'@
    Write-Fixture 'runner.ps1' @'
param([string]$Failure)
$env:CARGO_TARGET_DIR = $null
$env:LLMCHAT_BUILD_TRACE = Join-Path $PSScriptRoot 'trace.txt'
$env:LLMCHAT_BUILD_BACKEND_FAIL = if ($Failure -eq 'backend') { '1' } else { '' }
$env:LLMCHAT_BUILD_LOCK_FAIL = if ($Failure -eq 'lock') { '1' } else { '' }
$env:LLMCHAT_BUILD_UNITY_FAIL = if ($Failure -eq 'unity') { '1' } else { '' }
$env:CARGO_BUILD_JOBS = if ($Failure -eq 'custom') { '3' } else { $null }
$env:RUST_MIN_STACK = if ($Failure -eq 'custom') { '67108864' } else { $null }
$env:VSCMD_VER='fixture'
$env:VCINSTALLDIR='fixture'
function node {
    if ($env:VCINSTALLDIR -eq 'fixture' -or [Environment]::GetEnvironmentVariable('VCINSTALLDIR') -ceq '') { throw 'Developer variables leaked into Cargo.' }
    [IO.File]::AppendAllText($env:LLMCHAT_BUILD_TRACE, "desktop`n")
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'compiler-env.json'), (@{ jobs=$env:CARGO_BUILD_JOBS; stack=$env:RUST_MIN_STACK } | ConvertTo-Json -Compress))
    $global:LASTEXITCODE = if ($Failure -eq 'desktop') { 7 } else { 0 }
}
function cmake {}
function cargo {}
function dotnet {}
function Get-CimInstance([string]$ClassName) {
    if ($ClassName -ne 'Win32_OperatingSystem') { throw "Unexpected fixture query: $ClassName" }
    return [pscustomobject]@{ FreePhysicalMemory = 6MB } # CIM reports KiB: 6 GiB free.
}
& (Join-Path $PSScriptRoot 'scripts\build.ps1') -Owner build-fixture -NoLaunch -Full
$result = $LASTEXITCODE
if ($env:VCINSTALLDIR -ne 'fixture' -or $env:VSCMD_VER -ne 'fixture') { throw 'Caller environment was not restored.' }
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'compiler-after.json'), (@{ jobs=$env:CARGO_BUILD_JOBS; stack=$env:RUST_MIN_STACK } | ConvertTo-Json -Compress))
exit $result
'@
    foreach ($failure in @('', 'backend', 'desktop', 'unity', 'lock', 'custom')) {
        [IO.File]::WriteAllText((Join-Path $fixture 'trace.txt'), '')
        $previousPreference = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $runnerArguments = @('-NoProfile', '-File', (Join-Path $fixture 'runner.ps1'))
        if ($failure) { $runnerArguments += @('-Failure', $failure) }
        $output = & $testShell @runnerArguments 2>&1 | Out-String
        $code = $LASTEXITCODE
        $ErrorActionPreference = $previousPreference
        $trace = [IO.File]::ReadAllLines((Join-Path $fixture 'trace.txt'))
        if (!$failure -or $failure -eq 'custom') {
            Assert-Build ($code -eq 0) "Complete pipeline failed: $output"
            $logPath = ($output -split '\r?\n' | Where-Object { $_ -like 'Build log: *' } | Select-Object -Last 1).Substring('Build log: '.Length).Trim()
            $log = Get-Content -LiteralPath $logPath -Raw
            Assert-Build ($log -match 'Desktop build: ' -and $log -match 'Build result: 0') 'The build log must retain completed stage timings and result.'
            Assert-Build ($output -match 'fixture font tool warning') 'A successful preparation step must keep its warning visible.'
            Assert-Build (($trace[0..1] -join ',') -eq 'acquire,stop' -and ($trace[-3..-1] -join ',') -eq 'desktop,package,release') 'Lock and shutdown precede preparation; packaging follows desktop build.'
            $prep = @($trace[2..5])
            Assert-Build ((($prep | Sort-Object) -join ',') -eq 'backend,speech,unity,wolf') 'All four preparation stages must complete.'
            Assert-Build ([array]::IndexOf($prep,'unity') -lt [array]::IndexOf($prep,'speech') -and [array]::IndexOf($prep,'speech') -lt [array]::IndexOf($prep,'wolf')) 'Unity, speech and WOLF prepare in order in their worker.'
            Assert-Build ([IO.File]::ReadAllText((Join-Path $fixture 'dist-portable\config.ini')) -eq 'user configuration') 'User config must remain unchanged.'
        } else {
            Assert-Build ($code -ne 0) "Failure must propagate: $failure"
            if ($failure -eq 'unity') { Assert-Build ($output -match 'prepare-unity-tools\.ps1 failed \(exit 8\)') 'Report the failing stage and exit code even after a warning.' }
            Assert-Build ($trace -notcontains 'package') "Must not package stale programs after $failure failure."
            if ($failure -eq 'lock') { Assert-Build (($trace -join ',') -eq 'acquire') 'Lock errors must fail immediately without stopping processes or releasing others locks.' }
            else { Assert-Build ($trace[-1] -eq 'release') 'Failure must release the build lock.' }
        }
        if ($trace -contains 'desktop') {
            $compiler = Get-Content -LiteralPath (Join-Path $fixture 'compiler-env.json') -Raw | ConvertFrom-Json
            $expectedJobs = if ($failure -eq 'custom') { '3' } else { [string][Math]::Min(2, [Environment]::ProcessorCount) }
            $expectedStack = if ($failure -eq 'custom') { '67108864' } else { '33554432' }
            Assert-Build ($compiler.jobs -eq $expectedJobs -and $compiler.stack -eq $expectedStack) 'Compiler defaults must apply without replacing explicit settings.'
        }
        $after = Get-Content -LiteralPath (Join-Path $fixture 'compiler-after.json') -Raw | ConvertFrom-Json
        if ($failure -eq 'custom') { Assert-Build ($after.jobs -eq '3' -and $after.stack -eq '67108864') 'Explicit compiler environment must survive the build.' }
        else { Assert-Build ([string]::IsNullOrEmpty($after.jobs) -and [string]::IsNullOrEmpty($after.stack)) 'Compiler defaults must not leak after success or failure.' }
    }
    Write-Output 'PASS: one-command build order, fail-fast stages, stale-output protection, user config preservation and lock release.'
} finally {
    $resolved = [IO.Path]::GetFullPath($fixture)
    $temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    if ((Split-Path -Parent $resolved) -ne $temporaryRoot -or (Split-Path -Leaf $resolved) -notlike 'llmchat-build-test-*') { throw 'Unexpected fixture directory.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
exit 0
