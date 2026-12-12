use llmchat_file_core::copy_local_path;
use std::path::Path;

#[cfg(not(test))]
#[tauri::command]
pub async fn copy_local_file(source: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || copy_local_path(Path::new(&source), Path::new(&path)))
        .await
        .map_err(|error| format!("另存为任务失败：{error}"))?
}
