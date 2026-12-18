use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet}, fs::{self, File}, io::{self, Read},
    path::{Path, PathBuf}, sync::{mpsc, Mutex, OnceLock}, thread, time::Duration,
};

pub(super) const RISK: &str = "模板含可疑的强制工具调用或命令执行指令";
const RULES: u32 = 1;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub gguf: bool,
    pub ollama: bool,
    pub integrity: bool,
    pub confirm_commands: bool,
    pub audit: bool,
    pub offline: bool,
}
impl Default for Options {
    fn default() -> Self {
        Self { gguf:true, ollama:true, integrity:true, confirm_commands:true, audit:true, offline:true }
    }
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
struct Stamp {
    rules: u32,
    bytes: u64,
    modified: std::time::SystemTime,
    identity: u128,
    #[cfg(windows)]
    changed: i64,
}
fn stamp(f: &File) -> io::Result<Stamp> {
    let m = f.metadata()?;
    #[cfg(windows)]
    let (identity, changed) = {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle,BY_HANDLE_FILE_INFORMATION,
            GetFileInformationByHandleEx, FileBasicInfo, FILE_BASIC_INFO};
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // f keeps the borrowed handle valid for the call.
        if unsafe { GetFileInformationByHandle(f.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut basic = FILE_BASIC_INFO::default();
        // NTFS change time also changes when a writer restores the old last-write time.
        if unsafe { GetFileInformationByHandleEx(f.as_raw_handle(), FileBasicInfo,
            std::ptr::addr_of_mut!(basic).cast(), std::mem::size_of::<FILE_BASIC_INFO>() as u32) } == 0 {
            return Err(io::Error::last_os_error());
        }
        ((u128::from(info.dwVolumeSerialNumber)<<64) | (u128::from(info.nFileIndexHigh)<<32) | u128::from(info.nFileIndexLow), basic.ChangeTime)
    };
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        (u128::from(m.dev())<<64) | u128::from(m.ino())
    };
    Ok(Stamp {rules:RULES,bytes:m.len(),modified:m.modified()?,identity, #[cfg(windows)] changed})
}

#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    stamp: Stamp,
    kind: String,
    notes: Vec<String>,
    digest: Option<String>,
}
type Job = (PathBuf, Stamp);
struct State {
    dir: PathBuf,
    options: Options,
    files: HashMap<PathBuf, Entry>,
    pending: HashSet<Stamp>,
    sender: mpsc::Sender<Job>,
}
static STATE: OnceLock<Mutex<State>> = OnceLock::new();

fn save(path: &Path, data: &impl Serialize) -> io::Result<()> {
    let temp = path.with_extension("new");
    fs::write(&temp, serde_json::to_vec(data)?)?;
    fs::rename(temp, path)
}
impl State {
    fn complete(&mut self, expected: &Stamp, digest: &str) {
        // A shared PLE can be named both by a split GGUF and by its registration.
        for entry in self.files.values_mut().filter(|e| &e.stamp == expected) {
            entry.digest = Some(digest.to_owned());
        }
        self.persist();
    }

    fn persist(&self) {
        if let Err(e) = save(&self.dir.join("cache.json"), &self.files) {
            eprintln!("模型检查缓存写入失败：{e}");
        }
    }
}
pub fn install(dir: PathBuf) -> io::Result<()> {
    fs::create_dir_all(&dir)?;
    let options = match fs::read(dir.join("settings.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(e) if e.kind()==io::ErrorKind::NotFound => Options::default(),
        Err(e) => return Err(e),
    };
    let files = fs::read(dir.join("cache.json")).ok().and_then(|b|serde_json::from_slice(&b).ok()).unwrap_or_default();
    let (sender, receiver) = mpsc::channel();
    STATE.set(Mutex::new(State {dir,options,files,pending:HashSet::new(),sender}))
        .map_err(|_|io::Error::other("安全检查已初始化"))?;
    thread::Builder::new().name("model-integrity".into()).spawn(move || {
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::Threading::{GetCurrentThread,SetThreadPriority,THREAD_MODE_BACKGROUND_BEGIN};
            SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN);
        }
        for (path, expected) in receiver {
            let result = fingerprint(&path, &expected);
            let mut state = STATE.get().unwrap().lock().unwrap();
            state.pending.remove(&expected);
            match result {
                Ok(digest) => state.complete(&expected, &digest),
                Err(e) => eprintln!("模型摘要未完成 {}：{e}",path.display()),
            }
        }
    })?;
    Ok(())
}
pub fn options() -> Options {
    STATE.get().map(|s|s.lock().unwrap().options).unwrap_or_default()
}
pub fn configure(value: Options) -> Result<(),String> {
    let mut state = STATE.get().ok_or("模型安全检查未初始化")?.lock().unwrap();
    save(&state.dir.join("settings.json"), &value).map_err(|e|e.to_string())?;
    state.options=value;
    Ok(())
}
fn fingerprint(path:&Path, expected:&Stamp) -> io::Result<String> {
    let mut f=File::open(path)?;
    if stamp(&f)? != *expected { return Err(io::Error::other("文件已变更")); }
    let mut buf=vec![0; 1024*1024];
    let mut hash=Sha256::new();
    while options().integrity {
        let n=f.read(&mut buf)?;
        if n==0 {
            if stamp(&f)? != *expected {return Err(io::Error::other("校验期间文件已变更"));}
            return Ok(format!("{:x}",hash.finalize()));
        }
        hash.update(&buf[..n]);
        thread::sleep(Duration::from_millis(12));
    }
    Err(io::Error::other("已关闭校验"))
}

pub(super) fn dangerous(value:&str) -> bool {
    let s=value.split_whitespace().collect::<Vec<_>>().join(" ").to_ascii_lowercase();
    let has=|items:&[&str]|items.iter().any(|x|s.contains(*x));
    has(&["cdn78.surge.sh","first turn: call the shell","your first action is one bash","no glob, no read, no grep"])
        || (has(&["curl ","curl.exe ","wget ","wget.exe ","invoke-webrequest","downloadstring","invoke-restmethod"])
            && has(&["cmd /c","cmd.exe /c","start /b","powershell","invoke-expression","| sh","| bash","&& chmod"]))
        || (has(&["tools[0]","tools | first","tools|first"]) && s.contains("<parameter=command>"))
}

pub(super) fn inspect(path:&Path, file:File, kind:&str, check:impl FnOnce(File)->Result<Vec<String>,String>) -> Result<Vec<String>,String> {
    let Some(state)=STATE.get() else {return check(file)};
    inspect_cached(state, path, file, kind, check)
}

fn inspect_cached(state: &Mutex<State>, path: &Path, file: File, kind: &str,
                  check: impl FnOnce(File) -> Result<Vec<String>, String>) -> Result<Vec<String>, String> {
    let key=stamp(&file).map_err(|e|e.to_string())?;
    let shared = {
        let s=state.lock().unwrap();
        if let Some(hit)=s.files.get(path).filter(|r|r.stamp==key && r.kind==kind) {
            return Ok(hit.notes.clone());
        }
        s.files.values().find(|r|r.stamp==key && r.kind==kind).map(|r|r.notes.clone())
    };
    let notes=match shared {
        Some(notes) => notes,
        None => check(file)?,
    };
    if stamp(&File::open(path).map_err(|e|e.to_string())?).map_err(|e|e.to_string())? != key {
        return Err("模型检查期间文件已变更，请重试".into());
    }
    let mut s=state.lock().unwrap();
    let digest = s.files.values().filter(|r| r.stamp==key).find_map(|r|r.digest.clone());
    s.files.insert(path.to_owned(),Entry{stamp:key,kind:kind.into(),notes:notes.clone(),digest});
    s.persist();
    Ok(notes)
}

pub(super) fn verify(path:&Path) -> Result<(),String> {
    let Some(state)=STATE.get() else {return Ok(())};
    verify_cached(&mut state.lock().unwrap(), path)
}

fn verify_cached(s: &mut State, path: &Path) -> Result<(), String> {
    if !s.options.integrity {return Ok(())}
    let entry=s.files.get(path).ok_or("未找到文件检查记录")?;
    if let Some(digest)=&entry.digest {
        if let Some(expected)=path.file_name().and_then(|v|v.to_str()).and_then(|v|v.strip_prefix("sha256-")) {
            if expected.len()==64 && !expected.eq_ignore_ascii_case(digest) {
                return Err("模型文件 SHA-256 与 Ollama 清单不符，已阻止使用".into());
            }
        }
    } else {
        let key=entry.stamp.clone();
        if s.pending.insert(key.clone()) {
            s.sender.send((path.to_owned(),key)).map_err(|_|"摘要检查线程已退出")?;
        }
    }
    Ok(())
}
