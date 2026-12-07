use crate::managed_process::{self, ManagedProcess};
use std::{collections::BTreeMap, io::{Read, Write}, net::{IpAddr, SocketAddr, TcpStream}, path::PathBuf, process::{Command, Stdio}, sync::Mutex, time::{Duration, Instant}};
use tauri::{AppHandle, Manager};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[derive(Default)]
pub struct OllamaChild(Mutex<BTreeMap<SocketAddr, (ManagedProcess, u8)>>);
static SERVICE_CHANGE: Mutex<()> = Mutex::new(());

fn address(host: &str, port: u16) -> Result<SocketAddr, String> {
    let ip: IpAddr = if host == "localhost" { "127.0.0.1".parse().unwrap() } else { host.parse().map_err(|_| "只能管理本机 Ollama 服务")? };
    if !ip.is_loopback() || port == 0 { return Err("只能管理本机 Ollama 服务".into()); }
    Ok(SocketAddr::new(ip, port))
}
fn service_json(address: SocketAddr, path: &str) -> Result<Option<serde_json::Value>, String> {
    service_request(address, path, None, Instant::now() + Duration::from_secs(3))
}
fn service_request(address: SocketAddr, path: &str, body: Option<&str>, deadline: Instant) -> Result<Option<serde_json::Value>, String> {
    let timeout = || deadline.checked_duration_since(Instant::now()).filter(|left| !left.is_zero())
        .ok_or_else(|| "等待 Ollama 服务超时".to_owned());
    let mut stream = match TcpStream::connect_timeout(&address, timeout()?) {
        Ok(stream) => stream,
        Err(error) if error.kind() == std::io::ErrorKind::ConnectionRefused => return Ok(None),
        Err(error) => return Err(format!("无法检查 Ollama 服务：{error}")),
    };
    stream.set_write_timeout(Some(timeout()?)).map_err(|e| e.to_string())?;
    match body {
        Some(body) => write!(stream, "POST {path} HTTP/1.0\r\nHost: {address}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()),
        None => write!(stream, "GET {path} HTTP/1.0\r\nHost: {address}\r\nConnection: close\r\n\r\n"),
    }.map_err(|e| e.to_string())?;
    stream.set_read_timeout(Some(timeout()?)).map_err(|e| e.to_string())?;
    let mut response = String::new();
    stream.take(1048576).read_to_string(&mut response).map_err(|e| e.to_string())?;
    let (head, body) = response.split_once("\r\n\r\n").ok_or("服务返回了无效 HTTP 响应")?;
    let value: serde_json::Value = serde_json::from_str(body).map_err(|_| "端口已被其他服务占用，未识别为 Ollama")?;
    if !head.lines().next().unwrap_or("").contains(" 200 ") { return Err("Ollama 服务状态查询失败".into()); }
    Ok(Some(value))
}

pub(crate) fn release_gpu_models(port: u16, deadline: Instant, owned: impl Fn() -> bool) -> Result<(), String> {
    let _change = SERVICE_CHANGE.try_lock().map_err(|_| "Ollama 服务正在切换")?;
    if !owned() { return Ok(()); }
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let loaded = || -> Result<Vec<String>, String> {
        let Some(value) = service_request(address, "/api/ps", None, deadline)? else { return Ok(Vec::new()) };
        let models = value["models"].as_array().ok_or("Ollama 未返回已加载模型列表")?;
        Ok(models.iter().filter(|model| model["size_vram"].as_u64().unwrap_or(0) > 0)
            .filter_map(|model| model["name"].as_str().map(str::to_owned)).collect())
    };
    let released = loaded()?;
    for model in &released {
        if !owned() { return Ok(()); }
        let body = serde_json::json!({"model": model, "keep_alive": 0, "stream": false}).to_string();
        service_request(address, "/api/generate", Some(&body), deadline)?;
    }
    if released.is_empty() { return Ok(()); }
    loop {
        if !owned() || !loaded()?.iter().any(|model| released.contains(model)) { return Ok(()); }
        std::thread::sleep(Duration::from_millis(50));
    }
}
fn probe(address: SocketAddr) -> Result<bool, String> {
    match service_json(address, "/api/version")? {
        None => Ok(false),
        Some(value) if value["version"].is_string() => Ok(true),
        _ => Err("端口已被其他服务占用，未识别为 Ollama".into()),
    }
}
fn hidden(command: &mut Command) {
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command.stdin(Stdio::null());
}
fn executable(models: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(models);
    let mut paths = if models.is_empty() { Vec::new() } else { vec![root.join("ollama.exe")] };
    if let Some(parent) = root.parent() { paths.push(parent.join("ollama.exe")); }
    for name in ["LOCALAPPDATA", "ProgramFiles"] {
        if let Some(base) = std::env::var_os(name) {
            paths.push(PathBuf::from(&base).join("Ollama/ollama.exe"));
            paths.push(PathBuf::from(base).join("Programs/Ollama/ollama.exe"));
        }
    }
    if let Some(path) = std::env::var_os("PATH") { paths.extend(std::env::split_paths(&path).map(|path| path.join("ollama.exe"))); }
    paths.into_iter().find(|path| path.is_file()).ok_or("未找到 ollama.exe，请安装 Ollama 并将其加入 PATH，或将程序放在模型目录的上一级目录".into())
}

#[tauri::command]
pub async fn ollama_service_status(host: String, port: u16) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || probe(address(&host, port)?)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ollama_model_vision(host: String, port: u16, models: Vec<String>) -> Result<BTreeMap<String, bool>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(read_model_vision(address(&host, port)?, models)))
        .await.map_err(|e| e.to_string())?
}

