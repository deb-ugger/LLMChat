[CmdletBinding()]
param(
    [string]$RuntimeDirectory = (Join-Path $PSScriptRoot '../dist-portable/llama-review'),
    [string]$OllamaModels = $env:OLLAMA_MODELS,
    [ValidateSet('latest','4b')][string]$ModelTag = 'latest',
    [ValidateRange(1, 32768)][int]$ReasoningBudget = $(if ($ModelTag -eq 'latest') { 128 } else { 256 }),
    [ValidateRange(1024, 131072)][int]$ContextSize = 8192,
    [ValidateRange(1024, 65535)][int]$Port = 17814
)

$ErrorActionPreference = 'Stop'
if ($ReasoningBudget -ge $ContextSize) { throw 'Reasoning budget must be smaller than the context size.' }
if (-not $OllamaModels) { $OllamaModels = Join-Path $env:USERPROFILE '.ollama/models' }
$exe = (Resolve-Path -LiteralPath (Join-Path $RuntimeDirectory 'runtime/llama-server.exe')).Path
$manifest = Join-Path $OllamaModels "manifests/registry.ollama.ai/library/qwen3.5/$ModelTag"
$modelLayers = @((Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).layers |
    Where-Object mediaType -eq 'application/vnd.ollama.image.model')
if ($modelLayers.Count -ne 1 -or $modelLayers[0].digest -notmatch '^sha256:[0-9a-f]{64}$') {
    throw "Expected one GGUF weight layer in $manifest"
}
$weights = (Resolve-Path -LiteralPath (Join-Path $OllamaModels ('blobs/' + $modelLayers[0].digest.Replace(':','-')))).Path
if ((Get-Item -LiteralPath $weights).Length -ne $modelLayers[0].size) { throw "Incomplete GGUF: $weights" }

$base = "http://127.0.0.1:$Port"
$model = 'qwen3.5-llama-review'
$probe = [Net.Sockets.TcpClient]::new()
try {
    try { $probe.Connect('127.0.0.1', $Port) } catch [Net.Sockets.SocketException] {}
    if ($probe.Connected) { throw "Port $Port is in use. Choose a free port, or reuse the already-running reviewer at $base." }
} finally { $probe.Dispose() }
$stdoutLog = Join-Path $RuntimeDirectory "llama-review-$Port.out.log"
$stderrLog = Join-Path $RuntimeDirectory "llama-review-$Port.err.log"
$serverArgs = @('--host','127.0.0.1','--port',"$Port",'--cors-origins','localhost','--no-cors-credentials','-m',('"' + $weights + '"'),
    '--alias',$model,'-ngl','99','--ctx-size',"$ContextSize",'--parallel','1',
    '--reasoning','on','--reasoning-budget',"$ReasoningBudget")
$startOptions = @{ FilePath=$exe; ArgumentList=$serverArgs; WindowStyle='Hidden'; PassThru=$true
    RedirectStandardOutput=$stdoutLog; RedirectStandardError=$stderrLog }
$process = Start-Process @startOptions
for ($attempt = 0; $attempt -lt 45; $attempt++) {
    if ($process.HasExited) { throw "llama-server exited ($($process.ExitCode)). See $stderrLog." }
    try {
        $health = Invoke-RestMethod "$base/health" -TimeoutSec 1
        if ($health.status -eq 'ok') {
            [pscustomobject]@{ ProcessId=$process.Id; ApiUrl="$base/v1/chat/completions"; Model=$model;
                Weights=$weights; ReasoningBudget=$ReasoningBudget; Log=(Get-Item -LiteralPath $stderrLog).FullName }
            return
        }
    } catch { Start-Sleep -Milliseconds 500 }
}
throw "llama-server is still starting (PID $($process.Id)). See $stderrLog."
