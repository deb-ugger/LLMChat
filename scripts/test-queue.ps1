[CmdletBinding()]
param(
    [ValidateSet('capabilities','status','validate','import','start-all','pause-all','start','stop','remove','results')]
    [string]$Operation = 'status',
    [string]$ApplicationDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist-portable'),
    [string]$Plan,
    [string]$Scope,
    [string]$TaskId,
    [string]$RequestJson,
    [ValidateSet('keep','replace')][string]$Selection,
    [guid]$RequestId = [guid]::NewGuid()
)
$ErrorActionPreference = 'Stop'
$queuePipe = $null
function Read-QueueBytes([System.IO.Stream]$Stream, [int]$Count) {
    $buffer = [byte[]]::new($Count)
    $offset = 0
    while ($offset -lt $Count) {
        $pendingRead = $Stream.BeginRead($buffer, $offset, $Count - $offset, $null, $null)
        if (-not $pendingRead.AsyncWaitHandle.WaitOne(45000)) { throw 'IPC_READ_TIMEOUT' }
        $received = $Stream.EndRead($pendingRead)
        if ($received -eq 0) { throw 'IPC_CONNECTION_CLOSED' }
        $offset += $received
    }
    return ,$buffer
}
try {
    $root = [IO.Path]::GetFullPath($ApplicationDirectory).TrimEnd('\','/').Replace('/','\').ToLowerInvariant()
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    # Same install/user namespace as Rust. This hash selects an endpoint, not an auth secret.
    [bigint]$queueHash = 14695981039346656037
    foreach ($part in [Text.Encoding]::UTF8.GetBytes($root)) {
        $queueHash = (($queueHash -bxor [bigint]$part) * 1099511628211) % [bigint]::Pow(2,64)
    }
    $hashText = $queueHash.ToString('x').PadLeft(16,'0')
    if ($hashText.Length -gt 16) { $hashText = $hashText.Substring($hashText.Length - 16) }
    $pipeName = "LLMChat.TestQueue.v1.$sid.$hashText"
    $request = [ordered]@{version=1;requestId=$RequestId.ToString();operation=$Operation}
    if ($Scope) { $request.scope = $Scope }
    if ($TaskId) { $request.taskId = $TaskId }
    if ($Selection) { $request.selection = $Selection }
    if ($Operation -in @('validate','import')) {
        if (-not $Plan) { throw 'PLAN_REQUIRED' }
        $planFile = Get-Item -LiteralPath $Plan
        if ($planFile.PSIsContainer -or $planFile.Length -gt 8MB) { throw 'INPUT_TOO_LARGE' }
        $request.plan = [IO.File]::ReadAllText($planFile.FullName, [Text.Encoding]::UTF8)
    } elseif ($Plan) { throw 'PLAN_NOT_ACCEPTED_FOR_OPERATION' }
    $wireText = if ($RequestJson) { $RequestJson } else { $request | ConvertTo-Json -Depth 100 -Compress }
    $body = [Text.Encoding]::UTF8.GetBytes($wireText)
    if ($body.Length -gt 8MB) { throw 'INPUT_TOO_LARGE' }
    $queuePipe = [IO.Pipes.NamedPipeClientStream]::new('.', $pipeName, [IO.Pipes.PipeDirection]::InOut,
        [IO.Pipes.PipeOptions]::Asynchronous, [Security.Principal.TokenImpersonationLevel]::Identification)
    try { $queuePipe.Connect(3000) }
    catch {
        $running = @(Get-Process -Name llmchat -ErrorAction SilentlyContinue | Where-Object {
            try { [IO.Path]::GetDirectoryName($_.Path).ToLowerInvariant() -eq $root } catch { $false }
        })
        if ($running.Count) { throw 'ENDPOINT_UNAVAILABLE: 应用正在启动或版本未支持此接口' }
        throw 'APP_NOT_RUNNING: 此软件目录下的应用未运行，未自动启动程序'
    }
    if (-not ('LLMChat.QueuePeer' -as [type])) {
        Add-Type -Namespace LLMChat -Name QueuePeer -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
public static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint process);
'@
    }
    [uint32]$peerId = 0
    if (-not [LLMChat.QueuePeer]::GetNamedPipeServerProcessId($queuePipe.SafePipeHandle,[ref]$peerId)) { throw 'UNVERIFIED_SERVER' }
    $peerPath = (Get-Process -Id $peerId).Path
    if (-not [string]::Equals($peerPath, (Join-Path $root 'llmchat.exe'), [StringComparison]::OrdinalIgnoreCase)) { throw 'UNVERIFIED_SERVER: 管道未由所选软件目录的llmchat.exe持有' }
    $header = [BitConverter]::GetBytes([uint32]$body.Length)
    $queuePipe.Write($header,0,4); $queuePipe.Write($body,0,$body.Length); $queuePipe.Flush()
    $length = [BitConverter]::ToUInt32((Read-QueueBytes $queuePipe 4),0)
    if ($length -eq 0 -or $length -gt 8MB) { throw 'INVALID_RESPONSE_SIZE' }
    $response = [Text.Encoding]::UTF8.GetString((Read-QueueBytes $queuePipe $length))
    $queuePipe.WriteByte(6); $queuePipe.Flush()
    $parsed = $response | ConvertFrom-Json
    Write-Output $response
    if (-not $parsed.ok) { exit 2 }
} catch {
    $message = $_.Exception.Message
    $code = if ($message -match '^([A-Z_]+)') { $Matches[1] } else { 'IPC_CLIENT_ERROR' }
    [ordered]@{version=1;requestId=$RequestId.ToString();ok=$false;error=@{code=$code;message=$message}} |
        ConvertTo-Json -Depth 8 -Compress
    exit 2
} finally {
    if ($null -ne $queuePipe) { $queuePipe.Dispose() }
}
