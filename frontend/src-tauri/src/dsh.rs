use crate::managed_process::ManagedProcess;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager};
use tauri_plugin_shell::ShellExt;

const NODE: &str = "node_modules/node-win-x64/bin/node.exe";
const CLI: &str = "node_modules/@deepseek-ai/dsh/lib/bin.js";

struct WebProcess {
    process: ManagedProcess,
    url: Option<String>,
}

struct TurnProcess {
    id: String,
    process: ManagedProcess,
    stdin: ChildStdin,
}

#[derive(Default)]
pub struct DshProcesses {
    web: Mutex<Option<WebProcess>>,
    turn: Mutex<Option<TurnProcess>>,
}

fn runtime() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let bundle_root = exe.with_file_name("resources").join("dsh-runtime");
    let bundled = std::fs::read_to_string(bundle_root.join("current.txt")).ok().and_then(|name| {
        let name = name.trim();
        (name.len() == 64 && name.bytes().all(|byte| byte.is_ascii_hexdigit())).then(|| bundle_root.join(name))
    });
    let development = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tools/dsh-runtime");
    bundled.into_iter().chain([development])
        .find(|path| path.join(NODE).is_file() && path.join(CLI).is_file() && path.join("bridge.mjs").is_file())
        .ok_or_else(|| "缺少 dsh 运行时。请使用包含 dsh 的 Windows 便携版。".into())
}

fn command(app: &AppHandle, profile: &str, script: &str) -> Result<Command, String> {
    let runtime = runtime()?;
    let root = app.state::<crate::speech::SpeechStorage>().0.join("dsh").join(profile);
    let workspace = root.join("workspace");
    std::fs::create_dir_all(&workspace).map_err(|error| error.to_string())?;
    let mut command = Command::new(runtime.join(NODE));
    let local_tools = [runtime.join("node_modules/node-win-x64/bin"), runtime.join("node_modules/.bin")];
    let inherited = std::env::var_os("PATH").unwrap_or_default();
    let path = std::env::join_paths(local_tools.into_iter().chain(std::env::split_paths(&inherited)))
        .map_err(|error| error.to_string())?;
    command.arg(runtime.join(script)).current_dir(workspace)
        .env("PATH", path).env("DSH_HOME", root).env("DSH_TELEMETRY_DISABLED", "1")
        .env("DSH_PERMISSION_MODE", "workspace-write");
    Ok(command)
}

fn lock_error<T>(_: std::sync::PoisonError<T>) -> String {
    "无法访问 dsh 进程状态。".into()
}

fn workbench_url(line: &str) -> Option<String> {
    let url = reqwest::Url::parse(line.trim().strip_prefix("dsh web: ")?).ok()?;
    (url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some()
        && url.username().is_empty() && url.password().is_none() && url.path() == "/")
        .then(|| url.to_string())
}

fn workbench(app: &AppHandle) -> Result<String, String> {
    let state = app.state::<DshProcesses>();
    let (pid, receiver) = {
        let mut web = state.web.lock().map_err(lock_error)?;
        if let Some(active) = web.as_mut() {
            if active.process.try_wait().map_err(|error| error.to_string())?.is_none() {
                return active.url.clone().ok_or_else(|| "dsh 工作区正在启动。".into());
            }
        }
        if let Some(active) = web.take() { let _ = active.process.stop(); }
        let mut child = ManagedProcess::start(command(app, "web", CLI)?
            .args(["web", "--host", "127.0.0.1", "--port", "0", "--no-open"])
            .stdin(Stdio::null()).stderr(Stdio::null()).stdout(Stdio::piped()))?;
        let stdout = child.take_stdout().expect("dsh stdout is piped");
        let pid = child.id();
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut tx = Some(tx);
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(url) = workbench_url(&line) {
                    if let Some(sender) = tx.take() { let _ = sender.send(url); }
                }
            }
        });
        *web = Some(WebProcess { process: child, url: None });
        (pid, rx)
    };
    let url = receiver.recv_timeout(Duration::from_secs(35));
    let mut web = state.web.lock().map_err(lock_error)?;
    let active = web.as_mut().filter(|child| child.process.id() == pid)
        .ok_or("dsh 工作区已关闭。")?;
    match url {
        Ok(url) => { active.url = Some(url.clone()); Ok(url) }
        Err(error) => {
            if let Some(child) = web.take() { let _ = child.process.stop(); }
            Err(match error {
                mpsc::RecvTimeoutError::Timeout => "dsh 工作区启动超时。",
                mpsc::RecvTimeoutError::Disconnected => "dsh 工作区在就绪前已退出。",
            }.into())
        }
    }
}

#[tauri::command]
pub async fn dsh_open_workbench(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = workbench(&app)?;
        #[allow(deprecated)]
        app.shell().open(url, None).map_err(|_| "无法在浏览器打开 dsh 工作区。".into())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn dsh_run(app: AppHandle, id: String, request: Value, events: Channel<Value>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<DshProcesses>();
        let stdout = {
            let mut turn = state.turn.lock().map_err(lock_error)?;
            if turn.is_some() { return Err("已有 Agent 请求正在运行。".into()); }
            let mut process = ManagedProcess::start(command(&app, "chat", "bridge.mjs")?
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()))?;
            let mut stdin = process.take_stdin().expect("dsh stdin is piped");
            let stdout = process.take_stdout().expect("dsh stdout is piped");
            if let Err(error) = writeln!(stdin, "{request}") {
                let _ = process.stop();
                return Err(error.to_string());
            }
            *turn = Some(TurnProcess { id: id.clone(), process, stdin });
            stdout
        };
        let mut finished = false;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Ok(event) = serde_json::from_str::<Value>(&line) {
                finished |= event["type"] == "finish";
                if events.send(event).is_err() { break; }
            }
        }
        if stop_turn(&state, &id)? && !finished { return Err("dsh 在返回结果前已退出。".into()); }
        Ok(())
    }).await.map_err(|error| error.to_string())?
}

fn stop_turn(state: &DshProcesses, id: &str) -> Result<bool, String> {
    let mut turn = state.turn.lock().map_err(lock_error)?;
    if turn.as_ref().is_none_or(|active| active.id != id) { return Ok(false); }
    if let Some(active) = turn.take() { active.process.stop()?; }
    Ok(true)
}

#[tauri::command]
pub async fn dsh_stop(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || stop_turn(&app.state::<DshProcesses>(), &id).map(|_| ()))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn dsh_approve(state: tauri::State<'_, DshProcesses>, id: String, decision: u32, allow: bool) -> Result<(), String> {
    let mut turn = state.turn.lock().map_err(lock_error)?;
    let active = turn.as_mut().filter(|active| active.id == id).ok_or("Agent 请求已结束。")?;
    writeln!(active.stdin, "{}", json!({ "id": decision, "allow": allow })).map_err(|error| error.to_string())
}

pub fn stop_owned_services(app: &AppHandle) {
    let state = app.state::<DshProcesses>();
    if let Ok(mut turn) = state.turn.lock() {
        if let Some(active) = turn.take() { let _ = active.process.stop(); }
    }
    if let Ok(mut web) = state.web.lock() {
        if let Some(active) = web.take() { let _ = active.process.stop(); }
    };
}
