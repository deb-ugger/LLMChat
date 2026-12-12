use std::{io, path::PathBuf, time::{Duration, Instant}};
use llmchat_model_runtime::{idle::{IdleSettings, SleepTimer}, llama_transport, local_gpu};
use tauri::{AppHandle, Manager};

pub(crate) fn install(app: &AppHandle, path: PathBuf) -> io::Result<()> {
    app.manage(IdleSettings::load(path, local_gpu::watch_llama_port, |message| {
        let _ = crate::runtime_log("local-model-idle", message);
    }));
    let app = app.clone();
    std::thread::Builder::new().name("llama-idle-exit".into()).spawn(move || watch_llama(app))?;
    Ok(())
}

fn watch_llama(app: AppHandle) {
    let settings = app.state::<IdleSettings>();
    let mut timer = SleepTimer::default();
    let mut previous = None;
    let mut last_error = None;
    while crate::managed_process::check_start_allowed().is_ok() {
        let policy = settings.llama_policy();
        if policy != previous {
            timer = SleepTimer::default();
            last_error = None;
            previous = policy;
        }
        if let Some(policy) = policy {
            let result = (|| -> Result<(), String> {
                let sleeping = llama_transport::sleeping_workers(policy.port).inspect_err(|_| timer.reset())?;
                let due = timer.observe(&sleeping, Instant::now(), Duration::from_secs(u64::from(policy.seconds)));
                for (model, worker_port) in due {
                    if settings.llama_policy() != Some(policy) { return Ok(()); }
                    if local_gpu::with_llama_idle_maintenance(|| {
                        llama_transport::unload_sleeping_worker(policy.port, &model, worker_port)
                    })? {
                        timer.forget(&(model.clone(), worker_port));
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
