//! Local file operations independent of Tauri's request and window lifecycle.
use std::path::Path;
pub mod game_image_encode;
pub mod game_image_zip;

pub fn write_atomic_export(
    target: &std::path::Path,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> std::io::Result<()> {
    use std::fs::{self, OpenOptions};
    use std::io;
    use std::path::Path;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_EXPORT: AtomicU64 = AtomicU64::new(0);
    let parent = target.parent().filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;

    let (temporary, mut file) = loop {
        let sequence = NEXT_EXPORT.fetch_add(1, Ordering::Relaxed);
        let temporary = parent.join(format!(".llmchat-export-{}-{sequence}.tmp", std::process::id()));
        match OpenOptions::new().write(true).create_new(true).open(&temporary) {
            Ok(file) => break (temporary, file),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    };

    let written = write(&mut file).and_then(|()| file.sync_all());
    drop(file);
    // std::fs::rename also replaces an existing file on Windows.
    if let Err(error) = written.and_then(|()| fs::rename(&temporary, target)) {
        if let Err(cleanup) = fs::remove_file(&temporary) {
            return Err(io::Error::new(error.kind(), format!(
                "{error}；无法清理临时文件 {}：{cleanup}", temporary.display()
            )));
        }
        return Err(error);
    }
    Ok(())
}

#[derive(serde::Deserialize)]
pub struct FileReadRange {
    offset: u64,
    length: usize,
}

pub fn read_file_range(path: &str, range: FileReadRange) -> std::io::Result<Vec<u8>> {
    use std::io::{Error, ErrorKind, Read, Seek, SeekFrom};

    const MAX_CHUNK: usize = 16 * 1024 * 1024;
    if range.length == 0 || range.length > MAX_CHUNK {
        return Err(Error::new(ErrorKind::InvalidInput, "文件读取分块大小无效"));
    }
    let mut file = std::fs::File::open(path)?;
    file.seek(SeekFrom::Start(range.offset))?;
    let mut bytes = vec![0; range.length];
    file.read_exact(&mut bytes)?;
    Ok(bytes)
}

pub fn copy_local_path(source: &Path, target: &Path) -> Result<(), String> {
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
    write_atomic_export(target, |output| {
        let mut input = std::fs::File::open(source)?;
        std::io::copy(&mut input, output).map(|_| ())
    }).map_err(|error| format!("无法写入另存文件 {}：{error}", target.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn range_and_copy_preserve_the_source_and_reject_self_overwrite() {
        let folder = std::env::temp_dir().join(format!("llmchat-file-core-{}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        let path = folder.join("source.bin");
        let target = folder.join("target.bin");
        std::fs::write(&path, b"012345").unwrap();
        assert!(copy_local_path(&path, &path).is_err());
        copy_local_path(&path, &target).unwrap();
        assert_eq!(read_file_range(target.to_str().unwrap(), FileReadRange { offset: 2, length: 3 }).unwrap(), b"234");
        assert!(read_file_range(path.to_str().unwrap(), FileReadRange { offset: 5, length: 2 }).is_err());
        std::fs::remove_file(path).unwrap();
        std::fs::remove_file(target).unwrap();
        std::fs::remove_dir(folder).unwrap();
    }
}
