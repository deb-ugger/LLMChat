use crate::llama_catalog::{self, LlamaCatalog, LlamaModelOverride, ServiceConfig};
use crate::managed_process::{self, ManagedProcess};
use llmchat_model_runtime::{idle::IdleSettings, llama_transport::{
    address, model_launch, probe, read_worker_status, service_json, ModelLaunch, WorkerStatus,
}};
use std::{collections::HashMap, fs, io::Write, net::TcpStream, path::{Path, PathBuf},
    process::{Command, Stdio}, sync::Mutex, time::{Duration, Instant}};
use tauri::{AppHandle, Manager};
use llama_catalog::security;

#[tauri::command]
pub fn model_security_settings(settings: Option<security::Options>) -> Result<security::Options, String> {
    if let Some(value) = settings { security::configure(value)?; }
    Ok(security::options())
}

pub fn guard(directory: &str, llama: bool, model: &str, agent: bool) -> Result<(), String> {
    let root = if !llama && directory.is_empty() {
        std::env::var_os("OLLAMA_MODELS").map(PathBuf::from)
            .or_else(|| std::env::var_os("USERPROFILE").map(|home|PathBuf::from(home).join(".ollama/models")))
            .ok_or("找不到 Ollama 模型目录")?
    } else { PathBuf::from(directory) };
    let local = if llama { Some(service_directory()?.join("models")) } else { None };
    let result = llama_catalog::guard_model(&root, local.as_deref(), model, agent);
    if result.is_err() && security::options().audit {
        let _ = crate::runtime_log("model-security", &format!("拒绝模型请求 {model}"));
    }
    result
}

#[tauri::command]
pub async fn check_local_model(directory: String, llama: bool, model: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || guard(&directory, llama, &model, false))
        .await.map_err(|e|e.to_string())?
}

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

#[tauri::command]
pub fn llama_cpp_idle_exit(app: AppHandle, port: u16, seconds: Option<u32>) -> Result<u32, String> {
    address(port)?;
    let idle = app.state::<IdleSettings>();
    if let Some(seconds) = seconds { idle.set_llama(port, seconds)?; }
    Ok(idle.llama_seconds(port))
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
        if security::options().offline { command.env("LLAMA_ARG_OFFLINE", "1"); }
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
