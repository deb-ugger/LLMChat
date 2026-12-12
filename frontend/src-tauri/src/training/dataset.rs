use super::{access::exclusive, storage::{managed, software_directory, write_metadata}};
use serde_json::Value;
use tauri::Manager;
use std::{borrow::Cow, fs, path::{Path, PathBuf}};
use tauri::ipc::{Channel, InvokeBody, Request};

pub(super) fn dataset_directory(software: &Path, local: &Path, id: &str) -> Result<PathBuf, String> {
    if id.len() != 36 || id.chars().enumerate().any(|(i,c)| if [8,13,18,23].contains(&i) { c != '-' } else { !c.is_ascii_hexdigit() }) {
        return Err("数据集工作副本标识无效".into());
    }
    let current = software.join("training-datasets");
    let legacy = local.join("training-datasets");
    let root = if !current.join(id).exists() && legacy.join(id).exists() { &legacy } else { &current };
    let owner = if root == &legacy { local } else { software };
    if root.exists() { managed(owner, root)?; }
    let path = root.join(id);
    if path.exists() { managed(root, &path)?; }
    Ok(path)
}

#[tauri::command]
pub fn training_dataset_directory(app: tauri::AppHandle, dataset_work_id: String) -> Result<PathBuf,String> {
    dataset_directory(&software_directory()?, &app.path().app_local_data_dir().map_err(|error| error.to_string())?, &dataset_work_id)
}

