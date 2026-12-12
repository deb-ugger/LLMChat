# The release and test entry points must agree on the inputs watched by cc-rs.
# Restore the calling shell even if cargo, the Tauri CLI or a test fails.
# tauri-build checks this value byte-for-byte, including when running cargo test.
$script:DesktopHookOverride = '{"build":{"beforeBuildCommand":""}}'

function Set-CompilerVariable([string]$Key, $Value) {
    # In PowerShell 7.5+ a null string argument passed to .NET can become
    # an empty variable. cc-rs distinguishes "not present" from an empty value.
    if ($null -eq $Value) { Remove-Item -LiteralPath "Env:$Key" -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable($Key,$Value,'Process') }
}

function Invoke-DesktopCompiler([string]$Cli, [string]$HookConfig, [string]$TargetRoot, [switch]$Tests, [string[]]$Filters) {
    $previous = @{}
    $normalized = @()
    $values = @{ RUST_MIN_STACK='33554432'; CARGO_LOG='cargo::core::compiler::fingerprint=info' }
    if ($Tests) { $values.TAURI_CONFIG = $script:DesktopHookOverride }
    $jobs = Get-BuildParallelism
    $values.CARGO_BUILD_JOBS = [string]$jobs.Count
    foreach ($key in @('CARGO_BUILD_JOBS','RUST_MIN_STACK','CARGO_LOG')) {
        $value = [Environment]::GetEnvironmentVariable($key, 'Process')
        if (![string]::IsNullOrWhiteSpace($value)) { $values[$key] = $value }
    }
    if ($env:VSCMD_VER) {
        foreach ($key in @('VCINSTALLDIR','VCToolsVersion','WindowsSdkDir','WindowsSDKVersion','LIB','INCLUDE','VSCMD_ARG_TGT_ARCH','VSCMD_ARG_HOST_ARCH','VSCMD_VER','VSINSTALLDIR','VCToolsInstallDir')) {
            $value = [Environment]::GetEnvironmentVariable($key,'User')
            if (!$value) { $value = [Environment]::GetEnvironmentVariable($key,'Machine') }
            $values[$key] = $value
            $normalized += $key
        }
        if ($env:__VSCMD_PREINIT_PATH) { $values.PATH = $env:__VSCMD_PREINIT_PATH }
    }
    $script:CargoLibraries = @{}
    $script:CargoReasons = [Collections.Generic.HashSet[string]]::new()
    $timing = Join-Path $TargetRoot 'cargo-timings\cargo-timing.html'
    $oldReport = [IO.File]::GetLastWriteTimeUtc($timing)
    try {
        foreach ($key in $values.Keys) {
            $previous[$key] = [Environment]::GetEnvironmentVariable($key,'Process')
            Set-CompilerVariable $key $values[$key]
        }
        $origin = if ($previous.CARGO_BUILD_JOBS) { 'explicit' } else { $jobs.Reason }
        Write-BuildLog "Rust jobs=$env:CARGO_BUILD_JOBS ($origin), stack=$env:RUST_MIN_STACK, normalized=$($normalized -join ',')"
        $preference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            $global:LASTEXITCODE = -1
            if ($Tests) {
                & cargo test --manifest-path src-tauri/Cargo.toml --release --locked --offline --features tauri/custom-protocol --workspace --lib --timings --message-format=json-render-diagnostics -- @Filters --test-threads=1 2>&1 | Write-CompilerOutput
            } else {
                & node $Cli build --no-bundle --config $HookConfig -- --timings --message-format=json-render-diagnostics 2>&1 | Write-CompilerOutput
            }
            $exit = $LASTEXITCODE
        } finally { $ErrorActionPreference = $preference }
        if ($exit -ne 0) { throw "Desktop compiler failed (exit $exit). Portable files were not replaced." }
    } finally {
        foreach ($key in $previous.Keys) {
            Set-CompilerVariable $key $previous[$key]
        }
        if ($script:CargoReasons.Count) {
            Write-BuildLog ("Cargo invalidations: " + (($script:CargoReasons | Select-Object -First 12) -join ' | '))
        }
        if ([IO.File]::Exists($timing) -and [IO.File]::GetLastWriteTimeUtc($timing) -ne $oldReport) {
            $saved = [IO.Path]::ChangeExtension($logPath, '.cargo.html')
            Copy-Item -LiteralPath $timing -Destination $saved -Force
            $html = [IO.File]::ReadAllText($saved)
            $stats = [regex]::Matches($html,'<td>(Fresh units|Dirty units|Max concurrency|Total time):</td><td>([^<]+)</td>') |
                ForEach-Object { $_.Groups[1].Value + '=' + $_.Groups[2].Value }
            Write-BuildLog ("Cargo: " + ($stats -join ', '))
            Write-BuildLog "Cargo compile timings: $saved"
        }
    }
}

function Write-CompilerOutput {
    process {
        $line = [string]$_
        if ($line.StartsWith('{"reason":')) {
            if ($line.Contains('"reason":"compiler-artifact"') -and $line.Contains('llmchat')) {
                $record = $line | ConvertFrom-Json
                if ($record.profile.test -and $record.executable -and
                    [IO.Path]::GetFileName($record.executable) -match '^llmchat_lib-([a-f0-9]{16})\.exe$') {
                    $script:CargoLibraries['test'] = $Matches[1]
                } elseif ($record.profile.test -and $record.executable -and
                    [IO.Path]::GetFileName($record.executable) -match '^(llmchat_(?:native_ocr|file_core|speech_core|model_runtime))-([a-f0-9]{16})\.exe$') {
                    $script:CargoLibraries[$Matches[1]] = $Matches[2]
                }
                foreach ($file in $record.filenames) {
                    if ([IO.Path]::GetFileName($file) -match '^(libllmchat_(?:lib|native_ocr|file_core|speech_core|model_runtime))-(\w{16})\.rlib$') {
                        $script:CargoLibraries[$Matches[1]] = $Matches[2]
                    }
                }
            }
        } elseif ($line -match 'cargo::core::compiler::fingerprint') {
            # Keep the root cause but never log old/new environment variable values.
            if ($line -match 'fingerprint error for (.+)$') {
                [void]$script:CargoReasons.Add("no previous fingerprint: $($Matches[1])")
            } elseif ($line -match 'dirty: (.+?) (?:v|\d).*?DirtyReason: (.+)$') {
                $reason = $Matches[1] + ' ' + $Matches[2]
                $reason = ($reason -split '(?:old_value|new_value|old:|new:|old_val|new_val)')[0].TrimEnd(',',' ')
                [void]$script:CargoReasons.Add($reason)
            } elseif ($line -match 'stale: changed (.+)$') {
                [void]$script:CargoReasons.Add("changed: $($Matches[1])")
            } elseif ($line -match 'EnvVarChanged.+?var: "([^"]+)"') {
                [void]$script:CargoReasons.Add("environment: $($Matches[1])")
            }
        } elseif ($line -match '^\s*(?:Compiling|Dirty|error(?:\[E\d+\])?:) (.+)$') {
            Write-BuildLog $line
        } else { Write-Output $line }
    }
}
