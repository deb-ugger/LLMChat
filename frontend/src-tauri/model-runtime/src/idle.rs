use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    fs, io,
    net::SocketAddr,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
struct Settings {
    llama: Option<LlamaPolicy>,
    ollama: BTreeMap<SocketAddr, u32>,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
pub struct LlamaPolicy { pub port: u16, pub seconds: u32 }

pub struct IdleSettings {
    path: PathBuf,
    values: Mutex<Settings>,
    watch_port: fn(u16),
}

impl IdleSettings {
    pub fn load(path: PathBuf, watch_port: fn(u16), log: impl Fn(&str)) -> Self {
        let values = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| {
                log(&format!("无法读取模型退出设置：{error}"));
                error
            }).unwrap_or_default(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Settings::default(),
            Err(error) => {
                log(&format!("无法打开模型退出设置：{error}"));
                Settings::default()
            }
        };
        watch_port(values.llama.map_or(0, |policy| policy.port));
        Self { path, values: Mutex::new(values), watch_port }
    }

    pub fn llama_policy(&self) -> Option<LlamaPolicy> {
        self.values.lock().unwrap().llama
    }

    fn update(&self, edit: impl FnOnce(&mut Settings)) -> Result<(), String> {
        let mut current = self.values.lock().map_err(|e| e.to_string())?;
        let mut next = current.clone();
        edit(&mut next);
        let pending = self.path.with_extension("tmp");
        let bytes = serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?;
        fs::write(&pending, bytes).and_then(|_| fs::rename(&pending, &self.path))
            .map_err(|e| format!("无法保存模型退出设置：{e}"))?;
        (self.watch_port)(next.llama.map_or(0, |policy| policy.port));
        *current = next;
        Ok(())
    }

    pub fn llama_seconds(&self, port: u16) -> u32 {
        self.values.lock().unwrap().llama.filter(|policy| policy.port == port).map_or(0, |policy| policy.seconds)
    }

    pub fn set_llama(&self, port: u16, seconds: u32) -> Result<(), String> {
        validate_seconds(seconds)?;
        self.update(|settings| settings.llama = (seconds > 0).then_some(LlamaPolicy { port, seconds }))
    }

    pub fn ollama_seconds(&self, address: SocketAddr) -> Option<u32> {
        self.values.lock().unwrap().ollama.get(&address).copied()
    }

    pub fn set_ollama(&self, address: SocketAddr, seconds: u32) -> Result<(), String> {
        validate_seconds(seconds)?;
        self.update(|settings| { settings.ollama.insert(address, seconds); })
    }
}

pub fn validate_seconds(seconds: u32) -> Result<(), String> {
    if seconds > 86_400 { return Err("等待时间应为 0–86400 秒".into()); }
    Ok(())
}

type SleepingModel = (String, u16);

#[derive(Default)]
pub struct SleepTimer(HashMap<SleepingModel, Instant>);

impl SleepTimer {
    pub fn reset(&mut self) { self.0.clear(); }
    pub fn forget(&mut self, model: &SleepingModel) { self.0.remove(model); }
    pub fn observe(&mut self, sleeping: &[SleepingModel], now: Instant, delay: Duration) -> Vec<SleepingModel> {
        self.0.retain(|model, _| sleeping.contains(model));
        sleeping.iter().filter_map(|model| {
            let since = self.0.entry(model.clone()).or_insert(now);
            (now.duration_since(*since) >= delay).then(|| model.clone())
        }).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watched_port_changes_only_after_settings_are_persisted() {
        use std::sync::atomic::{AtomicU16, Ordering};
        static PORT: AtomicU16 = AtomicU16::new(0);
        fn track(port: u16) { PORT.store(port, Ordering::Relaxed); }
        let path = std::env::temp_dir().join(format!("llmchat-idle-{}.json", std::process::id()));
        let settings = IdleSettings::load(path.clone(), track, |error| panic!("{error}"));
        settings.set_llama(19011, 30).unwrap();
        assert_eq!(PORT.load(Ordering::Relaxed), 19011);
        assert!(settings.set_llama(19012, 86_401).is_err());
        assert_eq!(PORT.load(Ordering::Relaxed), 19011);
        let restored = IdleSettings::load(path.clone(), track, |error| panic!("{error}"));
        assert_eq!(restored.llama_seconds(19011), 30);
        restored.set_llama(19011, 0).unwrap();
        assert_eq!(PORT.load(Ordering::Relaxed), 0);
        fs::remove_file(path).unwrap();
    }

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
