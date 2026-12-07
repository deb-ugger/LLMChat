use std::process::{Child, Command, ExitStatus};
use std::sync::atomic::{AtomicBool, Ordering};

static CLOSING: AtomicBool = AtomicBool::new(false);

pub fn set_closing(closing: bool) {
    CLOSING.store(closing, Ordering::Release);
}

pub fn check_start_allowed() -> Result<(), String> {
    if CLOSING.load(Ordering::Acquire) { Err("软件正在退出".into()) } else { Ok(()) }
}

/// A service started by this app. On Windows the job also owns its model runners.
pub struct ManagedProcess {
    child: Child,
    #[cfg(windows)]
    job: crate::train_dataset::win::Handle,
}

impl ManagedProcess {
    pub fn start(command: &mut Command) -> Result<Self, String> {
        check_start_allowed()?;
        #[cfg(windows)]
        let job = {
            crate::train_dataset::win::suspended(command);
            crate::train_dataset::win::job()?
        };
        let mut child = command.spawn().map_err(|error| error.to_string())?;
        #[cfg(windows)]
        if let Err(error) = crate::train_dataset::win::assign(&job, &child)
            .and_then(|_| crate::train_dataset::win::resume(&child))
        {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        Ok(Self { child, #[cfg(windows)] job })
    }

    pub fn id(&self) -> u32 { self.child.id() }
    pub fn take_stdin(&mut self) -> Option<std::process::ChildStdin> { self.child.stdin.take() }
    pub fn take_stdout(&mut self) -> Option<std::process::ChildStdout> { self.child.stdout.take() }

    pub fn try_wait(&mut self) -> std::io::Result<Option<ExitStatus>> {
        self.child.try_wait()
    }

    pub fn stop(mut self) -> Result<(), String> {
        #[cfg(windows)]
        drop(self.job); // KILL_ON_JOB_CLOSE includes descendants even if the service already exited.
        #[cfg(not(windows))]
        if self.child.try_wait().map_err(|e| e.to_string())?.is_none() {
            self.child.kill().map_err(|e| e.to_string())?;
        }
        self.child.wait().map(|_| ()).map_err(|e| e.to_string())
    }
}
