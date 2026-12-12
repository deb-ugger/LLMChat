use crate::llama_catalog::{self, LlamaCatalog, LlamaModelOverride, ServiceConfig};
use crate::managed_process::{self, ManagedProcess};
use serde_json::Value;
use std::{collections::HashMap, fs, io::{Read, Write}, net::{SocketAddr, TcpListener, TcpStream}, path::{Path, PathBuf},
    process::{Command, Stdio}, sync::Mutex, time::{Duration, Instant}};
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub struct LlamaCppService(Mutex<Option<ManagedService>>);

struct ManagedService { port: u16, child: ManagedProcess, config: ServiceConfig, _preset: ServicePreset }

// The router may reread its preset during its lifetime. Keep it with the
// owning process and clean it up on failed starts, restarts and shutdown.
struct ServicePreset(PathBuf);

impl ServicePreset {
    fn create(path: PathBuf, contents: &str) -> Result<Self, String> {
        let mut file = fs::File::create_new(&path).map_err(|e| e.to_string())?;
        let preset = Self(path);
        file.write_all(contents.as_bytes()).map_err(|e| e.to_string())?;
        Ok(preset)
    }
}

impl Drop for ServicePreset {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_file(&self.0) {
            if error.kind() != std::io::ErrorKind::NotFound {
                let _ = crate::runtime_log("llama-cpp", &format!("无法清理启动配置 {}：{error}", self.0.display()));
            }
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    running: bool,
    managed: bool,
    build_info: Option<String>,
    launches: Vec<ModelLaunch>,
    config: Option<ServiceConfig>,
    runtime: Option<WorkerStatus>,
    game_image_reviewer_ready: bool,
    game_image_layout_ready: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkerStatus {
    model: Option<String>,
    state: String,
    build_info: Option<String>,
    slots: Option<u64>,
    context_per_slot: Option<u64>,
    generation_defaults: Option<serde_json::Map<String, Value>>,
}

impl WorkerStatus {
    fn new(model: Option<&str>, state: &str, props: &Value) -> Self {
        let positive = |value: &Value| value.as_u64().filter(|&number| number > 0);
        Self {
            model: model.map(str::to_owned),
            state: state.to_owned(),
            build_info: props["build_info"].as_str().map(str::to_owned),
            slots: positive(&props["total_slots"]),
            context_per_slot: positive(&props["default_generation_settings"]["n_ctx"]),
            generation_defaults: props["default_generation_settings"]["params"].as_object().map(|params| {
                params.iter().filter(|(_, value)| value.is_number() || value.is_boolean())
                    .map(|(key, value)| (key.clone(), value.clone())).collect()
            }),
        }
    }
}

fn address(port: u16) -> Result<SocketAddr, String> {
    if port < 1024 || port == 11434 { return Err("请选择与 Ollama 不同的本地端口（1024–65535）".into()); }
    Ok(SocketAddr::from(([127, 0, 0, 1], port)))
}

fn service_json(port: u16, endpoint: &str) -> Result<Option<Value>, String> {
    service_request(port, endpoint, None)
}

fn service_request(port: u16, endpoint: &str, body: Option<&str>) -> Result<Option<Value>, String> {
    let address = address(port)?;
    let timeout = Duration::from_secs(2);
    let mut stream = match TcpStream::connect_timeout(&address, Duration::from_millis(500)) {
        Ok(stream) => stream,
        Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => return Ok(None),
        // Windows can time out connecting to an unused loopback port.
        Err(e) if e.kind() == std::io::ErrorKind::TimedOut && TcpListener::bind(address).is_ok() => return Ok(None),
        Err(e) => return Err(format!("无法连接 llama.cpp：{e}")),
    };
    stream.set_read_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    stream.set_write_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    match body {
        Some(body) => write!(stream, "POST {endpoint} HTTP/1.0\r\nHost: {address}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()),
        None => write!(stream, "GET {endpoint} HTTP/1.0\r\nHost: {address}\r\nConnection: close\r\n\r\n"),
    }.map_err(|e| e.to_string())?;
    let mut buf = String::new();
    stream.take(1024 * 1024).read_to_string(&mut buf).map_err(|e| e.to_string())?;
    let (headers, body) = buf.split_once("\r\n\r\n").ok_or("服务返回了无效 HTTP 响应")?;
    if !headers.lines().next().unwrap_or("").contains(" 200 ") {
        return Err("端口已占用，或 llama.cpp 正在加载".into());
    }
    serde_json::from_str(body).map(Some).map_err(|_| "端口已占用，未识别为 llama.cpp".into())
}

fn probe(port: u16) -> Result<Option<Value>, String> {
    let props = service_json(port, "/props")?;
    if props.as_ref().is_some_and(|value| !value["build_info"].is_string() && value["role"] != "router") {
        return Err("端口已占用，或 llama.cpp 正在加载".into());
    }
    Ok(props)
}

fn argument<'a>(args: &'a Value, flag: &str) -> Option<&'a str> {
    args.as_array()?.windows(2).find(|pair| pair[0] == flag)?[1].as_str()
}

// Only return numeric launch settings. Router arguments also contain local paths and secrets.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelLaunch {
    model: String,
    slots: Option<u32>,
    context_per_slot: Option<u32>,
    mtp_draft_tokens: Option<u32>,
}

