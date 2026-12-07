use crate::managed_process::ManagedProcess;
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Rect, Url, WebviewUrl};

const NODE: &str = "node_modules/node-win-x64/bin/node.exe";
const CLI: &str = "node_modules/@deepseek-ai/dsh/lib/bin.js";
const VIEW: &str = "dsh-workspace";

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
    model: String,
    label: String,
    api_url: String,
    api_key: String,
    context_window: u32,
    vision: bool,
}

struct Workbench {
    process: ManagedProcess,
    url: Option<Url>,
    models: Vec<LocalModel>,
}

#[derive(Default)]
pub struct DshProcesses(Mutex<Option<Workbench>>);

fn runtime() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    let bundle_root = exe.with_file_name("resources").join("dsh-runtime");
    let bundled = std::fs::read_to_string(bundle_root.join("current.txt")).ok().and_then(|name| {
        let name = name.trim();
        (name.len() == 64 && name.bytes().all(|byte| byte.is_ascii_hexdigit())).then(|| bundle_root.join(name))
    });
    let development = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tools/dsh-runtime");
    bundled.into_iter().chain([development])
        .find(|path| path.join(NODE).is_file() && path.join(CLI).is_file())
        .ok_or_else(|| "缺少 dsh 运行时。请使用包含 dsh 的 Windows 便携版。".into())
}

fn loopback_model_url(address: &str) -> Result<Url, String> {
    let mut url = Url::parse(address).map_err(|_| "本地模型地址无效")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !local || !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() ||
        url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("DSH 工作区仅接受本机模型地址".into());
    }
    let path = url.path().trim_end_matches('/');
    let base = path.strip_suffix("/chat/completions").unwrap_or(path).to_owned();
    url.set_path(if base.is_empty() { "/v1" } else { &base });
    Ok(url)
}

fn workbench_patch(models: &[LocalModel]) -> Result<(Vec<Value>, Vec<(String, String)>), String> {
    let mut patch: Vec<_> = [
        "deepseek-auth", "llm-deepseek", "llm-deepseek-account", "session-title-llm",
        "ui-settings-account", "ui-account-notifications", "ui-settings-models", "ui-connector-account",
        "mcp-account", "mcp-manager", "remote-connection", "ui-plugin-manager", "tool-plugin-manager",
        "plugin-recommendations", "client-ui-plugin-recommendations", "ui-cordis", "session-telemetry-otel",
        "web-search-deepseek", "web-fetch-http", "web-deepseek-api", "tool-web",
    ].into_iter().map(|id| json!({ "id": id, "disabled": true })).collect();
    let mut providers = Vec::new();
    let mut keys = Vec::new();
    for (index, model) in models.iter().enumerate() {
        let endpoint = loopback_model_url(&model.api_url)?;
        let id = format!("llmchat-local-{index}");
        let key = format!("LLMCHAT_DSH_LOCAL_KEY_{index}");
        keys.push((key.clone(), if model.api_key.is_empty() { "local".into() } else { model.api_key.clone() }));
        let context = model.context_window.clamp(1024, 1048576);
        let input = if model.vision { vec!["text", "image"] } else { vec!["text"] };
        providers.push(json!({
            "id": id, "name": "@deepseek-ai/dsh-llm-pi-ai/provider",
            "config": {
                "provider": id, "displayName": model.label, "api": "openai-completions", "baseURL": endpoint.as_str(),
                "apiKeyEnv": key, "retryPolicy": { "mode": "normal", "maxRetries": 0 },
                "compat": { "supportsDeveloperRole": false, "supportsStore": false, "supportsReasoningEffort": false },
                "models": [{ "id": model.model, "name": model.label, "contextWindow": context, "maxTokens": (context/2).min(4096), "input": input }],
            },
        }));
    }
    patch.push(json!({ "id": "agent-default-model", "config": {
        "provider": "llmchat-local-0", "model": models.first().map(|model| model.model.as_str()).unwrap_or("local-model"),
    }}));
    if !providers.is_empty() { patch.push(json!({ "insert": providers })); }
    Ok((patch, keys))
}

fn write_config(path: &Path, patch: &[Value]) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(patch).map_err(|error| error.to_string())?;
    std::fs::write(path, bytes).map_err(|error| format!("无法写入 DSH 本地配置：{error}"))
}

fn workbench_url(line: &str) -> Option<Url> {
    let url = Url::parse(line.trim().strip_prefix("dsh web: ")?).ok()?;
    (url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some()
        && url.username().is_empty() && url.password().is_none() && url.path() == "/")
        .then_some(url)
}

