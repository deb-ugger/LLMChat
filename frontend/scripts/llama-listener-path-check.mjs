import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

if (process.platform !== "win32") {
  console.log("Skip Windows llama-server listener test on this platform");
  process.exit(0);
}

const source = readFileSync(new URL("../src-tauri/src/llama_cpp.rs", import.meta.url), "utf8");
const script = source.match(/fn stop_portable_listener[\s\S]*?let script = r#"([\s\S]*?)"#;/)?.[1];
assert.ok(script, "the test runs the same PowerShell code used by the app");

const mockWindows = `
function Get-NetTCPConnection {
  if ($env:TEST_LOOKUP -eq 'netstat') { throw 'TCP connection query unavailable' }
  [pscustomobject]@{ LocalAddress='127.0.0.1'; OwningProcess=4321 }
  if ($env:TEST_LOOKUP -eq 'ambiguous') {
    [pscustomobject]@{ LocalAddress='127.0.0.1'; OwningProcess=4322 }
  }
}
function netstat.exe { '  TCP    127.0.0.1:17814    0.0.0.0:0    LISTENING    4321' }
function Get-Process { [pscustomobject]@{ Id=4321; Path=$env:TEST_PROCESS_PATH } }
function taskkill.exe {
  if ($args[0] -ne '/PID' -or $args[1] -ne '4321') { throw 'Wrong process targeted' }
  [Console]::WriteLine('stopped-4321')
  $global:LASTEXITCODE = 0
}
function Stop-Process { throw 'Unexpected termination fallback' }
`;

const portable = String.raw`E:\Cursor Project\LLMChat\dist-portable`;
const run = (processPath, lookup = "tcp") => {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", mockWindows + script], {
    encoding: "utf8",
    env: {
      ...process.env, TEST_LOOKUP: lookup, TEST_PROCESS_PATH: processPath,
      LLMCHAT_LLAMA_STOP_PORT: "17814", LLMCHAT_LLAMA_STOP_EXE: portable + String.raw`\llama-review/runtime/llama-server.exe`,
    },
  });
  if (result.error) throw result.error;
  return { code: result.status, output: result.stdout.trim(), error: result.stderr.trim() };
};

const listenerPath = portable + String.raw`\llama-review\runtime\llama-server.exe`;
assert.deepEqual(run(listenerPath), { code: 0, output: "stopped-4321", error: "" });
assert.deepEqual(run(listenerPath.toUpperCase(), "netstat"), { code: 0, output: "stopped-4321", error: "" });
assert.deepEqual(run(String.raw`E:\Another install\llama-server.exe`), { code: 3, output: "", error: "" });
assert.deepEqual(run(""), { code: 4, output: "", error: "" });
assert.deepEqual(run(listenerPath, "ambiguous"), { code: 2, output: "", error: "" });
console.log("PASS Windows llama-server ownership with mixed separators, netstat fallback, and unrelated listeners");
