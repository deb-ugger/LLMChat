use crate::managed_process::ManagedProcess;
mod session_api;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Rect, Url, WebviewUrl};

const NODE: &str = "node_modules/node-win-x64/bin/node.exe";
const CLI: &str = "node_modules/@deepseek-ai/dsh/lib/bin.js";
const VIEW: &str = "dsh-workspace";
const MODEL_SELECTION_PATH: &str = "/.llmchat-model-picker";
const SESSION_SELECTION_PATH: &str = "/.llmchat-session-selection";
const START_PREFIX: &str = "llmchat-dsh-model-start: ";
const LOCAL_STANDARD: &str = include_str!("dsh_local_standard.json");

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
    model: String,
    label: String,
    source: String,
    api_url: String,
    api_key: String,
    context_window: u32,
    vision: bool,
    startup: Option<ModelStartup>,
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum ModelStartup {
    LlamaCpp {
        port: u16, directory: String, context_size: u32, slots: u8,
        model_overrides: HashMap<String, crate::llama_catalog::LlamaModelOverride>,
    },
    Ollama {
        host: String, port: u16, models: String, proxy_enabled: bool, proxy_url: String, parallel: u8,
    },
}

impl ModelStartup {
    fn matches(&self, endpoint: &Url) -> bool {
        if endpoint.scheme() != "http" { return false; }
        let port = endpoint.port_or_known_default();
        let host = match endpoint.host_str() {
            Some("localhost") => Some("127.0.0.1"),
            Some("[::1]") => Some("::1"),
            host => host,
        };
        match self {
            Self::LlamaCpp { port: bound, .. } => port == Some(*bound) && host == Some("127.0.0.1"),
            Self::Ollama { host: bound_host, port: bound, .. } => port == Some(*bound) && host == Some(bound_host.as_str()),
        }
    }

    async fn start(&self, app: AppHandle) -> Result<(), String> {
        match self {
            Self::LlamaCpp { port, directory, context_size, slots, model_overrides } => {
                crate::llama_cpp::llama_cpp_start(app, *port, directory.clone(), *context_size, Some(*slots),
                    None, Some(true), Some(model_overrides.clone())).await.map_err(|error| format!("llama.cpp 启动失败：{error}"))
            }
            Self::Ollama { host, port, models, proxy_enabled, proxy_url, parallel } => {
                crate::ollama::ollama_service_start(app, host.clone(), *port, models.clone(), *proxy_enabled,
                    proxy_url.clone(), Some(*parallel), None).await.map_err(|error| format!("Ollama 启动失败：{error}"))
            }
        }
    }
}

#[derive(Deserialize)]
struct ModelStartRequest { id: u64, index: usize }

fn local_model_endpoints(models: &[LocalModel]) -> Result<HashMap<Url, Option<usize>>, String> {
    let mut result = HashMap::new();
    for (index, model) in models.iter().enumerate() {
        let mut url = loopback_model_url(&model.api_url)?;
        let managed = model.startup.as_ref().is_some_and(|startup| startup.matches(&url));
        let path = format!("{}/chat/completions", url.path().trim_end_matches('/'));
        url.set_path(&path);
        if managed {
            result.insert(url, Some(index));
        } else {
            result.entry(url).or_insert(None);
        }
    }
    Ok(result)
}