fn prepare_workbench(app: &AppHandle, models: Vec<LocalModel>) -> Result<(), String> {
    let state = app.state::<DshProcesses>();
    let (pid, receiver) = {
        let mut workbench = state.0.lock().map_err(|error| error.to_string())?;
        if let Some(active) = workbench.as_mut() {
            if active.process.try_wait().map_err(|error| error.to_string())?.is_none() {
                if active.url.is_none() { return Err("DSH 工作区正在启动。".into()); }
                if active.models == models { return Ok(()); }
            }
        }
        let (mut patch, keys) = workbench_patch(&models)?;
        if let Some(view) = app.get_webview(VIEW) { view.close().map_err(|error| error.to_string())?; }
        if let Some(active) = workbench.take() { active.process.stop()?; }
        let runtime = runtime()?;
        let root = app.state::<crate::speech::SpeechStorage>().0.join("dsh").join("web");
        let workspace = root.join("workspace");
        std::fs::create_dir_all(&workspace).map_err(|error| error.to_string())?;
        patch.push(json!({ "id": "workspace-controller", "config": { "documentsDirectory": root } }));
        let config = root.join("llmchat-local.yml");
        write_config(&config, &patch)?;
        let mut command = Command::new(runtime.join(NODE));
        let local_tools = [runtime.join("node_modules/node-win-x64/bin"), runtime.join("node_modules/.bin")];
        let inherited = std::env::var_os("PATH").unwrap_or_default();
        let path = std::env::join_paths(local_tools.into_iter().chain(std::env::split_paths(&inherited)))
            .map_err(|error| error.to_string())?;
        command.arg(runtime.join(CLI)).args(["--profile", "web", "--patch"]).arg(config)
            .args(["--host", "127.0.0.1", "--port", "0", "--no-open"]).current_dir(workspace)
            .env("PATH", path).env("DSH_HOME", root).env("DSH_TELEMETRY_DISABLED", "1")
            .env("DSH_PERMISSION_MODE", "workspace-write").env("NO_PROXY", "127.0.0.1,localhost,::1").envs(keys)
            .stdin(Stdio::null()).stderr(Stdio::null()).stdout(Stdio::piped());
        let mut child = ManagedProcess::start(&mut command)?;
        let stdout = child.take_stdout().ok_or("无法读取 DSH 启动状态")?;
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
        *workbench = Some(Workbench { process: child, url: None, models });
        (pid, rx)
    };
    let url = receiver.recv_timeout(Duration::from_secs(35));
    let mut workbench = state.0.lock().map_err(|error| error.to_string())?;
    let active = workbench.as_mut().filter(|value| value.process.id() == pid).ok_or("DSH 工作区已关闭。")?;
    match url {
        Ok(url) => { active.url = Some(url); Ok(()) }
        Err(error) => {
            if let Some(value) = workbench.take() { let _ = value.process.stop(); }
            Err(match error {
                mpsc::RecvTimeoutError::Timeout => "DSH 工作区启动超时。",
                mpsc::RecvTimeoutError::Disconnected => "DSH 工作区在就绪前已退出。",
            }.into())
        }
    }
}

#[tauri::command]
pub async fn dsh_prepare_workbench(app: AppHandle, models: Vec<LocalModel>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || prepare_workbench(&app, models)).await.map_err(|error| error.to_string())?
}

#[derive(Deserialize)]
pub struct WorkbenchBounds { x: f64, y: f64, width: f64, height: f64 }

#[tauri::command]
pub async fn dsh_layout_workbench(app: AppHandle, bounds: Option<WorkbenchBounds>) -> Result<(), String> {
    let view = app.get_webview(VIEW);
    let Some(bounds) = bounds else {
        if let Some(view) = view { view.hide().map_err(|error| error.to_string())?; }
        return Ok(());
    };
    if ![bounds.x, bounds.y, bounds.width, bounds.height].into_iter().all(f64::is_finite) {
        return Err("DSH 显示区域无效".into());
    }
    let window = app.get_window("main").ok_or("找不到 LLMChat 主窗口")?;
    let scale = window.scale_factor().map_err(|error| error.to_string())?;
    let window_size = window.inner_size().map_err(|error| error.to_string())?.to_logical::<f64>(scale);
    let x = bounds.x.clamp(0.0, window_size.width);
    let y = bounds.y.clamp(0.0, window_size.height);
    let width = (bounds.x + bounds.width).clamp(x, window_size.width) - x;
    let height = (bounds.y + bounds.height).clamp(y, window_size.height) - y;
    if width < 1.0 || height < 1.0 {
        if let Some(view) = view { view.hide().map_err(|error| error.to_string())?; }
        return Ok(());
    }
    let position = LogicalPosition::new(x, y);
    let size = LogicalSize::new(width, height);
    if let Some(view) = view {
        view.set_bounds(Rect { position: position.into(), size: size.into() }).map_err(|error| error.to_string())?;
        return view.show().map_err(|error| error.to_string());
    }
    let state = app.state::<DshProcesses>();
    let url = state.0.lock().map_err(|error| error.to_string())?.as_ref()
        .and_then(|workspace| workspace.url.clone()).ok_or("DSH 工作区尚未就绪。")?;
    let origin = url.origin();
    let builder = WebviewBuilder::new(VIEW, WebviewUrl::External(url))
        .disable_drag_drop_handler()
        .on_navigation(move |location| location.origin() == origin)
        .on_new_window(|_, _| NewWindowResponse::Deny);
    window.add_child(builder, position, size).map(|_| ()).map_err(|error| format!("无法显示 DSH 工作区：{error}"))
}

pub fn stop_owned_services(app: &AppHandle) {
    let state = app.state::<DshProcesses>();
    if let Ok(mut workbench) = state.0.lock() {
        if let Some(active) = workbench.take() { let _ = active.process.stop(); }
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_workbench_keeps_the_login_token_private_and_has_no_cloud_provider() {
        assert!(workbench_url("dsh web: http://127.0.0.1:12345/?token=private").is_some());
        assert!(workbench_url("dsh web: http://example.com:12345/").is_none());
        assert!(loopback_model_url("https://api.example.com/v1/chat/completions").is_err());
        let model = LocalModel {
            model: "local-qwen".into(), label: "Qwen".into(), api_url: "http://127.0.0.1:17814/v1/chat/completions".into(),
            api_key: "private".into(), context_window: 8192, vision: true,
        };
        let (patch, keys) = workbench_patch(&[model]).unwrap();
        assert!(patch.iter().any(|value| value["id"] == "ui-settings-account" && value["disabled"] == true));
        assert!(patch.iter().any(|value| value["id"] == "llm-deepseek-account" && value["disabled"] == true));
        assert!(!serde_json::to_string(&patch).unwrap().contains("private"));
        assert_eq!(keys[0].1, "private");
        assert_eq!(patch.last().unwrap()["insert"][0]["config"]["models"][0]["input"], json!(["text","image"]));
    }
}
