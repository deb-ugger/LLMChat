use llmchat_model_runtime::managed_process::ManagedProcess;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, ErrorKind, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, LazyLock, Mutex};

// Only small commit positions are retained; transcript bodies stay on disk.
#[derive(Clone, Copy)]
enum Position { Ready(f64, usize), NeedsReplay }
type JobPosition = Arc<Mutex<Option<Position>>>;
static POSITIONS: LazyLock<Mutex<HashMap<PathBuf, JobPosition>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
static ROOTS_LOCK: Mutex<()> = Mutex::new(());
// The preview pane pages through one transcript at a time.
#[derive(Default)]
struct PreviewIndex {
    folder: PathBuf,
    length: u64,
    modified: Option<std::time::SystemTime>,
    committed: u64,
    end: f64,
    query: String,
    matches: Vec<(u64, usize)>,
}
static PREVIEW_INDEX: LazyLock<Mutex<PreviewIndex>> = LazyLock::new(|| Mutex::new(PreviewIndex::default()));
const PENDING_MARKER: &str = ".llmchat-speech-pending";
const PENDING_SIGNATURE: &[u8] = b"llmchat-speech-pending-v1\n";
type Result<T> = std::result::Result<T, String>;
fn err(error: impl std::fmt::Display) -> String { error.to_string() }

fn write_job_json(path: &Path, bytes: &[u8]) -> Result<()> {
    let temporary = path.with_extension("json.tmp");
    let saved = (|| {
        let mut file = File::create(&temporary).map_err(err)?;
        file.write_all(bytes).map_err(err)?;
        file.sync_data().map_err(err)?;
        drop(file);
        fs::rename(&temporary, path).map_err(err)
    })();
    if saved.is_err() { let _ = fs::remove_file(temporary); }
    saved
}

pub fn register_output_root(data: &Path, root: &Path) -> Result<()> {
    if !root.is_absolute() { return Err("语音输出目录必须是绝对路径".into()); }
    let _lock = ROOTS_LOCK.lock().unwrap();
    let registry = data.join("speech-output-roots.json");
    let mut roots: Vec<PathBuf> = if registry.exists() { serde_json::from_slice(&fs::read(&registry).map_err(err)?).map_err(err)? } else { Vec::new() };
    let root = if root.exists() { fs::canonicalize(root).map_err(err)? } else { root.to_path_buf() };
    if roots.contains(&root) { return Ok(()); }
    roots.push(root);
    write_job_json(&registry, &serde_json::to_vec(&roots).map_err(err)?)
}

