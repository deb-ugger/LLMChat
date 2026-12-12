use llmchat_native_ocr::{Engine, Line};
use tauri::{Manager, Resource, ResourceId, Webview};

struct NativeOcr(Engine);
impl Resource for NativeOcr {}

#[tauri::command]
pub async fn open_native_game_ocr(webview: Webview) -> Result<ResourceId, String> {
    let root = webview.path().resource_dir().map_err(|e| e.to_string())?.join("resources");
    let engine = tauri::async_runtime::spawn_blocking(move || Engine::open(&root))
        .await.map_err(|e| e.to_string())??;
    Ok(webview.resources_table().add(NativeOcr(engine)))
}

#[tauri::command]
pub async fn recognize_native_game_image(webview: Webview, request: tauri::ipc::Request<'_>) -> Result<Vec<Line>, String> {
    let id = request.headers().get("llmchat-ocr-session").and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<ResourceId>().ok()).ok_or("缺少原生 OCR 会话")?;
    let engine = webview.resources_table().get::<NativeOcr>(id).map_err(|e| e.to_string())?;
    let body = request.body().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = match body {
            tauri::ipc::InvokeBody::Raw(bytes) => bytes,
            tauri::ipc::InvokeBody::Json(value) => serde_json::from_value(value).map_err(|e| format!("图片数据无效：{e}"))?,
        };
        engine.0.recognize(&bytes)
    }).await.map_err(|e| e.to_string())?
}
