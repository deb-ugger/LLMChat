[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$runtime = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools/dsh-runtime'
$lockHash = (Get-FileHash -LiteralPath (Join-Path $runtime 'package-lock.json') -Algorithm SHA256).Hash
$marker = Join-Path $runtime 'node_modules/.llmchat-lock'
$node = Join-Path $runtime 'node_modules/node-win-x64/bin/node.exe'
$nodeLicense = Join-Path $runtime 'node_modules/node-win-x64/LICENSE'
$cli = Join-Path $runtime 'node_modules/@deepseek-ai/dsh/lib/bin.js'
if ((Test-Path -LiteralPath $marker) -and (Test-Path -LiteralPath $node) -and
    (Test-Path -LiteralPath $cli) -and (Test-Path -LiteralPath $nodeLicense) -and ((Get-Content -LiteralPath $marker -Raw).Trim() -eq $lockHash)) {
    return $lockHash
}

Push-Location -LiteralPath $runtime
try {
    & npm.cmd ci --ignore-scripts --no-audit --no-fund | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Unable to prepare the locked DeepSeek Harness runtime.' }
    $expected = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).dependencies.'@deepseek-ai/dsh'
    $actual = & $node $cli --version
    if ($LASTEXITCODE -ne 0 -or $actual -ne $expected) { throw "Unexpected DeepSeek Harness version: $actual" }
    Invoke-WebRequest -UseBasicParsing -Uri 'https://raw.githubusercontent.com/nodejs/node/v24.22.3/LICENSE' -OutFile $nodeLicense
    if ((Get-FileHash -LiteralPath $nodeLicense -Algorithm SHA256).Hash -ne '5888DBB9A1D2B18F2C3E6C5F6AF1B39DE658372B402A0577B002777F14C62ACE') {
        throw 'The bundled Node.js licence does not match the pinned release.'
    }
    Set-Content -LiteralPath $marker -Value $lockHash -Encoding ascii
} finally {
    Pop-Location
}
return $lockHash