fn model_launch(entry: &Value) -> Option<ModelLaunch> {
    let args = &entry["status"]["args"];
    let number = |flag| argument(args, flag)?.parse::<u32>().ok().filter(|&n| n > 0);
    let slots = number("--parallel");
    let context_per_slot = number("--ctx-size").zip(slots)
        .filter(|(ctx, slots)| ctx % slots == 0).map(|(ctx, slots)| ctx / slots);
    let mtp_draft_tokens = match argument(args, "--spec-type") {
        Some("draft-mtp") => number("--spec-draft-n-max"),
        Some("none") => Some(0),
        _ => None,
    };
    // Fresh routers expose the registered model id before the first load.
    // Keep the id for version checks, without inferring any launch parameters.
    if slots.is_none() && context_per_slot.is_none() && mtp_draft_tokens.is_none()
        && entry["status"]["value"] != "unloaded" { return None; }
    Some(ModelLaunch { model: entry["id"].as_str()?.to_owned(), slots, context_per_slot, mtp_draft_tokens })
}

fn router_worker_port(args: &Value, router_port: u16) -> Option<u16> {
    if argument(args, "--host")? != "127.0.0.1" { return None; }
    let port: u16 = argument(args, "--port")?.parse().ok()?;
    (port != router_port && address(port).is_ok()).then_some(port)
}

pub(crate) fn sleeping_workers(port: u16) -> Result<Vec<(String, u16)>, String> {
    if !probe(port)?.is_some_and(|props| props["role"] == "router") { return Ok(Vec::new()); }
    let Some(models) = service_json(port, "/models")? else { return Ok(Vec::new()); };
    let entries = models["data"].as_array().ok_or("llama.cpp 未返回模型列表")?;
    Ok(entries.iter().filter_map(|entry| {
        if entry["status"]["value"] != "sleeping" { return None; }
        let model = entry["id"].as_str()?;
        let worker_port = router_worker_port(&entry["status"]["args"], port)?;
        Some((model.to_owned(), worker_port))
    }).collect())
}

pub(crate) fn unload_sleeping_worker(port: u16, model: &str, worker_port: u16) -> Result<bool, String> {
    crate::local_gpu::with_llama_idle_maintenance(|| {
        // Check the live child directly. A model-specific request to the router can wake it.
        let Some(props) = probe(worker_port)? else { return Ok(false); };
        if props["is_sleeping"] != true || props["model_alias"].as_str() != Some(model) { return Ok(false); }
        let body = serde_json::json!({"model": model}).to_string();
        Ok(service_request(port, "/models/unload", Some(&body))?.is_some_and(|reply| reply["success"] == true))
    })
}