fn read_model_vision(address: SocketAddr, models: Vec<String>) -> BTreeMap<String, bool> {
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut matches = BTreeMap::new();
    for model in models {
        if Instant::now() >= deadline { break; }
        let body = serde_json::json!({"model": model}).to_string();
        let value = match service_request(address, "/api/show", Some(&body), deadline) {
            Ok(Some(value)) => value,
            Ok(None) => break,
            Err(_) => continue,
        };
        if let Some(capabilities) = value["capabilities"].as_array() {
            let has = |name| capabilities.iter().any(|value| value.as_str() == Some(name));
            matches.insert(model, has("vision") && (!has("embedding") || has("completion")));
        }
    }
    matches
}

#[tauri::command]
pub async fn ollama_runtime_status(app: AppHandle, host: String, port: u16) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let address = address(&host, port)?;
        let Some(value) = service_json(address, "/api/ps")? else {
            return Ok(serde_json::json!({"running": false, "parallel": null, "models": []}));
        };
        let models = value["models"].as_array().ok_or("Ollama 未返回已加载模型列表")?;
        let models: Vec<_> = models.iter().map(|model| serde_json::json!({
            "name": model["name"], "size": model["size"], "size_vram": model["size_vram"]
        })).collect();
        let state = app.state::<OllamaChild>();
        let mut owned = state.0.lock().map_err(|e| e.to_string())?;
        let parallel = match owned.get_mut(&address) {
            Some((child, lanes)) => if child.try_wait().map_err(|e| e.to_string())?.is_none() { Some(*lanes) } else { None },
            None => None,
        };
        Ok(serde_json::json!({"running": true, "parallel": parallel, "models": models}))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn ollama_idle_exit(app: AppHandle, host: String, port: u16) -> Result<u32, String> {
    let address = address(&host, port)?;
    Ok(app.state::<crate::local_model_idle::IdleSettings>().ollama_seconds(address).unwrap_or(300))
}

#[tauri::command]
pub async fn ollama_service_start(app: AppHandle, host: String, port: u16, models: String, proxy_enabled: bool, proxy_url: String, parallel: Option<u8>, idle_exit_seconds: Option<u32>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _change = SERVICE_CHANGE.lock().map_err(|e| e.to_string())?;
        managed_process::check_start_allowed()?;
        let address = address(&host, port)?;
        let idle = app.state::<crate::local_model_idle::IdleSettings>();
        let saved_seconds = idle.ollama_seconds(address);
        if let Some(seconds) = idle_exit_seconds { crate::local_model_idle::validate_seconds(seconds)?; }
        if probe(address)? {
            if idle_exit_seconds.is_some() && idle_exit_seconds != saved_seconds {
                return Err("请重启 Ollama 服务以应用模型退出时间".into());
            }
            return Ok(());
        }
        let parallel = parallel.unwrap_or(1).clamp(1, 4);
        if proxy_enabled && (!(proxy_url.starts_with("http://") || proxy_url.starts_with("https://")) || proxy_url.chars().any(char::is_whitespace)) { return Err("代理地址需为完整的 HTTP 或 HTTPS 地址".into()); }
        if !models.is_empty() && !PathBuf::from(&models).join("manifests").is_dir() && !PathBuf::from(&models).join("blobs").is_dir() { return Err("模型目录已失效，请重新选择".into()); }
        let program = executable(&models)?;
        let state = app.state::<OllamaChild>();
        let mut owned = state.0.lock().map_err(|e| e.to_string())?;
        let log_directory = app.path().app_log_dir().map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&log_directory).map_err(|e| e.to_string())?;
        let log = log_directory.join("ollama-service.log");
        let output = std::fs::OpenOptions::new().create(true).append(true).open(&log).map_err(|e| e.to_string())?;
        let log_offset = output.metadata().ok().map(|metadata| metadata.len());
        let mut command = Command::new(program);
        command.arg("serve").env("OLLAMA_NUM_PARALLEL", parallel.to_string()).env("OLLAMA_HOST", address.to_string()).env("NO_PROXY", "localhost,127.0.0.1,::1")
            .env_remove("HTTP_PROXY").env_remove("HTTPS_PROXY").env_remove("ALL_PROXY")
            .stdout(output.try_clone().map_err(|e| e.to_string())?).stderr(output);
        if !models.is_empty() { command.env("OLLAMA_MODELS", &models); }
        if proxy_enabled { command.env("HTTPS_PROXY", &proxy_url); }
        if let Some(seconds) = idle_exit_seconds.or(saved_seconds) {
            command.env("OLLAMA_KEEP_ALIVE", format!("{seconds}s"));
        }
        hidden(&mut command);
        if let Some((previous, _)) = owned.remove(&address) { previous.stop()?; }
        let mut child = ManagedProcess::start(&mut command).map_err(|e| format!("启动 Ollama 失败：{e}"))?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if let Err(error) = managed_process::check_start_allowed() {
                let _ = child.stop();
                return Err(error);
            }
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? { return Err(format!("Ollama 启动后退出（{status}），日志：{}", log.display())); }
            if probe(address).unwrap_or(false) {
                if address.ip() == IpAddr::V4(std::net::Ipv4Addr::LOCALHOST) {
                    if let Some(offset) = log_offset {
                        crate::local_gpu::track_ollama(port, child.id(), log, offset);
                    }
                }
                owned.insert(address, (child, parallel));
                if let Some(seconds) = idle_exit_seconds { idle.set_ollama(address, seconds)?; }
                return Ok(());
            }
            if Instant::now() >= deadline { let _ = child.stop(); return Err(format!("Ollama 启动后未就绪，日志：{}", log.display())); }
            std::thread::sleep(Duration::from_millis(200));
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ollama_service_stop(app: AppHandle, host: String, port: u16) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _change = SERVICE_CHANGE.lock().map_err(|e| e.to_string())?;
        stop_service(&app, address(&host, port)?)
    }).await.map_err(|e| e.to_string())?
}