struct Workbench {
    process: ManagedProcess,
    url: Option<Url>,
    models: Vec<LocalModel>,
    peer: session_api::Peer,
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
        "schedule", "ui-schedule", "entry-customization", "ui-agent-preset",
        "ui-agent-team", "ui-subagent", "ui-settings-subagent", "ui-plan", "ui-goal",
        "ui-workflow-run", "ui-jobs", "ui-message-feedback",
        "plugin-recommendations", "client-ui-plugin-recommendations", "ui-cordis", "session-telemetry-otel",
        "web-search-deepseek", "web-fetch-http", "web-deepseek-api", "tool-web",
        "ui-brand-official", "ui-settings-session-log", "session-log-deepseek", "desktop-product-telemetry",
        "product-analytics", "action-cards", "client-ui-action-cards", "creation-recommendations", "client-ui-creation-recommendations",
    ].into_iter().map(|id| json!({ "id": id, "disabled": true })).collect();
    let standard = serde_json::from_str::<Value>(LOCAL_STANDARD)
        .map_err(|error| format!("DSH 本地标准预设无效：{error}"))?;
    // Existing sessions and saved defaults can still refer to these preset IDs.
    for id in ["ptc", "minimal", "cordis"] {
        patch.push(json!({ "id": format!("preset-{id}"), "config": {
            "id": id, "plugins": standard["config"]["plugins"]
        }}));
    }
    patch.push(standard);
    let mut providers = Vec::new();
    let mut keys = Vec::new();
    for (index, model) in models.iter().enumerate() {
        let endpoint = loopback_model_url(&model.api_url)?;
        let id = format!("llmchat-local-{index}");
        let key = format!("LLMCHAT_DSH_LOCAL_KEY_{index}");
        keys.push((key.clone(), if model.api_key.is_empty() { "local".into() } else { model.api_key.clone() }));
        let input = if model.vision { vec!["text", "image"] } else { vec!["text"] };
        providers.push(json!({
            "id": id, "name": "@deepseek-ai/dsh-llm-pi-ai/provider",
            "config": {
                "provider": id, "displayName": model.label, "api": "openai-completions", "baseURL": endpoint.as_str(),
                "apiKeyEnv": key, "retryPolicy": { "mode": "normal", "maxRetries": 0 },
                "compat": { "supportsDeveloperRole": false, "supportsStore": false, "supportsReasoningEffort": false },
                "models": [{ "id": model.model, "name": format!("{} · {}", model.label, model.source), "contextWindow": model.context_window, "input": input }],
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
        let endpoints = local_model_endpoints(&models)?;
        let can_start_models = endpoints.values().any(Option::is_some);
        if let Some(view) = app.get_webview(VIEW) { view.close().map_err(|error| error.to_string())?; }
        if let Some(active) = workbench.take() { active.process.stop()?; }
        let runtime = runtime()?;
        let root = app.state::<crate::speech::SpeechStorage>().0.join("dsh").join("web");
        let workspace = root.join("workspace");
        std::fs::create_dir_all(&workspace).map_err(|error| error.to_string())?;
        patch.push(json!({ "id": "workspace-controller", "config": { "documentsDirectory": root } }));
        let config = root.join("llmchat-local.yml");
        let mut command = Command::new(runtime.join(NODE));
        if !endpoints.is_empty() {
            let hook = root.join("llmchat-model-fetch.mjs");
            std::fs::write(&hook, include_str!("dsh_model_fetch.mjs")).map_err(|error| error.to_string())?;
            let import = Url::from_file_path(hook).map_err(|_| "DSH 本地服务启动脚本路径无效")?;
            patch.push(json!({ "insert": [{ "id": "llmchat-local-model-fetch", "name": import.as_str() }] }));
            command.arg("--import").arg(import.as_str())
                .env("LLMCHAT_DSH_MODEL_ENDPOINTS", serde_json::to_string(&endpoints).map_err(|error| error.to_string())?);
        }
        write_config(&config, &patch)?;
        let local_tools = [runtime.join("node_modules/node-win-x64/bin"), runtime.join("node_modules/.bin")];
        let inherited = std::env::var_os("PATH").unwrap_or_default();
        let path = std::env::join_paths(local_tools.into_iter().chain(std::env::split_paths(&inherited)))
            .map_err(|error| error.to_string())?;
        command.arg(runtime.join(CLI)).args(["--profile", "web", "--patch"]).arg(config)
            .args(["--host", "127.0.0.1", "--port", "0", "--no-open"]).current_dir(workspace)
            .env("PATH", path).env("DSH_HOME", root).env("DSH_TELEMETRY_DISABLED", "1")
            .env("DSH_PERMISSION_MODE", "workspace-write").env("NO_PROXY", "127.0.0.1,localhost,::1").envs(keys)
            .stdin(if can_start_models { Stdio::piped() } else { Stdio::null() })
            .stderr(Stdio::null()).stdout(Stdio::piped());
        let mut child = ManagedProcess::start_service(&mut command)?;
        let mut stdin = child.take_stdin();
        let stdout = child.take_stdout().ok_or("无法读取 DSH 启动状态")?;
        let pid = child.id();
        let (tx, rx) = mpsc::sync_channel(1);
        let owner = app.clone();
        let startup: Vec<_> = models.iter().map(|model| model.startup.clone()).collect();
        std::thread::spawn(move || {
            let mut tx = Some(tx);
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(url) = workbench_url(&line) {
                    if let Some(sender) = tx.take() { let _ = sender.send(url); }
                }
                if let (Some(input), Some(payload)) = (stdin.as_mut(), line.strip_prefix(START_PREFIX)) {
                    let Ok(request) = serde_json::from_str::<ModelStartRequest>(payload) else { continue; };
                    let result = if endpoints.values().any(|index| *index == Some(request.index)) {
                        startup.get(request.index).and_then(Option::as_ref)
                            .ok_or_else(|| "该模型没有托管服务配置".to_owned())
                    } else { Err("该模型没有托管服务配置".into()) };
                    let result = result.and_then(|service| tauri::async_runtime::block_on(service.start(owner.clone())));
                    let result = json!({ "id": request.id, "error": result.err() });
                    if writeln!(input, "{result}").and_then(|_| input.flush()).is_err() { stdin = None; }
                }
            }
        });
        *workbench = Some(Workbench { process: child, url: None, models, peer: Default::default() });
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
pub async fn dsh_session_command(app: AppHandle, webview: tauri::Webview, request: Value, rpc_id: String) -> Result<Value, String> {
    if webview.label() != "main" { return Err("仅主窗口可调用本地会话接口".into()); }
    session_api::command(app, request, rpc_id).await
}

#[tauri::command]
pub async fn dsh_prepare_workbench(app: AppHandle, models: Vec<LocalModel>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || prepare_workbench(&app, models)).await.map_err(|error| error.to_string())?
}

#[derive(Deserialize)]
pub struct WorkbenchBounds { x: f64, y: f64, width: f64, height: f64 }

fn model_picker_configuration(app: &AppHandle, models: &[LocalModel]) -> (PathBuf, Vec<String>, Value) {
    let path = app.state::<crate::speech::SpeechStorage>().0.join("dsh/web/llmchat-model-picker.json");
    let ids: Vec<_> = models.iter().map(|model| model.model.clone()).collect();
    let enabled = std::fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok())
        .filter(|saved| saved.iter().any(|id| ids.contains(id)));
    let entries: Vec<_> = models.iter().enumerate().map(|(index, model)| json!({
        "id": model.model, "label": model.label, "source": model.source, "provider": format!("llmchat-local-{index}"),
    })).collect();
    (path, ids, json!({ "entries": entries, "enabled": enabled }))
}

fn save_model_selection(location: &Url, path: &Path, ids: &[String]) -> Result<(), String> {
    let requested: Vec<_> = location.query_pairs().filter_map(|(key, value)|
        (key == "model" && ids.iter().any(|id| id == value.as_ref())).then(|| value.into_owned())).collect();
    if requested.is_empty() { return Err("请至少保留一个模型。".into()); }
    let bytes = serde_json::to_vec(&requested).map_err(|error| error.to_string())?;
    std::fs::write(path, bytes).map_err(|error| format!("无法保存对话可选模型：{error}"))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionSelection {
    #[serde(skip_serializing_if = "Option::is_none")]
    session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subagent_address: Option<SubagentSelection>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SubagentSelection {
    parent_session_id: String,
    child_session_id: String,
    mode: String,
}

fn parse_session_selection(raw: &str) -> Option<SessionSelection> {
    if raw.len() > 1024 { return None; }
    let selection: SessionSelection = serde_json::from_str(raw).ok()?;
    let valid_id = |id: &str| !id.is_empty() && id.len() <= 128 &&
        id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
    if selection.session_id.as_deref().is_some_and(|id| !valid_id(id)) ||
        selection.subagent_address.as_ref().is_some_and(|address| {
            !valid_id(&address.parent_session_id) || !valid_id(&address.child_session_id) ||
            !matches!(address.mode.as_str(), "one-shot" | "continuable" | "unknown")
        }) {
        return None;
    }
    Some(selection)
}

#[tauri::command]
pub async fn dsh_layout_workbench(app: AppHandle, bounds: Option<WorkbenchBounds>, theme: Option<Value>) -> Result<(), String> {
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
        if let Some(theme) = theme {
            view.eval(format!("window.__llmchatDshApplyTheme?.({theme});")).map_err(|error| error.to_string())?;
        }
        return view.show().map_err(|error| error.to_string());
    }
    let state = app.state::<DshProcesses>();
    let (url, preferences, model_ids, picker) = {
        let guard = state.0.lock().map_err(|error| error.to_string())?;
        let workspace = guard.as_ref().ok_or("DSH 工作区尚未就绪。")?;
        let url = workspace.url.clone().ok_or("DSH 工作区尚未就绪。")?;
        let (preferences, model_ids, picker) = model_picker_configuration(&app, &workspace.models);
        (url, preferences, model_ids, picker)
    };
    let origin = url.origin();
    let owner = app.clone();
    let session_path = preferences.with_file_name("llmchat-session-selection.json");
    let saved_session = std::fs::read_to_string(&session_path).ok().and_then(|value| parse_session_selection(&value));
    let init = format!("window.__llmchatDshConfig = {};\n{}\n{}\n{}",
        json!({ "picker": picker, "theme": theme, "selectionPath": MODEL_SELECTION_PATH,
            "sessionSelectionPath": SESSION_SELECTION_PATH, "sessionSelection": saved_session }),
        include_str!("dsh_session_selection.js"), include_str!("dsh_workbench_brand.js"), include_str!("dsh_model_picker.js"));
    let builder = WebviewBuilder::new(VIEW, WebviewUrl::External(url))
        .initialization_script(init)
        .disable_drag_drop_handler()
        .on_navigation(move |location| {
            if location.origin() != origin { return false; }
            if location.path() == SESSION_SELECTION_PATH {
                if let Some(selection) = location.query_pairs().find(|(key, _)| key == "value")
                    .and_then(|(_, value)| parse_session_selection(&value)) {
                    if let Err(error) = crate::write_atomic_export(&session_path, |file| {
                        serde_json::to_writer(file, &selection).map_err(std::io::Error::other)
                    }) {
                        let _ = crate::runtime_log("dsh-session-selection", &error.to_string());
                    }
                }
                return false;
            }
            if location.path() != MODEL_SELECTION_PATH { return true; }
            let error = save_model_selection(location, &preferences, &model_ids).err();
            if let Some(view) = owner.get_webview(VIEW) {
                let _ = view.eval(format!("window.__llmchatDshModelPickerSaved?.({});", json!(error)));
            }
            false
        })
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
    fn session_selection_accepts_only_dsh_navigation_state() {
        let regular = json!({"sessionId": "session-005fd3c8-4e9b-40ff-a287-38ecaa8b4a7e"});
        assert_eq!(json!(parse_session_selection(&regular.to_string()).unwrap()), regular);
        let subagent = json!({"sessionId": "session-child", "subagentAddress": {
            "parentSessionId": "session-parent", "childSessionId": "session-child", "mode": "continuable"
        }});
        assert_eq!(json!(parse_session_selection(&subagent.to_string()).unwrap()), subagent);
        assert_eq!(json!(parse_session_selection("{}").unwrap()), json!({}));
        assert!(parse_session_selection(r#"{"sessionId":"../other"}"#).is_none());
        assert!(parse_session_selection(r#"{"sessionId":"session-child","content":"not navigation state"}"#).is_none());
    }

    #[test]
    fn local_workbench_keeps_the_login_token_private_and_has_no_cloud_provider() {
        assert!(workbench_url("dsh web: http://127.0.0.1:12345/?token=private").is_some());
        assert!(workbench_url("dsh web: http://example.com:12345/").is_none());
        assert!(loopback_model_url("https://api.example.com/v1/chat/completions").is_err());
        let model = LocalModel {
            model: "local-qwen".into(), label: "Qwen".into(), source: "llama.cpp".into(), api_url: "http://127.0.0.1:17814/v1/chat/completions".into(),
            api_key: "private".into(), context_window: 8192, vision: true, startup: None,
        };
        let endpoints = local_model_endpoints(std::slice::from_ref(&model)).unwrap();
        assert_eq!(endpoints.get(&Url::parse(&model.api_url).unwrap()), Some(&None));
        let (patch, keys) = workbench_patch(&[model]).unwrap();
        assert!(patch.iter().any(|value| value["id"] == "ui-settings-account" && value["disabled"] == true));
        assert!(patch.iter().any(|value| value["id"] == "llm-deepseek-account" && value["disabled"] == true));
        assert!(!serde_json::to_string(&patch).unwrap().contains("private"));
        let standard = patch.iter().find(|row| row["id"] == "preset-standard").unwrap();
        let plugins = standard["config"]["plugins"].as_array().unwrap();
        for id in ["preset-ptc", "preset-minimal", "preset-cordis"] {
            let legacy = patch.iter().find(|row| row["id"] == id).unwrap();
            assert_eq!(legacy["config"]["plugins"], standard["config"]["plugins"]);
        }
        for id in ["schedule", "ui-schedule", "entry-customization", "ui-agent-preset"] {
            assert!(patch.iter().any(|row| row["id"] == id && row["disabled"] == true));
        }
        assert!(plugins.iter().any(|plugin| plugin["id"] == "tool-fs"));
        assert!(!plugins.iter().any(|plugin| plugin["id"] == "tool-workflow"));
        assert_eq!(keys[0].1, "private");
        let provider_model = &patch.last().unwrap()["insert"][0]["config"]["models"][0];
        assert_eq!(provider_model["input"], json!(["text","image"]));
        assert_eq!(provider_model["name"], "Qwen · llama.cpp");
        assert_eq!(provider_model["id"], "local-qwen");
        assert_eq!(provider_model["contextWindow"], 8192);
        assert!(provider_model.get("maxTokens").is_none());
    }
}
