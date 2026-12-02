use crate::llama_catalog::{self, LlamaCatalog};
use std::{fs, io::{Read, Write}, net::{SocketAddr, TcpStream}, path::{Path, PathBuf},
    process::{Child, Command, Stdio}, sync::Mutex, time::{Duration, Instant}};
use tauri::{AppHandle, Manager};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[derive(Default)]
pub struct LlamaCppService(Mutex<Option<(u16, Child)>>);

#[derive(serde::Serialize)]
pub struct ServiceStatus { running: bool, managed: bool }

fn address(port: u16) -> Result<SocketAddr, String> {
    if port < 1024 || port == 11434 { return Err("请选择与 Ollama 不同的本地端口（1024–65535）".into()); }
    Ok(SocketAddr::from(([127, 0, 0, 1], port)))
}

fn probe(port: u16) -> Result<bool, String> {
    let address = address(port)?;
    let timeout = Duration::from_secs(2);
    let mut stream = match TcpStream::connect_timeout(&address, timeout) {
        Ok(stream) => stream,
        Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => return Ok(false),
        Err(e) => return Err(format!("无法连接 llama.cpp：{e}")),
    };
    stream.set_read_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    stream.set_write_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    write!(stream, "GET /props HTTP/1.0\r\nHost: {address}\r\nConnection: close\r\n\r\n").map_err(|e| e.to_string())?;
    let mut buf = String::new();
    stream.take(1024 * 1024).read_to_string(&mut buf).map_err(|e| e.to_string())?;
    let (headers, body) = buf.split_once("\r\n\r\n").ok_or("服务返回了无效 HTTP 响应")?;
    let props: serde_json::Value = serde_json::from_str(body).map_err(|_| "端口已占用，未识别为 llama.cpp")?;
    let identified = props["build_info"].is_string() || props["role"] == "router";
    if !headers.lines().next().unwrap_or("").contains(" 200 ") || !identified {
        return Err("端口已占用，或 llama.cpp 正在加载".into());
    }
    Ok(true)
}

fn program() -> Result<PathBuf, String> {
    let own = std::env::current_exe().map_err(|e| e.to_string())?;
    let file = own.parent().ok_or("无法确定软件目录")?.join("llama-review/runtime/llama-server.exe");
    if !file.is_file() { return Err(format!("找不到 llama-server.exe：{}", file.display())); }
    Ok(file)
}

fn hidden(command: &mut Command) {
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command.stdin(Stdio::null());
}

fn stop_child(child: &mut Child) -> Result<(), String> {
    if child.try_wait().map_err(|e| e.to_string())?.is_some() { return Ok(()); }
    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill.exe");
        hidden(&mut command);
        let result = command.args(["/PID", &child.id().to_string(), "/T", "/F"]).output()
            .map_err(|e| e.to_string())?;
        if !result.status.success() && child.try_wait().map_err(|e| e.to_string())?.is_none() {
            child.kill().map_err(|e| format!("无法关闭 llama.cpp 服务进程：{e}"))?;
        }
    }
    #[cfg(not(windows))]
    child.kill().map_err(|e| e.to_string())?;
    child.wait().map_err(|e| e.to_string())?;
    Ok(())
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
    hidden(&mut command);
    let status = command.output().map_err(|e| format!("无法查询监听进程：{e}"))?.status;
    match status.code() {
        Some(0) => Ok(()),
        Some(2) => Err(format!("无法确定端口 {port} 的唯一监听进程。请在原启动位置关闭服务。")),
        Some(3) => Err(format!("端口 {port} 的监听程序与本软件附带的 llama-server 路径不同。请在原启动位置关闭服务。")),
        Some(4) => Err(format!("无法读取端口 {port} 的监听进程路径。请在原启动位置关闭服务。")),
        _ => Err(format!("关闭端口 {port} 上的 llama.cpp 服务失败。请在原启动位置关闭服务。")),
    }
}