struct UnpublishedJob { folder: PathBuf, published: bool }
impl Drop for UnpublishedJob {
    fn drop(&mut self) {
        if self.published { return; }
        POSITIONS.lock().unwrap().remove(&self.folder);
        let stem = self.folder.file_name().unwrap().to_string_lossy();
        for name in [PENDING_MARKER.to_string(), "job.json.tmp".into(), "progress.jsonl".into(), format!("{stem}.srt"), format!("{stem}.vtt"), format!("{stem}.txt")] {
            let path = self.folder.join(name);
            if path.is_file() { if let Err(error) = fs::remove_file(&path) { eprintln!("Speech temporary cleanup failed: {}: {error}", path.display()); } }
        }
        match fs::remove_dir(&self.folder) {
            Ok(()) => (),
            Err(error) if error.kind() == std::io::ErrorKind::DirectoryNotEmpty => (),
            Err(error) => eprintln!("Speech temporary cleanup failed: {}: {error}", self.folder.display()),
        }
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Cue { pub start: f64, pub end: f64, pub text: String }
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub model: String, pub language: String, pub chinese_script: String, pub formats: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub processing: Option<Processing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ranges: Option<Vec<AudioRange>>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct AudioRange { pub start: f64, pub end: f64 }
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Processing {
    pub mode: String, pub provider: String, pub model: String, pub proofread: bool, pub proofread_model: String,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Source { pub path: String, pub name: String, pub size: u64, pub modified: u64, pub duration: f64 }
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String, pub folder: String, pub source: Source, pub options: Options,
    pub offset: f64, pub cue_count: usize,
    #[serde(default)]
    pub elapsed_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_stem: Option<String>,
}
#[derive(Serialize)]
#[serde(untagged)]
pub enum ListedJob {
    Ready {
        #[serde(flatten)]
        job: Job,
        #[serde(rename = "recoveryError", skip_serializing_if = "Option::is_none")]
        recovery_error: Option<String>,
    },
    Broken {
        folder: String,
        name: String,
        #[serde(rename = "loadError")]
        load_error: String,
        #[serde(rename = "canClean")]
        can_clean: bool,
    },
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Chunk { pub from: f64, pub to: f64, pub cues: Vec<Cue>, pub text: String }
#[derive(Serialize)]
pub struct Preview { pub cues: Vec<Cue>, pub total: usize }

fn modified(path: &Path) -> Result<(u64, u64)> {
    let meta = fs::metadata(path).map_err(err)?;
    if !meta.is_file() { return Err("所选音频不是文件".into()); }
    let time = meta.modified().map_err(err)?.duration_since(std::time::UNIX_EPOCH).map_err(err)?.as_millis() as u64;
    Ok((meta.len(), time))
}
pub fn probe(tool_dir: &Path, source: &Path) -> Result<Source> {
    let (size, time) = modified(source)?;
    let output = ManagedProcess::output(Command::new(tool_dir.join("ffprobe.exe"))
        .args(["-v", "error", "-select_streams", "a:0", "-show_entries", "format=duration:stream=duration", "-of", "json"])
        .arg(source))?;
    if !output.status.success() { return Err(format!("无法读取音频：{}", String::from_utf8_lossy(&output.stderr))); }
    let data: serde_json::Value = serde_json::from_slice(&output.stdout).map_err(err)?;
    let duration = data["format"]["duration"].as_str().or_else(|| data["streams"][0]["duration"].as_str())
        .and_then(|s| s.parse::<f64>().ok()).filter(|n| n.is_finite() && *n > 0.0).ok_or("无法确定音频时长")?;
    if data["streams"].as_array().is_none_or(|streams| streams.is_empty()) { return Err("文件中没有音轨".into()); }
    Ok(Source { path: source.to_string_lossy().into_owned(), name: source.file_name().ok_or("无效文件名")?.to_string_lossy().into_owned(), size, modified: time, duration })
}
fn validate_options(options: &Options, duration: f64) -> Result<()> {
    if options.formats.is_empty() || options.formats.iter().any(|f| !["srt", "vtt", "txt"].contains(&f.as_str())) {
        return Err("至少选择一种有效输出格式".into());
    }
    if let Some(ranges) = &options.ranges {
        if ranges.is_empty() { return Err("请先选取音频片段".into()); }
        let mut previous = 0.0;
        for range in ranges {
            if !range.start.is_finite() || !range.end.is_finite() || range.start < previous || range.end > duration || range.end <= range.start {
                return Err("音频选段无效、重叠或超出原音频范围".into());
            }
            previous = range.end;
        }
    }
    Ok(())
}
fn load_job(folder: &Path) -> Result<Job> {
    parse_job(folder, &fs::read(folder.join("job.json")).map_err(err)?)
}
fn parse_job(folder: &Path, bytes: &[u8]) -> Result<Job> {
    let job: Job = serde_json::from_slice(bytes).map_err(err)?;
    let legacy_folder = format!("speech-{}", job.id);
    if folder.file_name().and_then(|n| n.to_str()) != Some(job.output_stem.as_deref().unwrap_or(&legacy_folder)) {
        return Err("不是有效的语音任务目录".into());
    }
    validate_options(&job.options, job.source.duration)?;
    Ok(Job { folder: folder.to_string_lossy().into_owned(), ..job })
}
fn next_chunk(reader: &mut impl BufRead, line: &mut Vec<u8>, expected: f64) -> Result<Option<Chunk>> {
    line.clear();
    reader.read_until(b'\n', line).map_err(err)?;
    // A torn final append is not committed; retry that audio window on resume.
    if line.last() != Some(&b'\n') { return Ok(None); }
    let chunk: Chunk = serde_json::from_slice(line).map_err(|e| format!("任务进度文件损坏：{e}"))?;
    if (chunk.from - expected).abs() > 0.001 || !chunk.to.is_finite() || chunk.to <= chunk.from {
        return Err("任务进度不连续".into());
    }
    Ok(Some(chunk))
}

fn visit_chunks(folder: &Path, repair: bool, mut visit: impl FnMut(Chunk)) -> Result<(f64, usize)> {
    let path = folder.join("progress.jsonl");
    let mut reader = BufReader::new(File::open(&path).map_err(err)?);
    let mut line = Vec::new();
    let mut valid_bytes = 0u64;
    let mut expected = 0.0;
    let mut cues = 0;
    while let Some(chunk) = next_chunk(&mut reader, &mut line, expected)? {
        expected = chunk.to;
        valid_bytes += line.len() as u64;
        cues += chunk.cues.len();
        visit(chunk);
    }
    if repair && !line.is_empty() {
        OpenOptions::new().write(true).open(path).map_err(err)?.set_len(valid_bytes).map_err(err)?;
    }
    Ok((expected, cues))
}
fn timestamp(seconds: f64, dot: bool) -> String {
    let ms = (seconds.max(0.0) * 1000.0).round() as u64;
    format!("{:02}:{:02}:{:02}{}{:03}", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, if dot { '.' } else { ',' }, ms % 1000)
}
fn chunk_text(chunk: &Chunk, format: &str, count: usize) -> String {
    if format == "txt" { return if chunk.text.trim().is_empty() { String::new() } else { format!("{}\n", chunk.text.trim()) }; }
    chunk.cues.iter().enumerate().map(|(i, cue)| format!("{}\n{} --> {}\n{}\n\n", count + i + 1, timestamp(cue.start, format == "vtt"), timestamp(cue.end, format == "vtt"), cue.text.trim())).collect()
}
fn output_path(job: &Job, format: &str) -> Result<PathBuf> {
    let original = Path::new(&job.source.name).file_stem().ok_or("无效音频文件名")?.to_string_lossy();
    let stem = job.output_stem.as_deref().unwrap_or(&original);
    Ok(Path::new(&job.folder).join(format!("{stem}.{format}")))
}
fn open_outputs(job: &Job, truncate: bool) -> Result<Vec<(String, File)>> {
    let mut files = job.options.formats.iter().map(|format| {
        let path = output_path(job, format)?;
        let file = OpenOptions::new().create(true).write(true).append(!truncate)
            .open(&path).map_err(|error| format!("{}：{error}", path.display()))?;
        Ok((format.clone(), file))
    }).collect::<Result<Vec<_>>>()?;
    // Check that every destination can be opened before replacing any existing export.
    if truncate {
        for (format, file) in &mut files {
            file.set_len(0).map_err(err)?;
            if format == "vtt" { file.write_all(b"WEBVTT\n\n").map_err(err)?; }
        }
    }
    Ok(files)
}
fn restore_outputs(job: &mut Job, require_audio_for_remaining: bool) -> Result<()> {
    // Validate the journal completely before truncating the user's exported files.
    let mut chunks = Vec::new();
    let (offset, cues) = visit_chunks(Path::new(&job.folder), true, |chunk| chunks.push(chunk))?;
    if require_audio_for_remaining && offset < job.source.duration - 0.01
        && modified(Path::new(&job.source.path))? != (job.source.size, job.source.modified) {
        return Err("原音频文件已更改，请创建新任务".into());
    }
    let mut files = open_outputs(job, true)?;
    let mut count = 0;
    for chunk in &chunks {
        for (format, file) in &mut files { file.write_all(chunk_text(chunk, format, count).as_bytes()).map_err(err)?; }
        count += chunk.cues.len();
    }
    for (_, file) in files { file.sync_data().map_err(err)?; }
    job.offset = offset;
    job.cue_count = cues;
    Ok(())
}

// Same-job operations serialize, while different files can flush their subtitles concurrently.
fn with_position<T>(folder: &Path, work: impl FnOnce(&mut Option<Position>) -> Result<T>) -> Result<T> {
    let slot = POSITIONS.lock().unwrap().entry(folder.to_owned()).or_default().clone();
    let mut position = slot.lock().unwrap();
    let result = work(&mut position);
    if position.is_none() {
        let mut positions = POSITIONS.lock().unwrap();
        // Keep the slot while a caller is already waiting on its lock.
        if Arc::strong_count(&slot) == 2 { positions.remove(folder); }
    }
    result
}

fn position_after(job: &Job) -> Option<Position> {
    (job.offset < job.source.duration - 0.01).then_some(Position::Ready(job.offset, job.cue_count))
}

fn rebuild(job: &mut Job, require_audio_for_remaining: bool) -> Result<()> {
    with_position(&PathBuf::from(&job.folder), |position| {
        *position = Some(Position::NeedsReplay);
        restore_outputs(job, require_audio_for_remaining)?;
        *position = position_after(job);
        Ok(())
    })
}
pub fn create_job(root: &Path, id: String, source: Source, options: Options, output_date: &str) -> Result<Job> {
    if id.len() > 64 || id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') { return Err("无效任务 ID".into()); }
    validate_options(&options, source.duration)?;
    if output_date.len() != 10 || !output_date.bytes().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == b'-' } else { c.is_ascii_digit() }) {
        return Err("无效输出日期".into());
    }
    if modified(Path::new(&source.path))? != (source.size, source.modified) { return Err("原音频文件已更改，请重新添加".into()); }
    fs::create_dir_all(root).map_err(err)?;
    let stem = Path::new(&source.name).file_stem().ok_or("无效音频文件名")?.to_string_lossy();
    let base = format!("{stem}_{output_date}");
    let mut index = 1;
    let (folder, output_stem) = loop {
        let name = if index == 1 { base.clone() } else { format!("{base}（{index}）") };
        let folder = root.join(&name);
        match fs::create_dir(&folder) {
            Ok(()) => break (folder, name),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => index += 1,
            Err(e) => return Err(err(e)),
        }
    };
    let mut pending = UnpublishedJob { folder: folder.clone(), published: false };
    let mut marker = File::create(folder.join(PENDING_MARKER)).map_err(err)?;
    marker.write_all(PENDING_SIGNATURE).map_err(err)?; marker.sync_data().map_err(err)?; drop(marker);
    let mut job = Job { id, folder: folder.to_string_lossy().into_owned(), source, options, offset: 0.0, cue_count: 0, elapsed_ms: 0, output_stem: Some(output_stem) };
    File::create(folder.join("progress.jsonl")).map_err(err)?.sync_data().map_err(err)?;
    rebuild(&mut job, false)?;
    // Publish the task only after its journal and output headers exist.
    write_job_json(&folder.join("job.json"), &serde_json::to_vec_pretty(&job).map_err(err)?)?;
    pending.published = true;
    if let Err(error) = fs::remove_file(folder.join(PENDING_MARKER)) { eprintln!("Speech pending marker cleanup failed: {error}"); }
    Ok(job)
}
pub fn commit(folder: &Path, chunk: Chunk, elapsed_ms: Option<u64>) -> Result<Job> {
    with_position(folder, |position| {
        let mut job = load_job(folder)?;
        let (offset, count) = match *position {
            Some(Position::Ready(offset, count)) => (offset, count),
            Some(Position::NeedsReplay) | None => {
                *position = Some(Position::NeedsReplay);
                restore_outputs(&mut job, false)?;
                *position = position_after(&job);
                (job.offset, job.cue_count)
            }
        };
        if (chunk.from - offset).abs() > 0.001 || !chunk.to.is_finite() || chunk.to <= offset || chunk.to > job.source.duration + 0.1 {
            return Err("保存位置与任务断点不一致".into());
        }
        if chunk.cues.iter().any(|cue| !cue.start.is_finite() || !cue.end.is_finite() || cue.start < chunk.from - 0.001 || cue.end > chunk.to + 0.001 || cue.end <= cue.start
            || job.options.ranges.as_ref().is_some_and(|ranges| !ranges.iter().any(|range| cue.start >= range.start - 0.001 && cue.end <= range.end + 0.001))) {
            return Err("字幕时间超出当前音频片段".into());
        }
        let mut record = serde_json::to_vec(&chunk).map_err(err)?; record.push(b'\n');
        let mut journal = OpenOptions::new().append(true).open(folder.join("progress.jsonl")).map_err(err)?;
        *position = Some(Position::NeedsReplay);
        journal.write_all(&record).map_err(err)?; journal.sync_data().map_err(err)?;
        // Journal is authoritative. Resume rebuilds outputs if power fails during writes.
        for (format, mut file) in open_outputs(&job, false)? {
            file.write_all(chunk_text(&chunk, &format, count).as_bytes()).map_err(err)?; file.sync_data().map_err(err)?;
        }
        if let Some(elapsed) = elapsed_ms { update_elapsed(folder, &mut job, elapsed)?; }
        job.offset = chunk.to; job.cue_count = count + chunk.cues.len();
        *position = position_after(&job);
        Ok(job)
    })
}
fn update_elapsed(folder: &Path, job: &mut Job, elapsed_ms: u64) -> Result<u64> {
    if elapsed_ms > job.elapsed_ms {
        job.elapsed_ms = elapsed_ms;
        write_job_json(&folder.join("job.json"), &serde_json::to_vec_pretty(job).map_err(err)?)?;
    }
    Ok(job.elapsed_ms)
}
pub fn save_elapsed(folder: &Path, elapsed_ms: u64) -> Result<u64> {
    with_position(folder, |_| update_elapsed(folder, &mut load_job(folder)?, elapsed_ms))
}
fn remove_file_if_present(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("{}：{error}", path.display())),
    }
}

