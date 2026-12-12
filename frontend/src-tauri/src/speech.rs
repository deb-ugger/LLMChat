use llmchat_speech_core::{cancel_job, commit, create_job, decode_chunk, list_jobs, probe, read_preview,
    register_output_root, resume_job, save_elapsed, Chunk, Job, ListedJob, Options, Preview, Source};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub struct SpeechStorage(pub PathBuf);
type Result<T> = std::result::Result<T, String>;
fn err(error: impl std::fmt::Display) -> String { error.to_string() }

fn tools(app: &AppHandle) -> Result<PathBuf> {
    let path = app.path().resource_dir().map_err(err)?.join("resources").join("ffmpeg");
    if !path.join("ffmpeg.exe").is_file() || !path.join("ffprobe.exe").is_file() {
        return Err("缺少音频解码组件，请更新完整便携版。".into());
    }
    Ok(path)
}

#[tauri::command]
pub fn speech_environment(app: AppHandle) -> Result<serde_json::Value> {
    let executable = std::env::current_exe().map_err(err)?;
    let program_dir = executable.parent().ok_or("无法确定软件目录")?;
    Ok(serde_json::json!({
        "outputRoot": program_dir.join("speech-output"),
        "legacyOutputRoot": app.path().app_local_data_dir().map_err(err)?.join("speech-output"),
        "toolsReady": tools(&app).is_ok()
    }))
}
#[tauri::command]
pub async fn speech_probe(app: AppHandle, path: String) -> Result<Source> {
    let dir = tools(&app)?;
    tauri::async_runtime::spawn_blocking(move || probe(&dir, Path::new(&path))).await.map_err(err)?
}
#[tauri::command]
pub async fn speech_create_job(app: AppHandle, root: String, id: String, source: Source, options: Options, output_date: String) -> Result<Job> {
    register_output_root(&app.state::<SpeechStorage>().0, Path::new(&root))?;
    tauri::async_runtime::spawn_blocking(move || create_job(Path::new(&root), id, source, options, &output_date)).await.map_err(err)?
}

#[tauri::command]
pub async fn speech_list_jobs(app: AppHandle, root: String) -> Result<Vec<ListedJob>> {
    register_output_root(&app.state::<SpeechStorage>().0, Path::new(&root))?;
    tauri::async_runtime::spawn_blocking(move || list_jobs(Path::new(&root))).await.map_err(err)?
}
#[tauri::command]
pub async fn speech_resume_job(folder: String) -> Result<Job> {
    tauri::async_runtime::spawn_blocking(move || resume_job(Path::new(&folder))).await.map_err(err)?
}
#[tauri::command]
pub async fn speech_decode_chunk(app: AppHandle, folder: String, offset: f64) -> Result<tauri::ipc::Response> {
    let dir = tools(&app)?;
    tauri::async_runtime::spawn_blocking(move || decode_chunk(&dir, Path::new(&folder), offset).map(tauri::ipc::Response::new)).await.map_err(err)?
}
#[tauri::command]
pub async fn speech_commit_chunk(folder: String, chunk: Chunk, elapsed_ms: Option<u64>) -> Result<Job> {
    tauri::async_runtime::spawn_blocking(move || commit(Path::new(&folder), chunk, elapsed_ms)).await.map_err(err)?
}
#[tauri::command]
pub async fn speech_save_elapsed(folder: String, elapsed_ms: u64) -> Result<u64> {
    tauri::async_runtime::spawn_blocking(move || save_elapsed(Path::new(&folder), elapsed_ms)).await.map_err(err)?
}
#[tauri::command]
pub async fn speech_cancel_job(folder: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || cancel_job(Path::new(&folder))).await.map_err(err)?
}

#[tauri::command]
pub async fn speech_read_result(folder: String, page: usize, query: Option<String>) -> Result<Preview> {
    tauri::async_runtime::spawn_blocking(move || read_preview(Path::new(&folder), page, query.as_deref().unwrap_or(""))).await.map_err(err)?
}
