mod gguf;
pub mod security;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, fs, num::NonZeroU32, path::{Path, PathBuf}};

const GAME_REVIEW_MODEL: &str = "qwen3.5-llama-review";
const GAME_REVIEW_BUDGET: u32 = 128;
const GAME_LAYOUT_MODEL: &str = "llama-local-qwen3.5_3a4b";
const LOCAL_REGISTRATION_SUFFIX: &str = ".llama-model.json";

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LocalLaunchOptions {
    ple: Option<PathBuf>,
    mtp_draft_tokens: Option<NonZeroU32>,
    reasoning_budget: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LocalRegistration {
    model: PathBuf,
    projector: Option<PathBuf>,
    #[serde(default)]
    launch: LocalLaunchOptions,
}

#[derive(Debug, Serialize)]
pub struct LlamaModel {
    pub id: String,
    pub source: String,
    pub vision: bool,
    pub registered: bool,
    pub warnings: Vec<String>,
    #[serde(skip)]
    model: PathBuf,
    #[serde(skip)]
    projector: Option<PathBuf>,
    #[serde(skip)]
    launch: LocalLaunchOptions,
}

#[derive(Serialize)]
pub struct LlamaCatalog {
    pub models: Vec<LlamaModel>,
    pub skipped: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceConfig { slots: u8, context_per_slot: u32 }

impl ServiceConfig {
    pub fn new(slots: Option<u8>, context_per_slot: u32) -> Result<Self, String> {
        let slots = slots.unwrap_or(1);
        if !matches!(slots, 1 | 2) { return Err("服务槽数只能为 1 或 2".into()); }
        if context_per_slot != 0 && !(1024..=131072).contains(&context_per_slot) {
            return Err("每槽上下文长度应为 0 或 1024–131072".into());
        }
        Ok(Self { slots, context_per_slot })
    }
}

#[derive(Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlamaModelOverride { slots: Option<u8>, context_per_slot: Option<u32>, image_min_tokens: Option<u16> }

fn blob_path(root: &Path, layer: &Value) -> Result<PathBuf, String> {
    let digest = layer["digest"].as_str().and_then(|d| d.strip_prefix("sha256:"))
        .filter(|d| d.len() == 64 && d.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("模型层的摘要无效")?;
    Ok(root.join("blobs").join(format!("sha256-{digest}")))
}

fn model_blob(root: &Path, layer: &Value, warnings: &mut Vec<String>) -> Result<PathBuf, String> {
    let path = blob_path(root, layer)?;
    check_gguf(&path, layer["size"].as_u64(), warnings)?;
    Ok(path)
}

fn check_gguf(path: &Path, expected_size: Option<u64>, warnings: &mut Vec<String>) -> Result<(), String> {
    let file = fs::File::open(path).map_err(|_| "找不到模型权重")?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if expected_size.is_some_and(|expected| size != expected) {
        return Err("GGUF 文件大小与清单不符".into());
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let templates = security::options().gguf;
    let notes = security::inspect(path, file, if templates { "gguf" } else { "structure" },
        |f| gguf::inspect_with_policy(f, size, templates)).map_err(|reason| format!("{name}：{reason}"))?;
    warnings.extend(notes.into_iter().map(|note| format!("{name}：{note}")));
    Ok(())
}

fn router_id(source: &str) -> String {
    // Router presets interpret colons and slashes as registry/tag syntax. Encode separators
    // so qwen3-vl:2b-instruct, :4b-instruct, and :8b-instruct stay distinct.
    if source == "qwen3.5:latest" {
        GAME_REVIEW_MODEL.into()
    } else {
        let mut name = String::from("llama-local-");
        for byte in source.bytes() {
            if byte.is_ascii_alphanumeric() || b".-".contains(&byte) { name.push(byte as char); }
            else { name.push_str(&format!("_{byte:02x}")); }
        }
        name
    }
}

fn read_manifest(root: &Path, manifest: &Path, source: &str, ollama: bool) -> Result<LlamaModel, String> {
    let raw = fs::read(manifest).map_err(|e| e.to_string())?;
    let mut manifest: Value = serde_json::from_slice(&raw).map_err(|_| "模型清单格式无效")?;
    if let Some(variants) = manifest["manifests"].as_array() {
        let selected = variants.iter().find(|item| item["runner"] == "llamacpp" && item["format"] == "gguf")
            .ok_or("模型清单不含 llama.cpp GGUF 版本")?;
        let raw = fs::read(blob_path(root, selected)?).map_err(|_| "找不到 GGUF 版本的模型清单")?;
        manifest = serde_json::from_slice(&raw).map_err(|_| "GGUF 版本的模型清单格式无效")?;
    }
    let layers = manifest["layers"].as_array().ok_or("模型清单缺少权重层")?;
    if layers.iter().any(|layer| layer["mediaType"] == "application/vnd.ollama.image.adapter") {
        return Err("含未合并的适配器".into());
    }
    let model: Vec<_> = layers.iter().filter(|r| r["mediaType"] == "application/vnd.ollama.image.model").collect();
    let projector: Vec<_> = layers.iter().filter(|r| r["mediaType"] == "application/vnd.ollama.image.projector").collect();
    if model.len() != 1 || projector.len() > 1 { return Err("需要单个模型权重及至多一个视觉投影文件".into()); }
    let mut warnings = Vec::new();
    if ollama && security::options().ollama {
        for layer in layers.iter().filter(|l| matches!(l["mediaType"].as_str(),
            Some("application/vnd.ollama.image.template" | "application/vnd.ollama.image.system" |
                 "application/vnd.ollama.image.prompt" | "application/vnd.ollama.image.messages"))) {
            let path = blob_path(root, layer)?;
            let file = fs::File::open(&path).map_err(|e|e.to_string())?;
            warnings.extend(security::inspect(&path, file, "ollama", |f| {
                use std::io::Read;
                let mut text = String::new();
                f.take(4_194_305).read_to_string(&mut text).map_err(|e|e.to_string())?;
                if text.len()>4_194_304 {return Err("Ollama 模板过大，未完成检查".into());}
                Ok(if security::dangerous(&text) { vec![security::RISK.into()] } else { vec![] })
            })?);
            security::verify(&path)?;
        }
    }
    Ok(LlamaModel {
        id: router_id(source), source: source.into(), vision: !projector.is_empty(), registered: false,
        model: model_blob(root, model[0], &mut warnings)?,
        projector: projector.first().map(|layer| model_blob(root, layer, &mut warnings)).transpose()?,
        warnings,
        launch: LocalLaunchOptions::default(),
    })
}

pub fn scan(directory: &Path) -> Result<LlamaCatalog, String> {
    scan_selected(directory, None, false)
}

fn scan_selected(directory: &Path, selected: Option<&str>, ollama: bool) -> Result<LlamaCatalog, String> {
    let root = fs::canonicalize(directory).map_err(|_| "模型目录不存在或不可访问")?;
    let manifests = root.join("manifests");
    let manifests_v2 = root.join("manifests-v2");
    if !(manifests.is_dir() || manifests_v2.is_dir()) || !root.join("blobs").is_dir() { return Err("请选择包含 manifests 或 manifests-v2 和 blobs 的 Ollama 模型目录".into()); }
    let mut result = LlamaCatalog { models: Vec::new(), skipped: Vec::new() };
    let mut skipped = std::collections::BTreeMap::new();
    let mut folders: Vec<_> = [manifests_v2.clone(), manifests.clone()].into_iter().filter(|path| path.is_dir()).collect();
    while let Some(folder) = folders.pop() {
        for row in fs::read_dir(folder).map_err(|e| e.to_string())? {
            let row = row.map_err(|e| e.to_string())?;
            let kind = row.file_type().map_err(|e| e.to_string())?;
            let path = row.path();
            if kind.is_dir() { folders.push(path); continue; }
            if !kind.is_file() { continue; }
            let relative = path.strip_prefix(&manifests).or_else(|_| path.strip_prefix(&manifests_v2)).map_err(|e| e.to_string())?;
            let parts: Vec<_> = relative.iter().filter_map(|part| part.to_str()).collect();
            if parts.len() < 4 || parts.len() != relative.iter().count() { continue; }
            let start = if !["registry.ollama.ai", "ollama.com"].contains(&parts[0]) { 0 } else if parts[1] == "library" { 2 } else { 1 };
            let tag = parts[parts.len() - 1];
            let source = format!("{}:{tag}", parts[start..parts.len() - 1].join("/"));
            if let Some(id) = selected {
                if ollama {
                    if id != source && Some(id) != source.strip_suffix(":latest") { continue; }
                } else if id != router_id(&source) { continue; }
            }
            if tag.ends_with("cloud") { continue; }
            if result.models.iter().any(|model| model.source == source) { continue; }
            if !source.bytes().all(|c| c.is_ascii_alphanumeric() || b"./_:-+".contains(&c)) {
                result.skipped.push(format!("{source}：模型别名包含不支持的符号"));
                continue;
            }
            match read_manifest(&root, &path, &source, ollama) {
                Ok(model) => { skipped.remove(&source); result.models.push(model); },
                Err(reason) => { skipped.insert(source, reason); },
            }
        }
    }
    result.models.sort_by(|a,b| a.id.cmp(&b.id));
    result.models.dedup_by(|a, b| a.id == b.id);
    result.skipped.extend(skipped.into_iter().map(|(source, reason)| format!("{source}：{reason}")));
    result.skipped.sort();
    Ok(result)
}

fn split_gguf(filename: &str) -> Option<(&str, u32, u32)> {
    let (prefix, total) = filename.strip_suffix(".gguf")?.rsplit_once("-of-")?;
    let (stem, index) = prefix.rsplit_once('-')?;
    if index.len() != 5 || total.len() != 5 || !index.bytes().chain(total.bytes()).all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((stem, index.parse().ok()?, total.parse().ok()?))
}

fn check_local_weight(path: &Path, warnings: &mut Vec<String>) -> Result<(), String> {
    let Some((stem, index, total)) = path.file_name().and_then(|n| n.to_str()).and_then(split_gguf) else {
        return check_gguf(path, None, warnings);
    };
    if index != 1 || total < 2 { return Err("分片模型必须指定第一分片".into()); }
    for i in 1..=total {
        let shard = path.with_file_name(format!("{stem}-{i:05}-of-{total:05}.gguf"));
        check_gguf(&shard, None, warnings).map_err(|reason| format!("分片 {i}/{total}：{reason}"))?;
    }
    Ok(())
}

fn local_weight(folder: &Path, warnings: &mut Vec<String>) -> Result<PathBuf, String> {
    let single = folder.join("model.gguf");
    if single.exists() {
        check_gguf(&single, None, warnings)?;
        return Ok(single);
    }
    let mut first = None;
    for entry in fs::read_dir(folder).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let filename = entry.file_name();
        let Some((_, 1, 2..)) = filename.to_str().and_then(split_gguf) else { continue };
        if first.is_some() { return Err("模型目录含有多套分片".into()); }
        let path = entry.path();
        check_local_weight(&path, warnings)?;
        first = Some(path);
    }
    first.ok_or_else(|| "找不到模型权重".into())
}

fn registered_model(path: &Path, warnings: &mut Vec<String>) -> Result<(PathBuf, Option<PathBuf>, LocalLaunchOptions), String> {
    let raw = fs::read(path).map_err(|error| error.to_string())?;
    let registration: LocalRegistration = serde_json::from_slice(&raw).map_err(|error| format!("模型登记格式无效：{error}"))?;
    let folder = path.parent().ok_or("模型登记目录无效")?;
    let model = folder.join(registration.model);
    check_local_weight(&model, warnings)?;
    let mut check_attachment = |attachment: PathBuf, label: &str| {
        let attachment = folder.join(attachment);
        check_gguf(&attachment, None, warnings).map_err(|reason| format!("{label}：{reason}"))?;
        Ok::<_, String>(attachment)
    };
    let projector = registration.projector.map(|file| check_attachment(file, "视觉投影")).transpose()?;
    let mut launch = registration.launch;
    launch.ple = launch.ple.map(|file| check_attachment(file, "PLE")).transpose()?;
    Ok((model, projector, launch))
}

pub fn scan_with_local(directory: &Path, local: &Path) -> Result<LlamaCatalog, String> {
    scan_local_selected(directory, local, None)
}

fn scan_local_selected(directory: &Path, local: &Path, selected: Option<&str>) -> Result<LlamaCatalog, String> {
    // Every imported Ollama id has an encoded tag separator, except the built-in reviewer.
    let local_only = selected.is_some_and(|id| id != GAME_REVIEW_MODEL && !id.contains("_3a"));
    let mut catalog = if local_only || directory.as_os_str().is_empty() {
        LlamaCatalog { models: Vec::new(), skipped: Vec::new() }
    } else { scan_selected(directory, selected, false)? };
    if !local.is_dir() { return Ok(catalog); }
    for entry in fs::read_dir(local).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let kind = entry.file_type().map_err(|error| error.to_string())?;
        let name = entry.file_name();
        let Some(name) = name.to_str().and_then(|name| if kind.is_dir() { Some(name) } else if kind.is_file() {
            name.strip_suffix(LOCAL_REGISTRATION_SUFFIX)
        } else { None }).filter(|name| !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))) else { continue; };
        let id = router_id(name);
        if selected.is_some_and(|wanted| wanted != id) { continue; }
        if catalog.models.iter().any(|entry| entry.id == id) { continue; }
        let path = entry.path();
        let mut warnings = Vec::new();
        let registered = if kind.is_dir() {
            local_weight(&path, &mut warnings).and_then(|model| {
                let projector = path.join("mmproj.gguf");
                if projector.exists() { check_gguf(&projector, None, &mut warnings)?; }
                Ok((model, projector.is_file().then_some(projector), LocalLaunchOptions::default()))
            })
        } else { registered_model(&path, &mut warnings) };
        let (model, projector, launch) = match registered {
            Ok(registered) => registered,
            Err(reason) => { catalog.skipped.push(format!("{name}：{reason}")); continue; }
        };
        catalog.models.push(LlamaModel { id, source: name.into(), vision: projector.is_some(), registered: kind.is_file(), model, projector, launch, warnings });
    }
    catalog.models.sort_by(|a, b| a.id.cmp(&b.id));
    catalog.skipped.sort();
    Ok(catalog)
}