pub fn cancel_job(folder: &Path) -> Result<()> {
    with_position(folder, |position| {
        let manifest = folder.join("job.json");
        let job = match fs::read(&manifest) {
            Ok(bytes) => Some(parse_job(folder, &bytes)?),
            Err(error) if error.kind() == ErrorKind::NotFound => None,
            Err(error) => return Err(err(error)),
        };
        if let Some(job) = &job {
            for format in &job.options.formats {
                remove_file_if_present(&output_path(job, format)?)?;
            }
            remove_file_if_present(&folder.join("progress.jsonl"))?;
            remove_file_if_present(&manifest)?;
        }
        *position = None;
        let mut index = PREVIEW_INDEX.lock().unwrap();
        if index.folder == folder { *index = PreviewIndex::default(); }
        if job.is_none() { return Ok(()); }
        // Do not recursively delete unexpected/user-added files.
        match fs::remove_dir(folder) {
            Ok(()) => Ok(()),
            Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::DirectoryNotEmpty) => Ok(()),
            Err(error) => Err(err(error)),
        }
    })
}
pub fn resume_job(folder: &Path) -> Result<Job> {
    let mut job = load_job(folder)?;
    rebuild(&mut job, true)?;
    Ok(job)
}

fn decode_duration(job: &Job, offset: f64) -> Result<f64> {
    if !offset.is_finite() || offset < 0.0 || offset >= job.source.duration { return Err("无效解码位置".into()); }
    let end = if let Some(ranges) = &job.options.ranges {
        ranges.iter().find(|range| offset >= range.start && offset < range.end).ok_or("解码位置不在所选音频片段内")?.end
    } else { job.source.duration };
    Ok((end - offset).min(30.0))
}
pub fn decode_chunk(dir: &Path, folder: &Path, offset: f64) -> Result<Vec<u8>> {
    let job = load_job(folder)?;
    let duration = decode_duration(&job, offset)?;
    let output = ManagedProcess::output(Command::new(dir.join("ffmpeg.exe"))
        .args(["-nostdin", "-v", "error", "-ss", &format!("{offset:.6}"), "-i"]).arg(&job.source.path)
        .args(["-t", &format!("{duration:.6}"), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-threads", "1", "-f", "f32le", "pipe:1"])
    )?;
    if !output.status.success() { return Err(format!("音频解码失败：{}", String::from_utf8_lossy(&output.stderr))); }
    if output.stdout.is_empty() { return Err("当前断点没有可解码的音频".into()); }
    Ok(output.stdout)
}

fn inspect_job(folder: &Path, position: &mut Option<Position>) -> Result<Option<ListedJob>> {
    let broken = |load_error: String, can_clean| ListedJob::Broken {
        folder: folder.to_string_lossy().into_owned(),
        name: folder.file_name().unwrap_or(folder.as_os_str()).to_string_lossy().into_owned(),
        load_error,
        can_clean,
    };
    let bytes = match fs::read(folder.join("job.json")) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Ok(Some(broken(format!("无法读取任务文件：{error}"), false))),
    };
    let mut job = match parse_job(folder, &bytes) {
        Ok(job) => job,
        Err(error) => return Ok(Some(broken(format!("任务文件无效：{error}"), false))),
    };

    let mut lengths: Vec<u64> = job.options.formats.iter()
        .map(|format| if format == "vtt" { b"WEBVTT\n\n".len() as u64 } else { 0 })
        .collect();
    let mut count = 0;
    (job.offset, job.cue_count) = match visit_chunks(folder, false, |chunk| {
        for (format, length) in job.options.formats.iter().zip(&mut lengths) {
            *length += chunk_text(&chunk, format, count).len() as u64;
        }
        count += chunk.cues.len();
    }) {
        Ok(progress) => progress,
        Err(error) => return Ok(Some(broken(format!("无法恢复任务进度：{error}"), true))),
    };

    let recovery_error = if job.offset >= job.source.duration - 0.01
        && job.options.formats.iter().zip(lengths).any(|(format, length)| {
            !output_path(&job, format).and_then(|path| fs::metadata(path).map_err(err))
                .is_ok_and(|metadata| metadata.is_file() && metadata.len() == length)
        }) {
        // A committed final chunk is complete only once all configured exports are on disk.
        *position = Some(Position::NeedsReplay);
        match restore_outputs(&mut job, false) {
            Ok(()) => { *position = position_after(&job); None }
            Err(error) => Some(format!("字幕输出修复失败：{error}")),
        }
    } else {
        None
    };
    Ok(Some(ListedJob::Ready { job, recovery_error }))
}

pub fn list_jobs(root: &Path) -> Result<Vec<ListedJob>> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(err(error)),
    };
    let mut jobs = Vec::new();
    for entry in entries {
        let folder = entry.map_err(err)?.path();
        if !folder.is_dir() { continue; }
        if let Some(job) = with_position(&folder, |position| inspect_job(&folder, position))? {
            jobs.push(job);
        }
    }
    Ok(jobs)
}
pub fn read_preview(folder: &Path, page: usize, query: &str) -> Result<Preview> {
    read_indexed_preview(&mut PREVIEW_INDEX.lock().unwrap(), folder, page, query)
}

