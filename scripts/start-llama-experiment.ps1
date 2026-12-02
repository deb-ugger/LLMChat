[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ModelPath,
    [string]$ProjectorPath,
    [string]$Server,
    [ValidateRange(1024, 65535)][int]$Port = 17824,
    [ValidateSet(1, 2)][int]$Slots = 1,
    [ValidateRange(1024, 131072)][int]$ContextPerSlot = 4096,
    [ValidateSet('f16', 'q8_0')][string]$KvCache = 'f16',
    [ValidateSet('on', 'off', 'auto')][string]$FlashAttention = 'on',
    [ValidateSet('none', 'ngram-simple')][string]$Speculation = 'none',
    [ValidateRange(0, 131072)][int]$ImageMinTokens = 0,
    [ValidateRange(0, 131072)][int]$ImageMaxTokens = 0,
    [switch]$CpuOnly,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
if (!$Server) { $Server = Join-Path $PSScriptRoot '../dist-portable/llama-review/runtime/llama-server.exe' }
if ($Port -eq 11434) { throw '请选择独立实验端口。' }
if ($KvCache -eq 'q8_0' -and $FlashAttention -ne 'on') { throw 'Q8_0 的 V 缓存对照需要明确开启 Flash Attention。' }
if (($ImageMinTokens -or $ImageMaxTokens) -and -not $ProjectorPath) { throw '视觉 token 实验需要指定本地视觉投影文件。' }
if ($ImageMaxTokens -and $ImageMinTokens -gt $ImageMaxTokens) { throw '视觉 token 下限不能大于上限。' }

$exe = (Resolve-Path -LiteralPath $Server).ProviderPath
$model = (Resolve-Path -LiteralPath $ModelPath).ProviderPath
$projector = if ($ProjectorPath) { (Resolve-Path -LiteralPath $ProjectorPath).ProviderPath }
$helpText = (& $exe --help 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) { throw "无法读取本机 llama-server 参数，退出码 $LASTEXITCODE。" }
function Require-ServerOption([string]$Name) {
    if ($helpText -notmatch ('(?:^|[\s,])' + [regex]::Escape($Name) + '(?=$|[\s,])')) {
        throw "本机 llama-server 未提供 $Name。"
    }
}

$serverArgs = @('--host', '127.0.0.1', '--port', "$Port", '--offline',
    '--model', $model, '--alias', 'llmchat-experiment', '--parallel', "$Slots", '--ctx-size', "$($Slots * $ContextPerSlot)",
    '--cache-type-k', $KvCache, '--cache-type-v', $KvCache, '--flash-attn', $FlashAttention)
foreach ($option in @('--offline', '--parallel', '--ctx-size', '--cache-type-k', '--cache-type-v', '--flash-attn')) {
    Require-ServerOption $option
}
if ($KvCache -eq 'q8_0' -and $helpText -notmatch '\bq8_0\b') { throw '本机 llama-server 未提供 Q8_0 缓存。' }
if ($Slots -eq 2) {
    Require-ServerOption '--no-kv-unified'
    $serverArgs += '--no-kv-unified'
}
if ($Speculation -ne 'none' -or $helpText -match '--spec-type\b') {
    Require-ServerOption '--spec-type'
    if ($Speculation -ne 'none' -and $helpText -notmatch '\bngram-simple\b') { throw '本机 llama-server 未提供 ngram-simple。' }
    $serverArgs += @('--spec-type', $Speculation)
}
if ($projector) { $serverArgs += @('--mmproj', $projector) }
if ($ImageMinTokens) {
    Require-ServerOption '--image-min-tokens'
    $serverArgs += @('--image-min-tokens', "$ImageMinTokens")
}
if ($ImageMaxTokens) {
    Require-ServerOption '--image-max-tokens'
    $serverArgs += @('--image-max-tokens', "$ImageMaxTokens")
}
if ($CpuOnly) {
    $serverArgs += @('--device', 'none', '--n-gpu-layers', '0', '--no-kv-offload', '--no-op-offload', '--no-warmup', '--threads', '2')
    if ($projector) { $serverArgs += '--no-mmproj-offload' }
}

if ($DryRun) {
    [pscustomobject]@{ Executable = $exe; Arguments = $serverArgs; Slots = $Slots; ContextPerSlot = $ContextPerSlot }
    return
}

$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
try { $listener.Start() }
catch { throw "无法绑定实验端口 $Port，请选择空闲端口。" }
finally { $listener.Stop() }

& $exe @serverArgs
exit $LASTEXITCODE
