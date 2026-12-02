$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'stop-project-processes.ps1')
$script:snapshots = 0
$script:sleeps = 0
$script:fixturePath = 'X:\synthetic\llmchat.exe'
function Get-ProjectProcesses([string[]]$ExecutablePaths) {
    if ($ExecutablePaths.Count -ne 1 -or $ExecutablePaths[0] -ne $script:fixturePath) { throw 'Wrong process scope' }
    $script:snapshots++
    if ($script:snapshots -le 3) {
        [pscustomobject]@{ Name = 'llmchat.exe'; ProcessId = 8123; ExecutablePath = $script:fixturePath }
    }
}
function Get-Process($Id) {}
function Start-Sleep($Milliseconds) { $script:sleeps++ }
function Stop-Process($Id, [switch]$Force) { throw 'Unexpected forced stop' }

Stop-ProjectProcesses -ExecutablePaths @($script:fixturePath) -CloseTimeoutSeconds 2
if ($script:sleeps -ne 2) { throw "Expected two wait intervals, observed $script:sleeps" }
Write-Output 'PASS portable update waits for the verified process to disappear'
