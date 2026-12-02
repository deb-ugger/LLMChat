use serde::Serialize;
use serde_json::Value;
use std::{fs, io::Read, path::{Path, PathBuf}};

#[derive(Debug, Serialize)]
pub struct LlamaModel {
    pub id: String,
    pub source: String,
    pub vision: bool,
    #[serde(skip)]
    model: PathBuf,
    #[serde(skip)]
    projector: Option<PathBuf>,
}

#[derive(Serialize)]
pub struct LlamaCatalog {
    pub models: Vec<LlamaModel>,
    pub skipped: Vec<String>,
}

fn model_blob(root: &Path, layer: &Value) -> Result<PathBuf, String> {
    let digest = layer["digest"].as_str().and_then(|d| d.strip_prefix("sha256:"))
        .filter(|d| d.len() == 64 && d.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("模型层的摘要无效")?;
    let path = root.join("blobs").join(format!("sha256-{digest}"));
    let mut file = fs::File::open(&path).map_err(|_| "找不到模型权重")?;
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic).map_err(|_| "无法读取模型权重")?;
    if &magic != b"GGUF" { return Err("不是 GGUF 权重".into()); }
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if layer["size"].as_u64().is_some_and(|expected| size != expected) {
        return Err("GGUF 文件不完整".into());
    }
    Ok(path)
}

fn router_id(source: &str) -> String {
    // Router presets interpret colons and slashes as registry/tag syntax. Encode separators
    // so qwen3-vl:2b-instruct, :4b-instruct, and :8b-instruct stay distinct.
    if source == "qwen3.5:latest" {
        "qwen3.5-llama-review".into()
    } else {
        let mut name = String::from("llama-local-");
        for byte in source.bytes() {
            if byte.is_ascii_alphanumeric() || b".-".contains(&byte) { name.push(byte as char); }
            else { name.push_str(&format!("_{byte:02x}")); }
        }
        name
    }
}

fn read_manifest(root: &Path, manifest: &Path, source: &str) -> Result<LlamaModel, String> {
    let raw = fs::read(manifest).map_err(|e| e.to_string())?;
    let manifest: Value = serde_json::from_slice(&raw).map_err(|_| "模型清单格式无效")?;
    let layers = manifest["layers"].as_array().ok_or("模型清单缺少权重层")?;
    if layers.iter().any(|layer| layer["mediaType"] == "application/vnd.ollama.image.adapter") {
        return Err("含未合并的适配器".into());
    }
    let model: Vec<_> = layers.iter().filter(|r| r["mediaType"] == "application/vnd.ollama.image.model").collect();
    let projector: Vec<_> = layers.iter().filter(|r| r["mediaType"] == "application/vnd.ollama.image.projector").collect();
    if model.len() != 1 || projector.len() > 1 { return Err("需要单个模型权重及至多一个视觉投影文件".into()); }
    Ok(LlamaModel {
        id: router_id(source), source: source.into(), vision: !projector.is_empty(),
        model: model_blob(root, model[0])?,
        projector: projector.first().map(|layer| model_blob(root, layer)).transpose()?,
    })
}

pub fn scan(directory: &Path) -> Result<LlamaCatalog, String> {
    let root = fs::canonicalize(directory).map_err(|_| "模型目录不存在或不可访问")?;
    let manifests = root.join("manifests");
    if !manifests.is_dir() || !root.join("blobs").is_dir() { return Err("请选择包含 manifests 和 blobs 的 Ollama 模型目录".into()); }
    let mut result = LlamaCatalog { models: Vec::new(), skipped: Vec::new() };
    let mut folders = vec![manifests.clone()];
    while let Some(folder) = folders.pop() {
        for row in fs::read_dir(folder).map_err(|e| e.to_string())? {
            let row = row.map_err(|e| e.to_string())?;
            let kind = row.file_type().map_err(|e| e.to_string())?;
            let path = row.path();
            if kind.is_dir() { folders.push(path); continue; }
            if !kind.is_file() { continue; }
            let relative = path.strip_prefix(&manifests).map_err(|e| e.to_string())?;
            let parts: Vec<_> = relative.iter().filter_map(|part| part.to_str()).collect();
            if parts.len() < 4 || parts.len() != relative.iter().count() { continue; }
            let start = if parts[0] != "registry.ollama.ai" { 0 } else if parts[1] == "library" { 2 } else { 1 };
            let tag = parts[parts.len() - 1];
            let source = format!("{}:{tag}", parts[start..parts.len() - 1].join("/"));
            if tag.ends_with("cloud") { continue; }
            if !source.bytes().all(|c| c.is_ascii_alphanumeric() || b"./_:-+".contains(&c)) {
                result.skipped.push(format!("{source}：模型别名包含不支持的符号"));
                continue;
            }
            match read_manifest(&root, &path, &source) {
                Ok(model) => result.models.push(model),
                Err(reason) => result.skipped.push(format!("{source}：{reason}")),
            }
        }
    }
    result.models.sort_by(|a,b| a.id.cmp(&b.id));
    result.models.dedup_by(|a, b| a.id == b.id);
    result.skipped.sort();
    Ok(result)
}

pub fn router_preset(catalog: &LlamaCatalog) -> Result<String, String> {
    if catalog.models.is_empty() { return Err("模型目录没有可复用的 GGUF".into()); }
    let mut preset = String::from("version = 1\n");
    for model in &catalog.models {
        let input = model.model.to_str().filter(|s| !s.contains(['\r','\n'])).ok_or("模型路径无效")?;
        preset.push_str(&format!("\n[{}]\nmodel = {input}\n", model.id));
        if let Some(projector) = &model.projector {
            let path = projector.to_str().filter(|s| !s.contains(['\r','\n'])).ok_or("视觉投影路径无效")?;
            preset.push_str(&format!("mmproj = {path}\n"));
        }
        if model.id == "qwen3.5-llama-review" { preset.push_str("reasoning = on\nreasoning-budget = 256\n"); }
    }
    Ok(preset)
}

#[cfg(test)]
mod tests {
    #[test]
    fn router_ids_keep_variants_and_later_additions_distinct() {
        let known = ["qwen3.5:latest", "qwen3-vl:2b-instruct", "qwen3-vl:4b-instruct", "qwen3-vl:8b-instruct"];
        let first: Vec<_> = known.iter().map(|model| super::router_id(model)).collect();
        assert_eq!(first[0], "qwen3.5-llama-review");
        let extra = ["future/team-model:8b-instruct", "future_2fteam-model:8b-instruct", "future/team-model:8b-q5"];
        let ids: std::collections::HashSet<_> = known.into_iter().chain(extra).map(super::router_id).collect();
        assert_eq!(ids.len(), known.len() + extra.len());
        assert!(ids.iter().all(|id| !id.contains(['/', ':'])));
        assert!(first.iter().all(|id| ids.contains(id)));
    }
}
