use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    fs, io,
    net::SocketAddr,
    path::PathBuf,
    sync::{atomic::{AtomicU16, Ordering}, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

static LLAMA_PORT: AtomicU16 = AtomicU16::new(0);

pub(crate) fn watches_llama(port: u16) -> bool {
    port != 0 && LLAMA_PORT.load(Ordering::Acquire) == port
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
struct Settings {
    llama: Option<LlamaPolicy>,
    ollama: BTreeMap<SocketAddr, u32>,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
struct LlamaPolicy { port: u16, seconds: u32 }

pub(crate) struct IdleSettings {
    path: PathBuf,
    values: Mutex<Settings>,
}

impl IdleSettings {
    fn update(&self, edit: impl FnOnce(&mut Settings)) -> Result<(), String> {
        let mut current = self.values.lock().map_err(|e| e.to_string())?;
        let mut next = current.clone();
        edit(&mut next);
        let pending = self.path.with_extension("tmp");
        let bytes = serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?;
        fs::write(&pending, bytes).and_then(|_| fs::rename(&pending, &self.path))
            .map_err(|e| format!("无法保存模型退出设置：{e}"))?;
        LLAMA_PORT.store(next.llama.map_or(0, |policy| policy.port), Ordering::Release);
        *current = next;
        Ok(())
    }

    pub(crate) fn llama_seconds(&self, port: u16) -> u32 {
        self.values.lock().unwrap().llama.filter(|policy| policy.port == port).map_or(0, |policy| policy.seconds)
    }

    pub(crate) fn set_llama(&self, port: u16, seconds: u32) -> Result<(), String> {
        validate_seconds(seconds)?;
        self.update(|settings| settings.llama = (seconds > 0).then_some(LlamaPolicy { port, seconds }))
    }

    pub(crate) fn ollama_seconds(&self, address: SocketAddr) -> Option<u32> {
        self.values.lock().unwrap().ollama.get(&address).copied()
    }

    pub(crate) fn set_ollama(&self, address: SocketAddr, seconds: u32) -> Result<(), String> {
        validate_seconds(seconds)?;
        self.update(|settings| { settings.ollama.insert(address, seconds); })
    }
}

pub(crate) fn validate_seconds(seconds: u32) -> Result<(), String> {
    if seconds > 86_400 { return Err("等待时间应为 0–86400 秒".into()); }
    Ok(())
}

pub(crate) fn install(app: &AppHandle, path: PathBuf) -> io::Result<()> {
    let values = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| {
            let _ = crate::runtime_log("local-model-idle", &format!("无法读取模型退出设置：{error}"));
            error
        }).unwrap_or_default(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Settings::default(),
        Err(error) => {
            let _ = crate::runtime_log("local-model-idle", &format!("无法打开模型退出设置：{error}"));
            Settings::default()
        }
    };
    LLAMA_PORT.store(values.llama.map_or(0, |policy| policy.port), Ordering::Release);
    app.manage(IdleSettings { path, values: Mutex::new(values) });
    let app = app.clone();
    std::thread::Builder::new().name("llama-idle-exit".into()).spawn(move || watch_llama(app))?;
    Ok(())
}

type SleepingModel = (String, u16);

#[derive(Default)]
struct SleepTimer(HashMap<SleepingModel, Instant>);

impl SleepTimer {
    fn observe(&mut self, sleeping: &[SleepingModel], now: Instant, delay: Duration) -> Vec<SleepingModel> {
        self.0.retain(|model, _| sleeping.contains(model));
        sleeping.iter().filter_map(|model| {
            let since = self.0.entry(model.clone()).or_insert(now);
            (now.duration_since(*since) >= delay).then(|| model.clone())
        }).collect()
    }
}

fn watch_llama(app: AppHandle) {
    let settings = app.state::<IdleSettings>();
    let mut timer = SleepTimer::default();
    let mut previous = None;
    let mut last_error = None;
    while crate::managed_process::check_start_allowed().is_ok() {
        let policy = settings.values.lock().unwrap().llama;
        if policy != previous {
            timer = SleepTimer::default();
            last_error = None;
            previous = policy;
        }
        if let Some(policy) = policy {
            let result = (|| -> Result<(), String> {
                let sleeping = crate::llama_cpp::sleeping_workers(policy.port).inspect_err(|_| timer.0.clear())?;
                let due = timer.observe(&sleeping, Instant::now(), Duration::from_secs(u64::from(policy.seconds)));
                for (model, worker_port) in due {
                    if settings.values.lock().unwrap().llama != Some(policy) { return Ok(()); }
                    if crate::llama_cpp::unload_sleeping_worker(policy.port, &model, worker_port)? {
                        timer.0.remove(&(model.clone(), worker_port));
                        let _ = crate::runtime_log("local-model-idle", &format!("已退出休眠的 llama.cpp 模型 {model}"));
                    }
                }
                Ok(())
            })();
            if let Err(ref error) = result {
                if last_error.as_ref() != Some(error) { let _ = crate::runtime_log("local-model-idle", error); }
            }
            last_error = result.err();
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waking_or_replacing_a_worker_resets_the_sleep_timer() {
        let mut timer = SleepTimer::default();
        let now = Instant::now();
        let delay = Duration::from_secs(30);
        let model = ("vision".to_owned(), 19001);
        let old = [model.clone()];
        let new = [("vision".to_owned(), 19002)];
        assert!(timer.observe(&old, now, delay).is_empty());
        assert!(timer.observe(&old, now + Duration::from_secs(29), delay).is_empty());
        assert!(timer.observe(&[], now + delay, delay).is_empty());
        assert!(timer.observe(&old, now + delay * 2, delay).is_empty());
        assert!(timer.observe(&new, now + delay * 3, delay).is_empty());
        assert_eq!(timer.observe(&new, now + delay * 4, delay), new);
    }

    #[test]
    fn idle_settings_serialize_endpoint_and_immediate_ollama_exit() {
        let mut values = Settings { llama: Some(LlamaPolicy { port: 17814, seconds: 60 }), ..Default::default() };
        let address: SocketAddr = "127.0.0.1:11434".parse().unwrap();
        values.ollama.insert(address, 0);
        let saved: Settings = serde_json::from_slice(&serde_json::to_vec(&values).unwrap()).unwrap();
        assert!(saved.llama == values.llama);
        assert_eq!(saved.ollama.get(&address), Some(&0));
        assert!(validate_seconds(86_401).is_err());
    }
}
