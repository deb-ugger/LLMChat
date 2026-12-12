//! Loopback-only Ollama protocol and the service transition lock.
use std::{io::{Read, Write}, net::{IpAddr, SocketAddr, TcpStream}, sync::Mutex, time::{Duration, Instant}};

pub static SERVICE_CHANGE: Mutex<()> = Mutex::new(());

pub fn address(host: &str, port: u16) -> Result<SocketAddr, String> {
    let ip: IpAddr = if host == "localhost" { "127.0.0.1".parse().unwrap() } else { host.parse().map_err(|_| "只能管理本机 Ollama 服务")? };
    if !ip.is_loopback() || port == 0 { return Err("只能管理本机 Ollama 服务".into()); }
    Ok(SocketAddr::new(ip, port))
}
pub fn service_json(address: SocketAddr, path: &str) -> Result<Option<serde_json::Value>, String> {
    service_request(address, path, None, Instant::now() + Duration::from_secs(3))
}
pub fn service_request(address: SocketAddr, path: &str, body: Option<&str>, deadline: Instant) -> Result<Option<serde_json::Value>, String> {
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

pub fn release_gpu_models(port: u16, deadline: Instant, owned: &dyn Fn() -> bool) -> Result<(), String> {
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
pub fn probe(address: SocketAddr) -> Result<bool, String> {
    match service_json(address, "/api/version")? {
        None => Ok(false),
        Some(value) if value["version"].is_string() => Ok(true),
        _ => Err("端口已被其他服务占用，未识别为 Ollama".into()),
    }
}
