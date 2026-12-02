use oar_ocr::core::config::OrtSessionConfig;
use oar_ocr::domain::tasks::TextDetectionConfig;
use oar_ocr::prelude::{OAROCRBuilder, OAROCR};
use oar_ocr::processors::LimitType;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;
use tauri::{Manager, Resource, ResourceId, Webview};

struct NativeOcr(OAROCR);
impl Resource for NativeOcr {}

#[derive(Deserialize)]
struct RecognitionConfig {
    #[serde(rename = "PostProcess")]
    postprocess: CharacterDictionary,
}

#[derive(Deserialize)]
struct CharacterDictionary {
    character_dict: Vec<String>,
}

fn model_files(path: &Path, read_dictionary: bool) -> Result<(Vec<u8>, String), String> {
    let read_error = |e: std::io::Error| format!("无法读取模型 {}：{e}", path.display());
    let mut archive = tar::Archive::new(BufReader::new(File::open(path).map_err(read_error)?));
    let mut model = Vec::new();
    let mut dictionary = String::new();
    for entry in archive.entries().map_err(read_error)? {
        let mut entry = entry.map_err(read_error)?;
        let path = entry.path().map_err(read_error)?;
        match path.file_name().and_then(|s| s.to_str()) {
            Some("inference.onnx") => { entry.read_to_end(&mut model).map_err(read_error)?; }
            Some("inference.yml") if read_dictionary => {
                let config: RecognitionConfig = serde_yaml_ng::from_reader(entry)
                    .map_err(|e| format!("无法读取识字字典：{e}"))?;
                dictionary = config.postprocess.character_dict.join("\n");
            }
            _ => {}
        }
    }
    if model.is_empty() || (read_dictionary && dictionary.is_empty()) {
        return Err(format!("OCR 模型内容不完整：{}", path.display()));
    }
    Ok((model, dictionary))
}

impl NativeOcr {
    fn open(resources: &Path) -> Result<Self, String> {
        let library = resources.join("unity/onnxruntime.dll");
        // Select the bundled DLL before oar creates its own ONNX environment.
        let _ = ort::init_from(&library).map_err(|e| format!("无法载入原生 OCR 运行库：{e}"))?;
        let assets = resources.join("web-assets/ocr");
        let (det, _) = model_files(&assets.join("PP-OCRv6_small_det_onnx_infer.tar"), false)?;
        let (rec, dictionary) = model_files(&assets.join("PP-OCRv6_small_rec_onnx_infer.tar"), true)?;
        // Match the game image fast preset and the SDK's resolved detection parameters.
        let engine = OAROCRBuilder::new(det, rec, "").character_dict_content(dictionary)
            .ort_session(OrtSessionConfig::new().with_intra_threads(1).with_inter_threads(1))
            .text_detection_config(TextDetectionConfig {
                box_threshold: 0.3, score_threshold: 0.3, unclip_ratio: 1.5, max_candidates: 3000,
                limit_side_len: Some(64), limit_type: Some(LimitType::Min), max_side_len: Some(1280),
            }).build().map_err(|e| format!("原生 OCR 初始化失败：{e}"))?;
        Ok(Self(engine))
    }

    fn recognize(&self, bytes: &[u8]) -> Result<Vec<Line>, String> {
        let image = oar_ocr::utils::image::load_image_from_memory(bytes).map_err(|e| format!("图片解码失败：{e}"))?;
        let page = self.0.predict(vec![image]).map_err(|e| format!("原生 OCR 识别失败：{e}"))?
            .into_iter().next().ok_or("原生 OCR 未返回图片结果")?;
        Ok(page.text_regions.into_iter().filter_map(|region| {
            let text = region.text?.trim().to_owned();
            let b = region.bounding_box;
            if text.is_empty() { return None; }
            Some(Line { text, confidence: region.confidence.unwrap_or(0.) * 100.,
                x0: b.x_min(), y0: b.y_min(), x1: b.x_max(), y1: b.y_max() })
        }).collect())
    }
}

#[derive(Serialize)]
pub struct Line { text: String, confidence: f32, x0: f32, y0: f32, x1: f32, y1: f32 }

#[tauri::command]
pub async fn open_native_game_ocr(webview: Webview) -> Result<ResourceId, String> {
    let root = webview.path().resource_dir().map_err(|e| e.to_string())?.join("resources");
    let engine = tauri::async_runtime::spawn_blocking(move || NativeOcr::open(&root))
        .await.map_err(|e| e.to_string())??;
    Ok(webview.resources_table().add(engine))
}

#[tauri::command]
pub async fn recognize_native_game_image(webview: Webview, request: tauri::ipc::Request<'_>) -> Result<Vec<Line>, String> {
    let id = request.headers().get("llmchat-ocr-session").and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<ResourceId>().ok()).ok_or("缺少原生 OCR 会话")?;
    let engine = webview.resources_table().get::<NativeOcr>(id).map_err(|e| e.to_string())?;
    let body = request.body().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = match body {
            tauri::ipc::InvokeBody::Raw(bytes) => bytes,
            tauri::ipc::InvokeBody::Json(value) => serde_json::from_value(value).map_err(|e| format!("图片数据无效：{e}"))?,
        };
        engine.recognize(&bytes)
    }).await.map_err(|e| e.to_string())?
}
