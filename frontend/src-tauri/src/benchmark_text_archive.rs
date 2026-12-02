use serde_json::{json, Value};
use std::io::{self, Read, Seek, SeekFrom, Write};

const MAGIC: &[u8; 4] = b"BTX1";
const HEADER: u64 = 8;
const OFFSET_BYTES: u64 = 8;
const MAX_PAGE: usize = 7 * 1024 * 1024;

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

// The offset table lets readers fetch a page from long runs without parsing previous samples.
fn write_rows(file: &mut (impl Write + Seek), rows: &[Value]) -> io::Result<()> {
    let count = u32::try_from(rows.len()).map_err(|_| invalid("逐条正文数量过多"))?;
    let mut file = io::BufWriter::new(file);
    file.write_all(MAGIC)?;
    file.write_all(&count.to_le_bytes())?;
    file.seek(SeekFrom::Start(HEADER + (u64::from(count) + 1) * OFFSET_BYTES))?;
    let mut offsets = Vec::with_capacity(rows.len() + 1);
    let mut position = HEADER + (u64::from(count) + 1) * OFFSET_BYTES;
    for row in rows {
        offsets.push(position);
        let bytes = serde_json::to_vec(row).map_err(io::Error::other)?;
        file.write_all(&bytes)?;
        position += bytes.len() as u64;
    }
    offsets.push(position);
    file.seek(SeekFrom::Start(HEADER))?;
    for offset in offsets {
        file.write_all(&offset.to_le_bytes())?;
    }
    file.flush()
}

fn read_page(file: &mut (impl Read + Seek), offset: u64, limit: u32) -> io::Result<Value> {
    if !(1..=100).contains(&limit) {
        return Err(invalid("分页参数无效，每页最多100项"));
    }
    let file_end = file.seek(SeekFrom::End(0))?;
    file.rewind()?;
    let mut header = [0u8; HEADER as usize];
    file.read_exact(&mut header)?;
    if &header[..4] != MAGIC {
        return Err(invalid("不支持的逐条正文归档版本"));
    }
    let total = u64::from(u32::from_le_bytes(header[4..].try_into().unwrap()));
    let rows_start = HEADER + (total + 1) * OFFSET_BYTES;
    if file_end < rows_start {
        return Err(invalid("逐条正文归档索引不完整"));
    }
    let count = total.saturating_sub(offset).min(u64::from(limit)) as usize;
    let mut items: Vec<Value> = Vec::with_capacity(count);
    if count > 0 {
        file.seek(SeekFrom::Start(HEADER + offset * OFFSET_BYTES))?;
        let mut table = vec![0u8; (count + 1) * OFFSET_BYTES as usize];
        file.read_exact(&mut table)?;
        let offsets: Vec<u64> = table
            .chunks_exact(OFFSET_BYTES as usize)
            .map(|bytes| u64::from_le_bytes(bytes.try_into().unwrap()))
            .collect();
        if offsets[0] < rows_start || *offsets.last().unwrap() > file_end {
            return Err(invalid("逐条正文归档索引越界"));
        }
        file.seek(SeekFrom::Start(offsets[0]))?;
        let mut remaining = MAX_PAGE;
        for pair in offsets.windows(2) {
            let length = pair[1]
                .checked_sub(pair[0])
                .filter(|length| *length > 0)
                .ok_or_else(|| invalid("逐条正文归档索引无效"))?;
            if length >= remaining as u64 {
                if items.is_empty() {
                    return Err(invalid("单条正文归档超过分页响应上限"));
                }
                break;
            }
            let mut bytes = vec![0; length as usize];
            file.read_exact(&mut bytes)?;
            items.push(serde_json::from_slice(&bytes).map_err(io::Error::other)?);
            remaining -= bytes.len() + 1;
        }
    }
    let next = offset + items.len() as u64;
    let mut page = json!({ "offset": offset, "total": total, "items": items });
    if next < total {
        page["nextOffset"] = json!(next);
    }
    Ok(page)
}

fn archive_path(queue_id: &str, run_id: &str) -> Result<std::path::PathBuf, String> {
    super::validate_benchmark_record_ids(queue_id, run_id)?;
    Ok(super::LOG_DIRECTORY
        .get()
        .ok_or("日志目录尚未初始化")?
        .join("game-benchmark-text")
        .join(queue_id)
        .join(format!("{run_id}.btx")))
}

#[tauri::command]
pub async fn write_game_benchmark_text_details(
    queue_id: String,
    run_id: String,
    items: Vec<Value>,
) -> Result<(), String> {
    let path = archive_path(&queue_id, &run_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        super::write_atomic_export(&path, |file| write_rows(file, &items))
            .map_err(|error| format!("保存逐条正文归档失败：{error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_game_benchmark_text_details(
    queue_id: String,
    run_id: String,
    offset: u64,
    limit: u32,
) -> Result<Value, String> {
    let path = archive_path(&queue_id, &run_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::File::open(path)
            .and_then(|mut file| read_page(&mut file, offset, limit))
            .map_err(|error| format!("读取逐条正文归档失败：{error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn seeks_to_unicode_rows_and_reports_next_offset() {
        let rows = [json!({"source":"日本語"}), json!({"source":"甲"}), json!({"source":"乙"})];
        let mut file = Cursor::new(Vec::new());
        write_rows(&mut file, &rows).unwrap();
        assert_eq!(read_page(&mut file, 1, 1).unwrap(), json!({"offset":1,"total":3,"items":[rows[1]],"nextOffset":2}));
        assert_eq!(read_page(&mut file, 2, 2).unwrap(), json!({"offset":2,"total":3,"items":[rows[2]]}));
        assert_eq!(read_page(&mut file, u64::MAX, 2).unwrap()["items"], json!([]));
    }

    #[test]
    fn large_pages_stop_at_a_row_and_reject_truncated_indexes() {
        let rows = [json!("x".repeat(MAX_PAGE / 2)), json!("y".repeat(MAX_PAGE / 2))];
        let mut file = Cursor::new(Vec::new());
        write_rows(&mut file, &rows).unwrap();
        assert_eq!(read_page(&mut file, 0, 2).unwrap()["nextOffset"], 1);
        file.get_mut().pop();
        assert!(read_page(&mut file, 1, 1).is_err());
    }
}