fn stop_service(port: u16, owned: &mut Option<(u16, Child)>) -> Result<(), String> {
    if let Some((_, child)) = owned.as_mut().filter(|(owned_port, _)| *owned_port == port) {
        if child.try_wait().map_err(|e| e.to_string())?.is_none() {
            stop_child(child)?;
            *owned = None;
            return Ok(());
        }
        *owned = None;
    }
    if !probe(port)? { return Ok(()); }
    #[cfg(windows)]
    return stop_portable_listener(port);
    #[cfg(not(windows))]
    Err("这个 llama-server 由其他程序启动，请先在原启动位置关闭。".into())
}

#[tauri::command]
pub async fn llama_cpp_catalog(directory: String) -> Result<LlamaCatalog, String> {
    tauri::async_runtime::spawn_blocking(move || llama_catalog::scan(Path::new(&directory)))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn llama_cpp_status(app: AppHandle, port: u16) -> Result<ServiceStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let running = probe(port)?;
        let state = app.state::<LlamaCppService>();
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        let managed = running && match &mut *guard {
            Some((owned_port, child)) if *owned_port == port => child.try_wait().map_err(|e| e.to_string())?.is_none(),
            _ => false,
        };
        Ok(ServiceStatus { running, managed })
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn llama_cpp_start(app: AppHandle, port: u16, directory: String, context_size: u32, restart: Option<bool>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if context_size != 0 && !(1024..=131072).contains(&context_size) { return Err("上下文长度应为 0 或 1024–131072".into()); }
        let state = app.state::<LlamaCppService>();
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        let running = probe(port)?;
        let restart = restart.unwrap_or(false);
        if running && !restart { return Err("服务已开启。更改目录或上下文后，请重启服务。".into()); }
        if let Some((owned_port, child)) = guard.as_mut() {
            if !(restart && *owned_port == port) && child.try_wait().map_err(|e| e.to_string())?.is_none() {
                return Err("请先关闭已由本软件启动的 llama.cpp 服务".into());
            }
        }
        let exe = program()?;
        let catalog = llama_catalog::scan(Path::new(&directory))?;
        let preset = llama_catalog::router_preset(&catalog)?;
        let log_root = app.path().app_log_dir().map_err(|e| e.to_string())?;
        fs::create_dir_all(&log_root).map_err(|e| e.to_string())?;
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
        let ini = log_root.join(format!("llama-models-{port}-{stamp}.ini"));
        fs::write(&ini, preset).map_err(|e| e.to_string())?;
        let log = log_root.join(format!("llama-service-{port}.log"));
        let output = fs::OpenOptions::new().create(true).append(true).open(&log).map_err(|e| e.to_string())?;
        let mut command = Command::new(exe);
        command.args(["--host", "127.0.0.1", "--port", &port.to_string(), "--cors-origins", "localhost",
            "--no-cors-credentials", "--models-max", "1", "--parallel", "1", "--sleep-idle-seconds", "30",
            "--models-preset"]).arg(ini);
        if context_size != 0 { command.args(["--ctx-size", &context_size.to_string()]); }
        command.stdout(output.try_clone().map_err(|e| e.to_string())?).stderr(output);
        hidden(&mut command);
        if restart {
            stop_service(port, &mut guard)?;
            let target = address(port)?;
            let deadline = Instant::now() + Duration::from_secs(5);
            while TcpStream::connect_timeout(&target, Duration::from_millis(200)).is_ok() {
                if Instant::now() >= deadline { return Err("旧服务尚未释放端口，无法重启 llama.cpp".into()); }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        let mut child = command.spawn().map_err(|e| format!("启动 llama.cpp 失败：{e}"))?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if let Some(exit) = child.try_wait().map_err(|e| e.to_string())? {
                return Err(format!("llama.cpp 启动后退出（{exit}）。日志：{}", log.display()));
            }
            if probe(port).unwrap_or(false) { *guard = Some((port, child)); return Ok(()); }
            if Instant::now() >= deadline {
                stop_child(&mut child)?;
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
