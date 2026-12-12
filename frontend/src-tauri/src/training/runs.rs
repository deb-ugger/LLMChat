use crate::managed_process::{ManagedProcess, StopHandle};
use super::{access::exclusive, dataset::{snapshot, work}, diagnostics, environment, python, storage::{self, managed, resource, save_run, write_check}};
use serde::{Deserialize, Serialize};
use std::{fs, io::{BufRead, BufReader}, path::Path, process::{Command, Stdio},
    sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU64, Ordering}}};
use tauri::{ipc::Channel, Manager};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingOptions { pub comfy_dir: String, pub limit: u32, pub python_path: Option<String>, pub environment_dir: Option<String>, pub strategy: Option<String> }
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingEvent {
    run_id: String, state: String, phase: String, current: u64, total: u64,
    message: String, output_dir: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvReport {
    ready: bool, messages: Vec<String>, checks: Vec<EnvCheck>, status: String,
    python: Option<python::TrainingPython>,
    base_python: Option<python::TrainingPython>,
    system_environment: bool, estimated_bytes: u64,
    diagnostic: Option<diagnostics::TrainingFailure>,
    storage: Option<storage::Storage>,
}
#[derive(Serialize, Deserialize)]
struct EnvCheck { name: String, ok: bool, detail: String }
struct Active { id: String, process: StopHandle, cancelled: Arc<AtomicBool> }
static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);
static SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn error(value: impl std::fmt::Display) -> String { value.to_string() }

