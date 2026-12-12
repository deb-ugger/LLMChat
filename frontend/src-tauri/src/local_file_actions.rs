use llmchat_file_core::{
    copy_local_path, game_image_encode, game_image_zip, read_file_range, write_atomic_export, FileReadRange,
};
use std::io::Write;
use std::path::Path;

#[tauri::command]
pub async fn copy_local_file(source: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || copy_local_path(Path::new(&source), Path::new(&path)))
        .await
        .map_err(|error| format!("另存为任务失败：{error}"))?
}

/// Save bytes with an atomic replacement after the background write completes.
#[tauri::command]
pub async fn write_file_bytes(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let body = request.body().clone();
    tauri::async_runtime::spawn_blocking(move || write_file_payload(body))
        .await.map_err(|error| error.to_string())?
}

fn write_file_payload(body: tauri::ipc::InvokeBody) -> Result<(), String> {
    use tauri::ipc::InvokeBody;

    let bytes: Vec<u8> = match body {
        InvokeBody::Raw(bytes) => bytes,
        // WebView's postMessage fallback serializes the binary frame as an array.
        InvokeBody::Json(value) if value.is_array() => {
            serde_json::from_value(value).map_err(|error| format!("文件写入数据无效：{error}"))?
        }
        InvokeBody::Json(value) => {
            #[derive(serde::Deserialize)]
            struct FileWrite { path: String, contents: Vec<u8> }
            let FileWrite { path, contents } = serde_json::from_value(value)
                .map_err(|error| format!("文件写入数据无效：{error}"))?;
            return write_file_contents(&path, &contents);
        }
    };
    let (length, payload) = bytes.split_first_chunk::<4>().ok_or("文件写入数据无效")?;
    let path_length = u32::from_le_bytes(*length) as usize;
    let (path, contents) = payload.split_at_checked(path_length).ok_or("文件写入数据无效")?;
    let path = std::str::from_utf8(path).map_err(|_| "文件路径编码无效")?;
    write_file_contents(path, contents)
}

fn write_file_contents(path: &str, contents: &[u8]) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("路径为空".to_string());
    }
    write_atomic_export(std::path::Path::new(path), |file| file.write_all(contents))
        .map_err(|error| format!("写入文件失败：{path}：{error}"))
}

#[test]
fn file_write_payload_handles_raw_and_json() {
    use tauri::ipc::InvokeBody;
    let directory = std::env::temp_dir().join(format!("llmchat-file-write-{}", std::process::id()));
    let path = directory.join("导出-📄.bin");
    let path_bytes = path.to_str().unwrap().as_bytes();
    let mut header = (path_bytes.len() as u32).to_le_bytes().to_vec();
    header.extend(path_bytes);
    let mut frame = header.clone();
    frame.extend([0, 128, 255]);

    write_file_payload(InvokeBody::Raw(frame.clone())).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), [0, 128, 255]);
    assert!(write_file_payload(InvokeBody::Raw(vec![5, 0, 0, 0, b'x'])).is_err());
    assert!(write_file_payload(InvokeBody::Raw(vec![1, 0, 0, 0, 255])).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), [0, 128, 255]);
    write_file_payload(InvokeBody::Json(serde_json::json!(header))).unwrap();
    assert!(std::fs::read(&path).unwrap().is_empty());
    write_file_payload(InvokeBody::Json(serde_json::json!({"path": path, "contents": [42]}))).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), [42]);
    std::fs::remove_file(&path).unwrap();
    std::fs::remove_dir(&directory).unwrap();
}

/// Read raw bytes from a path chosen via the open dialog.
#[tauri::command]
pub async fn read_file_bytes(path: String, range: Option<FileReadRange>) -> Result<tauri::ipc::Response, String> {
    if path.trim().is_empty() {
        return Err("路径为空".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = match range {
            Some(range) => read_file_range(&path, range),
            None => std::fs::read(&path),
        };
        bytes.map(tauri::ipc::Response::new).map_err(|error| format!("读取文件失败: {error}"))
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn begin_game_image_zip(id: String, path: String) -> Result<(), String> {
    game_image_zip::begin(id, path)
}

#[tauri::command]
pub async fn encode_game_image_download(request: tauri::ipc::Request<'_>) -> Result<tauri::ipc::Response, String> {
    use tauri::ipc::InvokeBody;
    let formats = request.headers().get("llmchat-image-formats").and_then(|value| value.to_str().ok())
        .ok_or("缺少图片转换格式")?.to_owned();
    let length = match request.body() {
        InvokeBody::Raw(bytes) => bytes.len(),
        InvokeBody::Json(value) => value.as_array().ok_or("图片转换输入无效")?.len(),
    };
    if length == 0 || length > game_image_encode::INPUT_LIMIT {
        return Err("图片超出转换大小限制，请选择原样 PNG".into());
    }
    let body = request.body().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let png = match body {
            InvokeBody::Raw(bytes) => bytes,
            InvokeBody::Json(value) => serde_json::from_value(value)
                .map_err(|error| format!("图片转换输入无效：{error}"))?,
        };
        game_image_encode::encode(&png, &formats).map(tauri::ipc::Response::new)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn append_game_image_zip(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let id = request.headers().get("llmchat-download-id").and_then(|value| value.to_str().ok())
        .ok_or("缺少图片下载编号")?;
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => game_image_zip::append(id, bytes),
        tauri::ipc::InvokeBody::Json(value) => {
            // WebView can switch to postMessage IPC, which sends typed arrays as JSON byte lists.
            let values = value.as_array().filter(|items| items.len() <= game_image_zip::CHUNK_LIMIT)
                .ok_or("未收到有效的图片 ZIP 分块")?;
            let bytes: Vec<_> = values.iter().map(|value| {
                value.as_u64().and_then(|byte| u8::try_from(byte).ok()).ok_or("图片 ZIP 分块包含无效字节")
            }).collect::<Result<_, _>>()?;
            game_image_zip::append(id, &bytes)
        }
    }
}

#[tauri::command]
pub async fn finish_game_image_zip(id: String, expected_bytes: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || game_image_zip::finish(&id, expected_bytes))
        .await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn cancel_game_image_zip(id: String) -> Result<(), String> {
    game_image_zip::cancel(&id)
}
