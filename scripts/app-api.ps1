[CmdletBinding()]
param(
    [string]$Module = 'app',
    [string]$Action = 'capabilities',
    [string]$ArgumentsJson = '{}',
    [string]$ArgumentsFile,
    [string]$ApplicationDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist-portable'),
    [guid]$RequestId = [guid]::NewGuid()
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
    if ($ArgumentsFile) {
        if ($PSBoundParameters.ContainsKey('ArgumentsJson')) { throw 'SUPPLY_ONE_ARGUMENT_SOURCE' }
        $file = Get-Item -LiteralPath $ArgumentsFile
        if ($file.PSIsContainer -or $file.Length -gt 8MB) { throw 'INVALID_ARGUMENTS_FILE' }
        $ArgumentsJson = [IO.File]::ReadAllText($file.FullName, [Text.Encoding]::UTF8)
    }
    if (!$ArgumentsJson.TrimStart().StartsWith('{')) { throw 'ARGUMENTS_OBJECT_REQUIRED' }
    $null = ConvertFrom-Json -InputObject $ArgumentsJson
    # Keep user JSON verbatim. Converting it back can change singleton arrays and dates.
    $header = [ordered]@{version=1; requestId=$RequestId.ToString(); operation='formal-app'; module=$Module; action=$Action}
    $json = ($header | ConvertTo-Json -Compress).TrimEnd('}') + ',"args":' + $ArgumentsJson + '}'
} catch {
    [ordered]@{version=1;requestId=$RequestId.ToString();ok=$false;error=@{code='INVALID_ARGUMENTS';message='Expected a UTF-8 JSON object in -ArgumentsJson or -ArgumentsFile.'}} |
        ConvertTo-Json -Depth 4 -Compress
    exit 2
}
& (Join-Path $PSScriptRoot 'test-queue.ps1') -ApplicationDirectory $ApplicationDirectory -RequestId $RequestId -RequestJson $json
exit $LASTEXITCODE