pub fn stop_owned_services(app: &AppHandle) {
    let state = app.state::<OllamaChild>();
    if let Ok(mut current) = state.0.lock() {
        for (address, (child, _)) in std::mem::take(&mut *current) {
            let message = match child.stop() {
                Ok(()) => format!("Stopped owned Ollama service at {address}"),
                Err(error) => format!("Failed to stop owned Ollama service at {address}: {error}"),
            };
            let _ = crate::runtime_log("ollama-shutdown", &message);
        }
    };
}

fn stop_service(app: &AppHandle, address: SocketAddr) -> Result<(), String> {
    let port = address.port();
    let state = app.state::<OllamaChild>();
    let current = state.0.lock().map_err(|e| e.to_string())?.remove(&address);
    if let Some((mut child, _)) = current {
        let running = child.try_wait().map_err(|e| e.to_string())?.is_none();
        child.stop()?;
        if running { return Ok(()); }
    }
    if !probe(address)? { return Ok(()); }
    {
        // Only the listener on this port, with Ollama's executable and serve command, may be stopped.
        let ip = address.ip();
        let script = format!(r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ids = @(Get-NetTCPConnection -LocalPort {port} -State Listen |
    Where-Object {{ $_.LocalAddress -in @('{ip}', '0.0.0.0', '::') }} |
    Select-Object -ExpandProperty OwningProcess -Unique)
$stopped = 0
foreach ($processId in $ids) {{
    $p = Get-CimInstance Win32_Process -Filter "ProcessId = $processId"
    if ([IO.Path]::GetFileName($p.ExecutablePath) -ieq 'ollama.exe' -and $p.CommandLine -match '(?i)\bserve\b') {{
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId = $($p.ParentProcessId)"
        if ($parent -and [IO.Path]::GetFileName($parent.ExecutablePath) -ieq 'ollama app.exe' -and
            [IO.Path]::GetDirectoryName($parent.ExecutablePath) -ieq [IO.Path]::GetDirectoryName($p.ExecutablePath)) {{
            Stop-Process -Id $parent.ProcessId -ErrorAction Stop
        }}
        if (Get-Process -Id $processId -ErrorAction SilentlyContinue) {{ Stop-Process -Id $processId -ErrorAction Stop }}
        $stopped++
    }}
}}
if (!$stopped) {{ throw '未能验证监听端口的 Ollama 服务进程，无法自动调整服务' }}
"#);
        let mut command = Command::new("powershell.exe");
        command.args(["-NoProfile", "-NonInteractive", "-Command", &script]); hidden(&mut command);
        let output = command.output().map_err(|e| e.to_string())?;
        if !output.status.success() { return Err(format!("关闭 Ollama 失败：{}", String::from_utf8_lossy(&output.stderr))); }
    }
    for _ in 0..25 { if !probe(address)? { return Ok(()); } std::thread::sleep(Duration::from_millis(200)); }
    Err("服务仍在运行，可能被 Ollama 托盘重新启动，请从托盘退出".into())
}
