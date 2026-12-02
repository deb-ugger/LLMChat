[CmdletBinding()]
param(
    [ValidateSet('capabilities','status','open','start','pause','resume','results')]
    [string]$Operation = 'status',
    [string]$ApplicationDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist-portable'),
    [string]$Scope,
    [string]$Target,
    [string]$TaskId,
    [ValidateRange(0,2147483647)][int]$Offset,
    [ValidateRange(1,100)][int]$Limit,
    [guid]$RequestId = [guid]::NewGuid()
)

$ErrorActionPreference = 'Stop'
$request = [ordered]@{version=1;requestId=$RequestId.ToString();operation="formal-$Operation"}
if ($Scope) { $request.scope = $Scope }
if ($Target) { $request.target = $Target }
if ($TaskId) { $request.taskId = $TaskId }
if ($PSBoundParameters.ContainsKey('Offset')) { $request.offset = $Offset }
if ($PSBoundParameters.ContainsKey('Limit')) { $request.limit = $Limit }
& (Join-Path $PSScriptRoot 'test-queue.ps1') -ApplicationDirectory $ApplicationDirectory -RequestId $RequestId -RequestJson ($request | ConvertTo-Json -Compress)
exit $LASTEXITCODE