pub(super) fn probe(comfy: &str, resources: &Path, output: &Path, configured: Option<&str>, environment_dir: Option<&str>) -> EnvReport {
    let local = output.parent().unwrap_or(output);
    let environment = environment::resolve(local, configured, environment_dir);
    let available = environment.python.as_ref().or(environment.base.as_ref());
    let mut checks = vec![EnvCheck {
        name: "训练 Python".into(), ok: available.is_some(),
        detail: available.map(|value|format!("{} · Python {}", value.path, value.version)).unwrap_or_else(||environment.detail.clone()),
    }];
    for name in ["torch", "torchvision"] {
        let version = available.map(|value|if name=="torch" {value.torch.clone()} else {value.torchvision.clone()}).unwrap_or_default();
        let ok = if name=="torch" {version=="2.6.0+cpu"} else {version=="0.21.0+cpu"};
        checks.push(EnvCheck{name:name.into(),ok,detail:if available.is_none() {"未检查，请先选择兼容的 Python".into()}
            else if version.is_empty() {"尚未安装，点击准备训练环境".into()}
            else if ok {version} else {format!("已安装 {version}，需要 {}",if name=="torch" {"2.6.0+cpu"} else {"0.21.0+cpu"})}});
    }
    let weights = resources.join("torch/hub/checkpoints/mobilenet_v3_small-047dcff4.pth");
    let readable = fs::File::open(&weights).and_then(|file|file.metadata()).map(|meta|meta.len());
    checks.push(EnvCheck{name:"预训练权重".into(),ok:readable.is_ok(),detail:readable.map(|bytes|format!("{bytes} 字节，可读")).unwrap_or_else(error)});
    let writable = write_check(output);
    checks.push(EnvCheck{name:"输出目录".into(),ok:writable.is_ok(),detail:writable.map(|_|format!("{}（可写）",output.display())).unwrap_or_else(|cause|cause)});
    let model_directory = Path::new(comfy).join("ComfyUI/models/mosaic-region-targets");
    let model_check = if comfy.trim().is_empty() {Err("未配置 ComfyUI，仅启用模型时需要".into())} else {write_check(&model_directory)};
    checks.push(EnvCheck{name:"ComfyUI 模型目录".into(),ok:model_check.is_ok(),detail:model_check.map(|_|format!("{}（可写，仅启用模型时需要）",model_directory.display())).unwrap_or_else(|cause|cause)});
    let mut status = environment.status.to_string();
    if checks.iter().any(|check|!check.ok && ["预训练权重","输出目录"].contains(&check.name.as_str())) {status="blocked".into();}
    let mut messages = if status=="ready" {vec![]} else {vec![environment.detail.clone()]};
    for check in &checks {
        if !check.ok && ["预训练权重", "输出目录"].contains(&check.name.as_str()) {
            messages.push(format!("{}：{}", check.name, check.detail));
        }
    }
    EnvReport {
        ready: status=="ready", messages, checks, status, python: environment.python,
        base_python: environment.base, system_environment: environment.system,
        estimated_bytes: 1_388_042_310, diagnostic: environment.diagnostic, storage: environment.storage,
    }
}
#[tauri::command]
pub async fn probe_training_env(app: tauri::AppHandle, comfy_dir: String, python_path: Option<String>, environment_dir: Option<String>) -> Result<EnvReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _diagnostics=diagnostics::scope(environment_dir.as_deref());
        let resources = storage::resource_directory(&app)?;
        let output = storage::run_directory(&app)?;
        Ok(probe(&comfy_dir, &resources, &output, python_path.as_deref(), environment_dir.as_deref()))
    }).await.map_err(error)?
}
#[tauri::command]
pub fn cancel_training(run_id: String) -> Result<(), String> {
    let active = ACTIVE.lock().map_err(error)?;
    let run = active.as_ref().filter(|run| run.id == run_id).ok_or("该训练任务已结束")?;
    run.cancelled.store(true, Ordering::SeqCst);
    run.process.stop()
}
#[tauri::command]
pub async fn start_training(app: tauri::AppHandle, dataset_work_id: String, options: TrainingOptions, events: Channel<TrainingEvent>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _diagnostics=diagnostics::scope(options.environment_dir.as_deref());
        let exclusive = exclusive()?;
        if options.limit > 100_000 { return Err("样本上限须为 0–100000".into()); }
        let strategy = options.strategy.as_deref().unwrap_or("compare");
        if !["A", "B", "C", "compare"].contains(&strategy) { return Err("训练方案无效".into()); }
        let resources = resource(&app)?;
        let dataset = work(&app, &dataset_work_id)?;
        let output_root = storage::run_directory(&app)?;
        let env = probe(&options.comfy_dir, &resources, &output_root, options.python_path.as_deref(), options.environment_dir.as_deref());
        if !env.ready { return Err(env.messages.join("\n")); }
        managed(&app.path().app_local_data_dir().map_err(error)?, &output_root)?;
        let id = format!("{}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(error)?.as_millis(), SEQUENCE.fetch_add(1,Ordering::Relaxed));
        let output = output_root.join(format!("run-{id}"));
        fs::create_dir(&output).map_err(error)?;
        let output = managed(&output_root, &output)?;
        let snapshot = snapshot(&dataset, &output)?;
        let mut metadata = serde_json::json!({"runId": id, "datasetWorkId": dataset_work_id,
            "createdAt": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(error)?.as_millis() as u64,
            "state": "running", "limit": options.limit, "strategy": strategy});
        save_run(&output, &metadata)?;
        let cancelled = Arc::new(AtomicBool::new(false));
        let python = env.python.ok_or("训练环境尚未就绪，请先准备环境")?;
        let mut command = Command::new(&python.path);
        command.args(["-X", "utf8"]).arg(resources.join("train-mosaic-region-classifier.py"))
            .arg(&snapshot).arg(&output).arg("--train-only").arg("--review").arg(snapshot.join("review.csv"))
            .arg("--limit").arg(options.limit.to_string()).arg("--strategy").arg(strategy)
            .arg("--split-plan").arg(dataset.join("classifier-split.json"))
            .env("TORCH_HOME", resources.join("torch")).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = match ManagedProcess::start(&mut command) {
            Ok(child) => child,
            Err(error) => {
                metadata["state"] = serde_json::json!("failed");
                save_run(&output, &metadata)?;
                return Err(error);
            }
        };
        *ACTIVE.lock().map_err(error)? = Some(Active {
            id: id.clone(), process: child.stop_handle(), cancelled: cancelled.clone(),
        });
        let run_id = id.clone();
        std::thread::spawn(move || {
            let _exclusive = exclusive;
            let emit = |state: &str, phase: &str, current, total, message: String| {
                let _ = events.send(TrainingEvent { run_id: id.clone(), state: state.into(), phase: phase.into(), current, total, message, output_dir: output.to_string_lossy().into() });
            };
            emit("running", "prepare", 0, 160, "正在启动训练".into());
            let stderr = child.take_stderr().unwrap();
            let log_events = events.clone(); let log_id=id.clone(); let log_output=output.clone();
            let errors = std::thread::spawn(move || {
                let mut last = String::new();
                for line in BufReader::new(stderr).lines() {
                    match line { Ok(line) => {
                        last = line.clone();
                        let _=log_events.send(TrainingEvent {run_id:log_id.clone(),state:"running".into(),phase:"log".into(),current:0,total:0,message:line,output_dir:log_output.to_string_lossy().into()});
                    }, Err(e) => {last=e.to_string();break;} }
                }
                last
            });
            let stdout = child.take_stdout().unwrap();
            let status = child.communicate(|| {
                for line in BufReader::new(stdout).lines() {
                    let line = line.map_err(error)?;
                    if let Some(raw) = line.strip_prefix("PROGRESS ") {
                        if let Ok(progress) = serde_json::from_str::<serde_json::Value>(raw) {
                            emit("running", progress["phase"].as_str().unwrap_or("log"), progress["current"].as_u64().unwrap_or(0), progress["total"].as_u64().unwrap_or(0), line.clone());
                            continue;
                        }
                    }
                    emit("running", "log", 0, 0, line);
                }
                Ok(())
            }).and_then(|(output, status)| output.map(|_| status));
            let message = errors.join().unwrap_or_default();
            let stopped = cancelled.load(Ordering::SeqCst);
            let (state, message) = if stopped { ("cancelled", "训练已中断".into()) }
                else if status.as_ref().is_ok_and(|status| status.success()) { ("complete", "训练完成，产物已保存".into()) }
                else { ("failed", format!("训练失败：{message} {}", status.map(|s|s.to_string()).unwrap_or_else(error))) };
            if let Ok(mut active) = ACTIVE.lock() { *active = None; }
            metadata["state"] = serde_json::json!(state);
            let saved = save_run(&output, &metadata);
            drop(_exclusive);
            if let Err(e) = saved { emit("failed", "finished", 0, 0, e); }
            else { emit(state, "finished", 0, 0, message); }
        });
        Ok(run_id)
    }).await.map_err(error)?
}