fn read_indexed_preview(index: &mut PreviewIndex, folder: &Path, page: usize, query: &str) -> Result<Preview> {
    load_job(folder)?;
    let needle = query.trim().to_lowercase();
    let file = File::open(folder.join("progress.jsonl")).map_err(err)?;
    let metadata = file.metadata().map_err(err)?;
    // The journal is append-only; truncation/replacement or a new search rebuilds positions.
    if index.folder != folder || index.query != needle || metadata.len() < index.length
        || (metadata.len() == index.length && metadata.modified().ok() != index.modified) {
        *index = PreviewIndex { folder: folder.to_owned(), query: needle, ..PreviewIndex::default() };
    }
    let mut reader = BufReader::new(file);
    reader.seek(SeekFrom::Start(index.committed)).map_err(err)?;
    let mut line = Vec::new();
    while let Some(chunk) = next_chunk(&mut reader, &mut line, index.end)? {
        for (cue_index, cue) in chunk.cues.iter().enumerate() {
            if index.query.is_empty() || cue.text.to_lowercase().contains(&index.query) {
                index.matches.push((index.committed, cue_index));
            }
        }
        index.end = chunk.to;
        index.committed += line.len() as u64;
    }
    index.length = metadata.len();
    index.modified = metadata.modified().ok();
    let start = page.saturating_mul(100);
    let total = index.matches.len();
    let mut cues = Vec::new();
    let mut current_offset = None;
    let mut chunk: Option<Chunk> = None;
    for &(offset, cue_index) in index.matches.iter().skip(start).take(100) {
        if current_offset != Some(offset) {
            reader.seek(SeekFrom::Start(offset)).map_err(err)?;
            line.clear();
            reader.read_until(b'\n', &mut line).map_err(err)?;
            chunk = Some(serde_json::from_slice(&line).map_err(err)?);
            current_offset = Some(offset);
        }
        cues.push(chunk.as_ref().unwrap().cues[cue_index].clone());
    }
    Ok(Preview { cues, total })
}
