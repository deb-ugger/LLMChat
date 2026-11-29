use std::path::Path;

#[cfg(not(test))]
#[tauri::command]
pub async fn copy_local_file(source: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || copy_local_path(Path::new(&source), Path::new(&path)))
        .await
        .map_err(|error| format!("另存为任务失败：{error}"))?
}

fn copy_local_path(source: &Path, target: &Path) -> Result<(), String> {
    if !source.is_absolute() || !target.is_absolute() {
        return Err("源文件和保存位置必须为绝对路径".into());
    }
    let metadata = std::fs::metadata(source).map_err(|error| format!("无法读取源文件：{error}"))?;
    if !metadata.is_file() { return Err("另存为只支持文件，不支持文件夹".into()); }
    let original = source.canonicalize().map_err(|error| format!("无法读取源文件位置：{error}"))?;
    match target.canonicalize() {
        Ok(destination) if destination == original => return Err("保存位置不能与原文件相同".into()),
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(format!("无法读取保存位置：{error}")),
        _ => {}
    }
    crate::write_atomic_export(target, |output| {
        let mut input = std::fs::File::open(source)?;
        std::io::copy(&mut input, output).map(|_| ())
    }).map_err(|error| format!("无法写入另存文件 {}：{error}", target.display()))
}