pub fn guard_model(directory: &Path, local: Option<&Path>, id: &str, agent: bool) -> Result<(), String> {
    let policy = security::options();
    if !policy.gguf && !policy.integrity && (local.is_some() || !policy.ollama) { return Ok(()); }
    let result = match local {
        Some(root) => scan_local_selected(directory, root, Some(id)),
        None => scan_selected(directory, Some(id), true),
    };
    let catalog = match result {
        Ok(catalog) => catalog,
        Err(_) if !agent && !directory.is_dir() => return Ok(()),
        Err(e) => return Err(e),
    };
    let Some(model) = catalog.models.first() else {
        if let Some(reason) = catalog.skipped.first() { return Err(reason.clone()); }
        if agent { return Err("无法核对本地模型文件，请检查模型目录后再使用工具".into()); }
        return Ok(());
    };
    if let Some(note) = model.warnings.iter().find(|n| n.contains(security::RISK) ||
        (agent && policy.gguf && (n.contains("聊天模板") || n.contains("重复元数据键") || n.contains("未完成检查")))) {
        return Err(format!("模型安全检查未通过：{note}"));
    }
    if policy.integrity {
        let path = &model.model;
        if let Some((stem,_,total)) = path.file_name().and_then(|n|n.to_str()).and_then(split_gguf) {
            for i in 1..=total {
                security::verify(&path.with_file_name(format!("{stem}-{i:05}-of-{total:05}.gguf")))?;
            }
        } else { security::verify(path)?; }
        for attachment in model.projector.iter().chain(model.launch.ple.iter()) {
            security::verify(attachment)?;
        }
    }
    Ok(())
}

