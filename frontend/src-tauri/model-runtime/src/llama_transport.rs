//! Local router and worker queries. Model-specific requests to a sleeping router
//! can wake the worker, so these reads retain the direct worker-port checks.
use std::{io::{Read, Write}, net::{SocketAddr, TcpListener, TcpStream}, time::Duration};
use serde_json::Value;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerStatus {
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

pub fn address(port: u16) -> Result<SocketAddr, String> {
    if port < 1024 || port == 11434 { return Err("请选择与 Ollama 不同的本地端口（1024–65535）".into()); }
    Ok(SocketAddr::from(([127, 0, 0, 1], port)))
}

pub fn service_json(port: u16, endpoint: &str) -> Result<Option<Value>, String> {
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

pub fn probe(port: u16) -> Result<Option<Value>, String> {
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
pub struct ModelLaunch {
    model: String,
    slots: Option<u32>,
    context_per_slot: Option<u32>,
    mtp_draft_tokens: Option<u32>,
}

pub fn model_launch(entry: &Value) -> Option<ModelLaunch> {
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

pub fn sleeping_workers(port: u16) -> Result<Vec<(String, u16)>, String> {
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

pub fn unload_sleeping_worker(port: u16, model: &str, worker_port: u16) -> Result<bool, String> {
    // Check the live child directly. A model-specific request to the router can wake it.
    let Some(props) = probe(worker_port)? else { return Ok(false); };
    if props["is_sleeping"] != true || props["model_alias"].as_str() != Some(model) { return Ok(false); }
    let body = serde_json::json!({"model": model}).to_string();
    Ok(service_request(port, "/models/unload", Some(&body))?.is_some_and(|reply| reply["success"] == true))
}

pub fn read_worker_status(port: u16, router: &Value, models: Option<&Value>, managed: bool) -> Option<WorkerStatus> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
