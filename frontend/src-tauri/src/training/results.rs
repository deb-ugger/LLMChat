use std::{fs, path::{Path, PathBuf}, process::Command};
use serde_json::{json, Value};
use tauri::Manager;
use super::{access::exclusive, dataset::work, environment, storage::{managed, metadata, resource, run_directory, run_path}};

#[tauri::command]
pub fn list_training_runs(app: tauri::AppHandle, dataset_work_id: String) -> Result<Vec<Value>, String> {
    work(&app, &dataset_work_id)?;
    let root = run_directory(&app)?;
    if !root.exists() {
        return Ok(vec![]);
    }
    let mut runs = vec![];
    for entry in fs::read_dir(&root).map_err(|e|e.to_string())? {
        let path=entry.map_err(|e|e.to_string())?.path();managed(&root,&path)?;
        if !path.join("run.json").is_file(){continue;}
        let mut value=metadata(&path)?;
        if value["datasetWorkId"]!=dataset_work_id {continue;}
        if path.join("training-report.json").is_file(){
            value["report"]=serde_json::from_slice(&fs::read(path.join("training-report.json")).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
        }
        runs.push(value);
    }
    runs.sort_by(|a, b| b["createdAt"].as_u64().cmp(&a["createdAt"].as_u64()));
    Ok(runs)
}

fn artifact_directory(run: &Path, variant: Option<&str>) -> Result<PathBuf, String> {
    match variant {
        None => Ok(run.to_owned()),
        Some(value) if ["A", "B", "C"].contains(&value) => managed(run, &run.join(value)),
        _ => Err("训练方案无效".into()),
    }
}

#[tauri::command]
pub fn read_training_result(app:tauri::AppHandle,run_id:String,variant:Option<String>)->Result<Value,String>{
    let path=run_path(&app,&run_id)?;
    let meta=metadata(&path)?;
    if meta["state"]!="complete" {return Err("该次运行尚无完整结果".into());}
    let artifact = artifact_directory(&path, variant.as_deref())?;
    let report:Value=serde_json::from_slice(&fs::read(artifact.join("training-report.json")).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    let csv=fs::read_to_string(artifact.join("validation.csv")).map_err(|e|e.to_string())?;
    Ok(json!({"meta":meta,"report":report,"csv":csv,"snapshotPath":path.join("snapshot/manifest.json")}))
}

fn helper(app:&tauri::AppHandle,python_path:Option<&str>,environment_dir:Option<&str>,action:&str,args:&[(&str,String)])->Result<Value,String>{
    let local=app.path().app_local_data_dir().map_err(|e|e.to_string())?;
    let environment=environment::resolve(&local,python_path,environment_dir);
    let python=environment.python.or(environment.base).ok_or(environment.detail)?;
    let mut command = Command::new(python.path);
    command.args(["-X","utf8"]).arg(resource(app)?.join("training-results.py")).arg(action);
    for (key,value) in args {command.arg(key).arg(value);}
    let result = crate::managed_process::ManagedProcess::output(&mut command)?;
    if !result.status.success(){return Err(String::from_utf8_lossy(&result.stderr).into());}
    serde_json::from_slice(&result.stdout).map_err(|e|e.to_string())
}

fn model_dir(comfy:&str)->String{Path::new(comfy).join("ComfyUI/models/mosaic-region-targets").to_string_lossy().into()}

#[tauri::command]
pub async fn training_model_status(app:tauri::AppHandle,comfy_dir:String,python_path:Option<String>,environment_dir:Option<String>)->Result<Value,String>{
    tauri::async_runtime::spawn_blocking(move||helper(&app,python_path.as_deref(),environment_dir.as_deref(),"status",&[("--directory",model_dir(&comfy_dir))])).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn enable_training_model(
    app: tauri::AppHandle, run_id: String, comfy_dir: String, expected_active_hash: Option<String>, python_path: Option<String>, environment_dir: Option<String>, variant: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if comfy_dir.trim().is_empty() {return Err("请先配置 ComfyUI 模型目录".into());}
        let _exclusive = exclusive()?;
        let path = run_path(&app, &run_id)?;
        if metadata(&path)?["state"] != "complete" {
            return Err("仅已完成训练可启用".into());
        }
        artifact_directory(&path, variant.as_deref())?;
        let mut args = vec![
            ("--directory", model_dir(&comfy_dir)),
            ("--run", path.to_string_lossy().into()),
        ];
        if let Some(value) = variant { args.push(("--variant", value)); }
        if let Some(hash) = expected_active_hash {
            args.push(("--expected-hash", hash));
        }
        helper(&app, python_path.as_deref(), environment_dir.as_deref(), "enable", &args)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn correct_training_label(
    app: tauri::AppHandle, run_id: String, sample: String, box_coordinates: [u32; 4],
    label: String, python_path: Option<String>, environment_dir: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _exclusive = exclusive()?;
        let run = run_path(&app, &run_id)?;
        let meta = metadata(&run)?;
        let id = meta["datasetWorkId"].as_str().ok_or("缺少工作版本关联")?;
        let dataset = work(&app, id)?;
        helper(&app, python_path.as_deref(), environment_dir.as_deref(), "correct", &[
            ("--directory", dataset.to_string_lossy().into()),
            ("--sample", sample),
            ("--box", serde_json::to_string(&box_coordinates).unwrap()),
            ("--label", label),
        ])
    }).await.map_err(|error| error.to_string())?
}