#[tauri::command]
pub fn llama_cpp_idle_exit(app: AppHandle, port: u16, seconds: Option<u32>) -> Result<u32, String> {
    address(port)?;
    let idle = app.state::<crate::local_model_idle::IdleSettings>();
    if let Some(seconds) = seconds { idle.set_llama(port, seconds)?; }
    Ok(idle.llama_seconds(port))
}

fn read_worker_status(port: u16, router: &Value, models: Option<&Value>, managed: bool) -> Option<WorkerStatus> {
    if router["role"] != "router" {
        let state = if router["is_sleeping"] == true { "sleeping" } else { "loaded" };
        return Some(WorkerStatus::new(router["model_alias"].as_str(), state, router));
    }
    let entries = models?["data"].as_array()?;
    let active = entries.iter().find(|entry| entry["status"]["value"] == "loaded")
        .or_else(|| entries.iter().find(|entry|
            matches!(entry["status"]["value"].as_str(), Some("sleeping" | "loading" | "unloading"))));
    let Some(active) = active else { return Some(WorkerStatus::new(None, "unloaded", &Value::Null)); };
    let model = active["id"].as_str()?;
    let state = active["status"]["value"].as_str()?;
    // A router request for model props can auto-load a worker. Read the existing child directly.
    let worker = if managed && matches!(state, "loaded" | "sleeping") {
        router_worker_port(&active["status"]["args"], port)
            .and_then(|worker_port| probe(worker_port).ok().flatten())
            .filter(|props| props["model_alias"].as_str() == Some(model))
    } else { None };
    Some(WorkerStatus::new(Some(model), state, worker.as_ref().unwrap_or(&Value::Null)))
}

fn service_directory() -> Result<PathBuf, String> {
    let own = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(own.parent().ok_or("无法确定软件目录")?.join("llama-review"))
}

fn program() -> Result<PathBuf, String> {
    let file = service_directory()?.join("runtime/llama-server.exe");
    if !file.is_file() { return Err(format!("找不到 llama-server.exe：{}", file.display())); }
    Ok(file)
}

#[cfg(windows)]
fn stop_portable_listener(port: u16) -> Result<(), String> {
    let exe = program()?;
    let script = r#"
$ErrorActionPreference = 'Stop'
$port = [int]$env:LLMCHAT_LLAMA_STOP_PORT
$rows = @()
try {
    $rows = @(Get-NetTCPConnection -LocalPort $port -State Listen |
        Where-Object LocalAddress -eq '127.0.0.1' | Select-Object -ExpandProperty OwningProcess -Unique)
} catch {}
if (!$rows.Count) {
    $pattern = '^\s*TCP\s+127\.0\.0\.1:' + $port + '\s+0\.0\.0\.0:0\s+\S+\s+(\d+)\s*$'
    $rows = @(& netstat.exe -ano -p tcp | ForEach-Object {
        if ($_ -match $pattern) { [int]$Matches[1] }
    } | Select-Object -Unique)
}
if ($rows.Count -ne 1) { exit 2 }
$process = Get-Process -Id $rows[0] -ErrorAction SilentlyContinue
if (!$process.Path) { exit 4 }
# PathBuf may keep forward slashes in the bundled program path.
$expectedPath = [IO.Path]::GetFullPath($env:LLMCHAT_LLAMA_STOP_EXE)
$actualPath = [IO.Path]::GetFullPath($process.Path)
if ($actualPath -ine $expectedPath) { exit 3 }
& taskkill.exe /PID $process.Id /T /F | Out-Null
if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $process.Id -ErrorAction SilentlyContinue)) {
    Stop-Process -InputObject $process
}
exit 0
"#;
    let mut command = Command::new("powershell.exe");
    command.args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("LLMCHAT_LLAMA_STOP_PORT", port.to_string()).env("LLMCHAT_LLAMA_STOP_EXE", exe);
    let status = ManagedProcess::output(&mut command).map_err(|e| format!("无法查询监听进程：{e}"))?.status;
    match status.code() {
        Some(0) => Ok(()),
        Some(2) => Err(format!("无法确定端口 {port} 的唯一监听进程。请在原启动位置关闭服务。")),
        Some(3) => Err(format!("端口 {port} 的监听程序与本软件附带的 llama-server 路径不同。请在原启动位置关闭服务。")),
        Some(4) => Err(format!("无法读取端口 {port} 的监听进程路径。请在原启动位置关闭服务。")),
        _ => Err(format!("关闭端口 {port} 上的 llama.cpp 服务失败。请在原启动位置关闭服务。")),
    }
}

