use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, sync::OnceLock};

#[derive(Deserialize)]
struct Source {
    sha256: String,
    source: String,
}

#[derive(Deserialize)]
pub(crate) struct WorkerBundle {
    version: u32,
    files: HashMap<String, Source>,
}

impl WorkerBundle {
    fn parse(bytes: &[u8]) -> Result<Self, String> {
        let bundle: Self = serde_json::from_slice(bytes).map_err(|e| format!("任务资源格式错误：{e}"))?;
        if bundle.version != 1 {
            return Err(format!("不支持的任务资源版本：{}", bundle.version));
        }
        // Detect incomplete or corrupt local releases. This is not a signature.
        for (name, file) in &bundle.files {
            if file.source.is_empty() || format!("{:x}", Sha256::digest(file.source.as_bytes())) != file.sha256 {
                return Err(format!("任务资源校验失败：{name}"));
            }
        }
        Ok(bundle)
    }

    pub(crate) fn load() -> Result<&'static Self, String> {
        static BUNDLE: OnceLock<WorkerBundle> = OnceLock::new();
        if let Some(bundle) = BUNDLE.get() {
            return Ok(bundle);
        }
        let path = std::env::current_exe().map_err(|e| e.to_string())?
            .with_file_name("resources").join("worker-bundle.json");
        let bytes = fs::read(&path).map_err(|e| format!("无法读取任务资源 {}：{e}", path.display()))?;
        let bundle = Self::parse(&bytes)?;
        Ok(BUNDLE.get_or_init(|| bundle))
    }

    fn source(&self, name: &str) -> Result<&str, String> {
        self.files.get(name).map(|file| file.source.as_str())
            .ok_or_else(|| format!("缺少任务资源：{name}"))
    }

    pub(crate) fn prepare(&self, experiment: bool, payload: &mut Value) -> Result<&str, String> {
        const SCHEME: &str = "frontend/src-tauri/src/scheme_test.py";
        if payload["profile"]["engine"] == "jasna" {
            payload["resourceMonitorSource"] = json!(self.source("frontend/src-tauri/src/jasna_resources.py")?);
            payload["jasnaSchema"] = json!(self.source("frontend/src/jasnaCliOptions.json")?);
            if matches!(payload["profile"]["detectionMode"].as_str(), Some("detect" | "repair" | "mask-detect" | "mask-repair")) {
                let mut sources = serde_json::Map::new();
                for name in ["scripts/jasna-auto-detect.py", "scripts/jasna-detect-eval.py",
                    "scripts/jasna-query-refine.py", "scripts/jasna-trt-parity.py", SCHEME] {
                    sources.insert(name.into(), json!(self.source(name)?));
                }
                payload["jasnaDetectionSources"] = Value::Object(sources);
            }
        }
        if payload["mode"] == "mosaic-target-predict" {
            payload["regionClassifier"] = json!(self.source("scripts/region_classifier.py")?);
        }
        self.source(if experiment { SCHEME } else { "frontend/src-tauri/src/style_redraw.py" })
    }

    pub(crate) fn geometry(&self) -> Result<&str, String> {
        self.source("frontend/src-tauri/src/redraw_geometry.py")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_wrong_version_missing_scripts_and_corruption() {
        let mut data = json!({"version": 2, "files": {}});
        let parse = |data: &Value| WorkerBundle::parse(data.to_string().as_bytes());
        assert!(parse(&data).is_err());
        data["version"] = json!(1);
        let bundle = parse(&data).unwrap();
        assert!(bundle.prepare(true, &mut json!({})).is_err());
        data["files"]["abc"] = json!({"source":"abc", "sha256":format!("{:x}", Sha256::digest(b"abc"))});
        assert_eq!(parse(&data).unwrap().source("abc").unwrap(), "abc");
        data["files"]["abc"]["source"] = json!("bad");
        assert!(parse(&data).is_err());
    }
}
