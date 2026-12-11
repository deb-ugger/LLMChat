use crate::managed_process::ManagedProcess;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

fn stop_file(operation_id: &str) -> Result<std::path::PathBuf, String> {
    if operation_id.len() != 36 || !operation_id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') { return Err("无效嵌字任务标识".into()); }
    Ok(std::env::temp_dir().join(format!("llmchat-unity-{operation_id}.stop")))
}

#[tauri::command]
pub fn unity_offline_stop(operation_id: String) -> Result<(), String> {
    std::fs::write(stop_file(&operation_id)?, b"stop").map_err(|e| format!("无法中止嵌字任务：{e}"))
}

#[tauri::command]
pub async fn unity_offline_run(app: AppHandle, action: String, mut request: serde_json::Value, on_progress: tauri::ipc::Channel<serde_json::Value>, operation_id: Option<String>) -> Result<serde_json::Value, String> {
    if !["workspace", "translation-directory", "resume-info", "save-task", "reset-step", "prepare-rescan", "finish-rescan", "find", "inspect", "generate-il2cpp-types", "font-plan", "scan", "load", "save", "save-text-states", "save-image", "save-image-states", "preview-image", "mosaic-status", "mosaic-preview", "mosaic-save", "mosaic-finish-deployment", "discard-deployment-output", "finish-deployment-output", "mosaic-select", "download-image", "export", "apply", "uninstall", "installation-status"].contains(&action.as_str()) {
        return Err("未知嵌字操作".into());
    }
    let helper = app.path().resource_dir().map_err(|e| e.to_string())?
        .join("resources").join("unity").join("llmchat-unity.exe");
    if !helper.is_file() {
        return Err("缺少嵌字组件，请先运行 scripts/prepare-unity-tools.ps1 并重新构建软件。".into());
    }
    let stop = operation_id.map(|id| stop_file(&id)).transpose()?;
    if let Some(path) = &stop { request["stopFile"] = serde_json::json!(path); }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut command = Command::new(helper);
        command.args([action, std::process::id().to_string()])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        command.arg("--progress");
        let mut child = ManagedProcess::start(&mut command).map_err(|e| format!("无法启动嵌字组件：{e}"))?;
        let mut stdout = child.take_stdout().ok_or("无法打开组件输出")?;
        // Drain output while sending a potentially large saved project to avoid a full pipe.
        let stdin = child.take_stdin().ok_or("无法打开组件输入")?;
        let send = std::thread::spawn(move || -> Result<(), String> {
            let mut writer = BufWriter::new(stdin);
            serde_json::to_writer(&mut writer, &request).map_err(|e| e.to_string())?;
            writer.flush().map_err(|e| e.to_string())
        });
        let stderr = child.take_stderr().ok_or("无法打开组件进度输出")?;
        let progress = std::thread::spawn(move || -> Result<String, String> {
            let mut errors = Vec::new();
            for line in BufReader::new(stderr).lines() {
                let line = line.map_err(|e| e.to_string())?;
                if let Some(json) = line.strip_prefix("LLMCHAT_PROGRESS ") {
                    let value = serde_json::from_str(json).map_err(|e| format!("嵌字进度无效：{e}"))?;
                    let _ = on_progress.send(value);
                } else { errors.push(line); }
            }
            Ok(errors.join("\n"))
        });
        let (output, status) = child.communicate(|| {
            let mut bytes = Vec::new();
            stdout.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            Ok(bytes)
        })?;
        let sent = send.join().map_err(|_| "写入嵌字请求失败")?;
        let errors = progress.join().map_err(|_| "读取嵌字进度失败")??;
        if !status.success() {
            return Err(if errors.is_empty() { format!("嵌字组件退出：{status}") } else { errors });
        }
        sent?;
        serde_json::from_slice(&output?).map_err(|e| format!("嵌字组件响应无效：{e}"))
    }).await;
    if let Some(path) = stop { let _ = std::fs::remove_file(path); }
    result.map_err(|e| e.to_string())?
}