pub fn router_preset(
    catalog: &LlamaCatalog, common: ServiceConfig, overrides: &HashMap<String, LlamaModelOverride>,
) -> Result<String, String> {
    if catalog.models.is_empty() { return Err("模型目录没有可复用的 GGUF".into()); }
    if catalog.models.iter().all(|m|m.warnings.iter().any(|n|n.contains(security::RISK))) {
        return Err("没有通过模板安全检查的模型".into());
    }
    let mut preset = String::from("version = 1\n");
    for model in &catalog.models {
        if model.warnings.iter().any(|note|note.contains(security::RISK)) { continue; }
        let input = model.model.to_str().filter(|s| !s.contains(['\r','\n'])).ok_or("模型路径无效")?;
        preset.push_str(&format!("\n[{}]\nmodel = {input}\n", model.id));
        let config = match overrides.get(&model.id) {
            Some(settings) => ServiceConfig::new(
                settings.slots.or(Some(common.slots)),
                settings.context_per_slot.unwrap_or(common.context_per_slot),
            ).map_err(|error| format!("{}：{error}", model.id))?,
            None => common,
        };
        preset.push_str(&format!("parallel = {}\n", config.slots));
        if config.slots == 2 { preset.push_str("kv-unified = false\n"); }
        if config.context_per_slot != 0 {
            let total = config.context_per_slot * u32::from(config.slots);
            preset.push_str(&format!("ctx-size = {total}\n"));
        }
        if let Some(projector) = &model.projector {
            let path = projector.to_str().filter(|s| !s.contains(['\r','\n'])).ok_or("视觉投影路径无效")?;
            preset.push_str(&format!("mmproj = {path}\n"));
            if let Some(tokens) = overrides.get(&model.id).and_then(|o| o.image_min_tokens) {
                if !matches!(tokens, 512 | 768 | 1024) {
                    return Err(format!("{}：视觉 token 下限仅支持 512、768 或 1024", model.id));
                }
                preset.push_str(&format!("image-min-tokens = {tokens}\n"));
            }
        }
        if let Some(ple) = &model.launch.ple {
            let path = ple.to_str().filter(|s| !s.contains(['\r','\n'])).ok_or("PLE 路径无效")?;
            preset.push_str(&format!("shard = {path}\n"));
        }
        if let Some(tokens) = model.launch.mtp_draft_tokens {
            preset.push_str(&format!("spec-type = draft-mtp\nspec-draft-n-max = {tokens}\n"));
        }
        if let Some(budget) = model.launch.reasoning_budget.or((model.id == GAME_REVIEW_MODEL).then_some(GAME_REVIEW_BUDGET)) {
            preset.push_str(&format!("reasoning = on\nreasoning-budget = {budget}\n"));
        }
    }
    Ok(preset)
}

fn router_model<'a>(models: &'a Value, id: &str) -> Option<&'a Value> {
    models["data"].as_array()?.iter().find(|entry| entry["id"].as_str() == Some(id))
}

pub fn game_layout_model_available(models: &Value) -> bool {
    router_model(models, GAME_LAYOUT_MODEL).is_some()
}

pub fn game_reviewer_has_current_budget(models: &Value) -> bool {
    let Some(args) = router_model(models, GAME_REVIEW_MODEL)
        .and_then(|entry| entry["status"]["args"].as_array()) else { return false; };
    let value = |flag| args.windows(2).rfind(|pair| pair[0].as_str() == Some(flag))
        .and_then(|pair| pair[1].as_str());
    value("--reasoning") == Some("on") &&
        value("--reasoning-budget").and_then(|arg| arg.parse().ok()) == Some(GAME_REVIEW_BUDGET)
}