fn stop_service(port: u16, owned: &mut Option<ManagedService>) -> Result<(), String> {
    if owned.as_ref().is_some_and(|service| service.port == port) {
        let mut service = owned.take().unwrap();
        let running = service.child.try_wait().map_err(|e| e.to_string())?.is_none();
        service.child.stop()?;
        if !running && probe(port)?.is_some() {
            return Err("原托管服务已退出，端口已由其他服务接管。请重新检查服务状态。".into());
        }
        return Ok(());
    }
    if probe(port)?.is_none() { return Ok(()); }
    #[cfg(windows)]
    return stop_portable_listener(port);
    #[cfg(not(windows))]
    Err("这个 llama-server 由其他程序启动，请先在原启动位置关闭。".into())
}

#[tauri::command]
pub async fn llama_cpp_catalog(directory: String) -> Result<LlamaCatalog, String> {
    tauri::async_runtime::spawn_blocking(move || llama_catalog::scan_with_local(Path::new(&directory), &service_directory()?.join("models")))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn llama_cpp_status(app: AppHandle, port: u16) -> Result<ServiceStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Read the router and its worker under the same lifecycle lock as start/stop.
        let state = app.state::<LlamaCppService>();
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        if let Some(service) = guard.as_mut() {
            if service.child.try_wait().map_err(|e| e.to_string())?.is_some() { *guard = None; }
        }
        let props = probe(port)?;
        let running = props.is_some();
        let config = guard.as_ref().filter(|service| running && service.port == port).map(|service| service.config);
        let managed = config.is_some();
        let models = props.as_ref().filter(|props| props["role"] == "router")
            .and_then(|_| service_json(port, "/models").ok().flatten());
        let game_image_reviewer_ready = models.as_ref().is_some_and(llama_catalog::game_reviewer_has_current_budget);
        let game_image_layout_ready = models.as_ref().is_some_and(llama_catalog::game_layout_model_available);
        let runtime = props.as_ref().and_then(|props| read_worker_status(port, props, models.as_ref(), managed));
        let build_info = props.as_ref().and_then(|value| value["build_info"].as_str()).map(str::to_owned);
        let launches = models.as_ref().and_then(|value| value["data"].as_array())
            .into_iter().flatten().filter_map(model_launch).collect();
        Ok(ServiceStatus { running, managed, build_info, launches, config, runtime, game_image_reviewer_ready, game_image_layout_ready })
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn llama_cpp_start(
    app: AppHandle, port: u16, directory: String, context_size: u32, slots: Option<u8>,
    restart: Option<bool>, reuse_running: Option<bool>, model_overrides: Option<HashMap<String, LlamaModelOverride>>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        managed_process::check_start_allowed()?;
        let config = ServiceConfig::new(slots, context_size)?;
        let state = app.state::<LlamaCppService>();
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        let running = probe(port)?.is_some();
        let restart = restart.unwrap_or(false);
        if running && !restart {
            if reuse_running.unwrap_or(false) { return Ok(()); }
            return Err("服务已开启。更改模型目录或运行参数后，请重启服务。".into());
        }
        if let Some(service) = guard.as_mut() {
            if !(restart && service.port == port) && service.child.try_wait().map_err(|e| e.to_string())?.is_none() {
                return Err("请先关闭已由本软件启动的 llama.cpp 服务".into());
            }
        }
        let exe = program()?;
        let shared_gpu = crate::local_gpu::llama_uses_device(&exe);
        let catalog = llama_catalog::scan_with_local(Path::new(&directory), &service_directory()?.join("models"))?;
        let preset = llama_catalog::router_preset(&catalog, config, &model_overrides.unwrap_or_default())?;
        let log_root = app.path().app_log_dir().map_err(|e| e.to_string())?;
        fs::create_dir_all(&log_root).map_err(|e| e.to_string())?;
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
        let ini = ServicePreset::create(log_root.join(format!("llama-models-{port}-{stamp}.ini")), &preset)?;
        let log = log_root.join(format!("llama-service-{port}.log"));
        let output = fs::OpenOptions::new().create(true).append(true).open(&log).map_err(|e| e.to_string())?;
        let mut command = Command::new(exe);
        command.args(["--host", "127.0.0.1", "--port", &port.to_string(), "--cors-origins", "localhost",
            "--no-cors-credentials", "--models-max", "1", "--sleep-idle-seconds", "30",
            "--models-preset"]).arg(&ini.0);
        command.stdout(output.try_clone().map_err(|e| e.to_string())?).stderr(output);
        command.stdin(Stdio::null());
        if restart {
            stop_service(port, &mut guard)?;
            let target = address(port)?;
            let deadline = Instant::now() + Duration::from_secs(5);
            while TcpStream::connect_timeout(&target, Duration::from_millis(200)).is_ok() {
                if Instant::now() >= deadline { return Err("旧服务尚未释放端口，无法重启 llama.cpp".into()); }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        if let Some(previous) = guard.take() { previous.child.stop()?; }
        let mut child = ManagedProcess::start_service(&mut command).map_err(|e| format!("启动 llama.cpp 失败：{e}"))?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if let Err(error) = managed_process::check_start_allowed() {
                let _ = child.stop();
                return Err(error);
            }
            if let Some(exit) = child.try_wait().map_err(|e| e.to_string())? {
                return Err(format!("llama.cpp 启动后退出（{exit}）。日志：{}", log.display()));
            }
            if probe(port).is_ok_and(|props| props.is_some()) {
                if shared_gpu {
                    crate::local_gpu::track_llama(port, child.id());
                }
                *guard = Some(ManagedService { port, child, config, _preset: ini });
                return Ok(());
            }
            if Instant::now() >= deadline {
                let _ = child.stop();
                return Err(format!("llama.cpp 启动后未就绪。日志：{}", log.display()));
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn llama_cpp_stop(app: AppHandle, port: u16) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<LlamaCppService>();
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        stop_service(port, &mut guard)
    }).await.map_err(|e| e.to_string())?
}

pub fn stop_owned_service(app: &AppHandle) {
    let state = app.state::<LlamaCppService>();
    if let Some(service) = state.0.lock().ok().and_then(|mut current| current.take()) {
        let port = service.port;
        let message = match service.child.stop() {
            Ok(()) => format!("Stopped owned llama.cpp service on port {port}"),
            Err(error) => format!("Failed to stop owned llama.cpp service on port {port}: {error}"),
        };
        let _ = crate::runtime_log("llama-cpp-shutdown", &message);
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn llama_worker_preset_is_removed_only_by_its_owner() {
        let path = std::env::temp_dir().join(format!("llmchat-preset-{}.ini", std::process::id()));
        let preset = ServicePreset::create(path.clone(), "version = 1").unwrap();
        assert!(ServicePreset::create(path.clone(), "other").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "version = 1");
        drop(preset);
        assert!(!path.exists());
    }

    #[test]
    fn llama_worker_context_comes_from_props() {
        let status = WorkerStatus::new(Some("test-model"), "loaded", &json!({
            "build_info": "b13077-9b2d800", "context_length": 131072, "total_slots": 2, "default_generation_settings": {
                "n_ctx": 2048, "params": { "temperature": 0.8, "cache_prompt": false, "prompt": "private input" }
            }
        }));
        assert_eq!(status.slots, Some(2));
        assert_eq!(status.build_info.as_deref(), Some("b13077-9b2d800"));
        assert_eq!(status.context_per_slot, Some(2048));
        assert_eq!(status.generation_defaults, json!({ "temperature": 0.8, "cache_prompt": false }).as_object().cloned());
        let status = WorkerStatus::new(None, "unloaded", &json!({"default_generation_settings": {"n_ctx": 0}}));
        assert_eq!(status.context_per_slot, None);
        assert!(status.generation_defaults.is_none());
    }

    #[test]
    fn llama_worker_launch_is_distinct_from_live_settings() {
        let entry = json!({"id":"ista", "status":{"value":"unloaded","args":[
            "--parallel","2","--ctx-size","16384","--spec-type","draft-mtp","--spec-draft-n-max","2",
            "--api-key","private"
        ]}});
        assert_eq!(serde_json::to_value(model_launch(&entry)).unwrap(),
            json!({"model":"ista", "slots":2, "contextPerSlot":8192, "mtpDraftTokens":2}));
        assert!(model_launch(&json!({"id":"missing"})).is_none());
        let unloaded = model_launch(&json!({"id":"ista","status":{"value":"unloaded"}})).unwrap();
        assert!(unloaded.slots.is_none() && unloaded.context_per_slot.is_none() && unloaded.mtp_draft_tokens.is_none());
        assert!(model_launch(&json!({"id":"other","status":{"args":[
            "--parallel","0","--ctx-size","4096","--spec-type","draft-simple","--spec-draft-n-max","4"
        ]}})).is_none());
    }

    #[test]
    fn llama_worker_port_is_distinct_and_loopback() {
        assert_eq!(router_worker_port(&json!(["exe","--host","127.0.0.1","--port","19001"]), 19000), Some(19001));
        assert_eq!(router_worker_port(&json!(["exe","--host","127.0.0.1","--port","19000"]), 19000), None);
        assert_eq!(router_worker_port(&json!(["exe","--host","0.0.0.0","--port","19001"]), 19000), None);
    }

    #[test]
    fn idle_exit_revalidates_child_state_before_unloading() {
        use std::net::TcpListener;

        fn stub(reply: Value, request: &str) -> (u16, std::thread::JoinHandle<()>) {
            let socket = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = socket.local_addr().unwrap().port();
            let request = request.to_owned();
            let worker = std::thread::spawn(move || {
                let (mut stream, _) = socket.accept().unwrap();
                let mut received = Vec::new();
                while !received.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    stream.read_exact(&mut byte).unwrap();
                    received.push(byte[0]);
                }
                assert!(received.starts_with(request.as_bytes()));
                if request.starts_with("POST") {
                    let expected = br#"{"model":"vision"}"#;
                    let mut body = vec![0; expected.len()];
                    stream.read_exact(&mut body).unwrap();
                    assert_eq!(body.as_slice(), expected);
                }
                let reply = reply.to_string();
                write!(stream, "HTTP/1.0 200 OK\r\nContent-Length: {}\r\n\r\n{reply}", reply.len()).unwrap();
            });
            (port, worker)
        }

        let (port, ready) = stub(json!({"model_alias":"vision", "is_sleeping":false, "build_info":"test"}), "GET /props");
        assert!(!unload_sleeping_worker(port, "vision", port).unwrap());
        ready.join().unwrap();

        let (port, sleeping) = stub(json!({"model_alias":"vision", "is_sleeping":true, "build_info":"test"}), "GET /props");
        let (router, stopped) = stub(json!({"success":true}), "POST /models/unload");
        assert!(unload_sleeping_worker(router, "vision", port).unwrap());
        sleeping.join().unwrap();
        stopped.join().unwrap();
    }
}