pub(super) fn work(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    let path = training_dataset_directory(app.clone(), id.to_owned())?;
    let path = managed(path.parent().ok_or("数据集目录无效")?, &path)?;
    for name in ["manifest.json", "review.csv"] { managed(&path, &path.join(name))?; }
    let manifest: serde_json::Value = serde_json::from_slice(&fs::read(path.join("manifest.json")).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    let annotation = manifest["annotationsFile"].as_str().ok_or("数据集缺少标注文件")?;
    if Path::new(annotation).components().count() != 1 { return Err("标注文件路径无效".into()); }
    managed(&path, &path.join(annotation))?;
    let images = path.join("images");
    managed(&path, &images)?;
    for entry in fs::read_dir(&images).map_err(|error| error.to_string())? { managed(&path, &entry.map_err(|error| error.to_string())?.path())?; }
    Ok(path)
}
pub(super) fn snapshot(dataset: &Path, output: &Path) -> Result<PathBuf,String> {
    let target=output.join("snapshot");fs::create_dir(&target).map_err(|e|e.to_string())?;
    let manifest:Value=serde_json::from_slice(&fs::read(dataset.join("manifest.json")).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    let annotation=manifest["annotationsFile"].as_str().ok_or("缺少标注文件")?;
    for name in ["manifest.json","review.csv",annotation] {
        let source=managed(dataset,&dataset.join(name))?;
        fs::copy(source,target.join(name)).map_err(|e|e.to_string())?;
    }
    let annotation_path = target.join(annotation);
    let mut labels: Value = serde_json::from_slice(&fs::read(&annotation_path).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    let mut changed = false;
    if let Some(samples) = labels["samples"].as_object_mut() {
        for sample in samples.values_mut() {
            if let Some(boxes) = sample.get_mut("mosaic").and_then(|mosaic|mosaic.get_mut("boxes")).and_then(Value::as_array_mut) {
                for item in boxes {
                    if let Some(coordinates) = item.get("box").filter(|value|value.is_array()).cloned() { *item=coordinates;changed=true; }
                }
            }
        }
    }
    if changed { write_metadata(&annotation_path,&labels)?; }
    fs::create_dir(target.join("images")).map_err(|e|e.to_string())?;
    let mut copied = std::collections::HashSet::new();
    for image in manifest["images"].as_array().ok_or("图片索引无效")? {
        let hash=image["sha256"].as_str().ok_or("图片哈希无效")?;
        if hash.len()!=64 || !hash.chars().all(|c|c.is_ascii_hexdigit()) {return Err("图片哈希无效".into());}
        if !copied.insert(hash) { continue; }
        let name=format!("images/{hash}.png");
        fs::copy(managed(dataset,&dataset.join(&name))?,target.join(name)).map_err(|e|e.to_string())?;
    }
    Ok(target)
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

#[tauri::command]
pub fn write_training_dataset_file(app: tauri::AppHandle, request: Request<'_>) -> Result<(), String> {
    let id = request.headers().get("llmchat-dataset-id")
        .and_then(|value| value.to_str().ok()).ok_or("缺少数据集工作副本编号")?;
    let name = request.headers().get("llmchat-dataset-file")
        .and_then(|value| value.to_str().ok()).ok_or("缺少数据集文件名")?;
    let image = name.strip_prefix("images/").and_then(|value| value.strip_suffix(".png"));
    if !["manifest.json", "annotations.work.json", "review.csv"].contains(&name) &&
        !image.is_some_and(valid_hash) {
        return Err("无效的数据集文件名".into());
    }
    let directory = training_dataset_directory(app, id.to_owned())?;
    if image.is_some() && directory.join("images").exists() {
        managed(&directory, &directory.join("images"))?;
    }
    let bytes: Cow<'_, [u8]> = match request.body() {
        InvokeBody::Raw(bytes) => Cow::Borrowed(bytes),
        InvokeBody::Json(value) => Cow::Owned(serde_json::from_value::<Vec<u8>>(value.clone())
            .map_err(|_| "无效的数据集文件数据")?),
    };
    llmchat_file_core::write_atomic_export(&directory.join(name), |file| {
        std::io::Write::write_all(file, &bytes)
    }).map_err(|error| format!("保存数据集文件失败：{error}"))
}

fn link_images(source: &Path, directory: &Path, hashes: &[String], progress: impl Fn(usize)) -> Result<(), String> {
    if hashes.iter().any(|hash| !valid_hash(hash)) {
        return Err("数据集图片编号无效".into());
    }
    let source = source.join("images").canonicalize().map_err(|error| error.to_string())?;
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let images = directory.join("images");
    fs::create_dir(&images).map_err(|error| error.to_string())?;
    let mut created: Vec<PathBuf> = Vec::new();
    let result = (|| {
        for (index, hash) in hashes.iter().enumerate() {
            let name = format!("{hash}.png");
            let original = managed(&source, &source.join(&name))?;
            let target = images.join(name);
            fs::hard_link(original, &target).map_err(|error|
                format!("无法共用图片，请确认两个数据集位于同一磁盘分区且支持硬链接，或选择「复制全部图片」：{error}"))?;
            created.push(target);
            progress(index + 1);
        }
        Ok(())
    })();
    if result.is_err() {
        for target in created { let _ = fs::remove_file(target); }
        let _ = fs::remove_dir(images);
    }
    result
}

#[tauri::command]
pub async fn link_training_dataset_images(app: tauri::AppHandle, dataset_work_id: String,
    source_directory: String, hashes: Vec<String>, progress: Channel<usize>) -> Result<(), String> {
    let directory = training_dataset_directory(app, dataset_work_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        link_images(Path::new(&source_directory), &directory, &hashes, |count| { let _ = progress.send(count); })
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn remove_training_dataset_image(app: tauri::AppHandle, dataset_work_id: String, hash: String) -> Result<(), String> {
    if !valid_hash(&hash) { return Err("数据集图片编号无效".into()); }
    let directory = training_dataset_directory(app, dataset_work_id)?;
    let images = directory.join("images");
    let path = images.join(format!("{hash}.png"));
    if !path.exists() { return Ok(()); }
    managed(&directory, &images)?;
    managed(&images, &path)?;
    fs::remove_file(path).map_err(|error| format!("删除工作副本图片失败：{error}"))
}

fn checked_dataset_directory(directory: &Path, id: &str) -> Result<Option<PathBuf>, String> {
    if !directory.is_absolute() || directory.file_name().and_then(|name| name.to_str()) != Some(id) {
        return Err("数据集删除路径无效".into());
    }
    if !directory.exists() { return Ok(None); }
    let parent = directory.parent().ok_or("数据集目录无效")?.canonicalize().map_err(|error| error.to_string())?;
    let resolved = directory.canonicalize().map_err(|error| error.to_string())?;
    if resolved != parent.join(id) || !resolved.is_dir() {
        return Err("数据集删除路径超出工作副本目录".into());
    }
    Ok(Some(resolved))
}

#[tauri::command]
pub async fn remove_training_dataset(app: tauri::AppHandle, dataset_work_id: String) -> Result<(), String> {
    let directory = training_dataset_directory(app, dataset_work_id.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _exclusive = exclusive()?;
        if checked_dataset_directory(&directory, &dataset_work_id)?.is_none() { return Ok(()); }
        use std::os::windows::ffi::OsStrExt;
        use windows::{core::PCWSTR, Win32::UI::Shell::{
            SHFileOperationW, SHFILEOPSTRUCTW, FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
        }};
        let paths: Vec<u16> = directory.as_os_str().encode_wide().chain([0, 0]).collect();
        let mut operation = SHFILEOPSTRUCTW {
            wFunc: FO_DELETE, pFrom: PCWSTR(paths.as_ptr()),
            fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT).0 as u16,
            ..Default::default()
        };
        let result = unsafe { SHFileOperationW(&mut operation) };
        if result != 0 || operation.fAnyOperationsAborted.as_bool() {
            return Err(format!("删除数据集失败，系统返回码 {result}"));
        }
        Ok(())
    }).await.map_err(|error| error.to_string())?
}
