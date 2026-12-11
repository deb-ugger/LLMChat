use std::process::{Child, Command, ExitStatus};
use std::sync::atomic::{AtomicBool, Ordering};

static CLOSING: AtomicBool = AtomicBool::new(false);

pub fn set_closing(closing: bool) {
    CLOSING.store(closing, Ordering::Release);
}

pub fn check_start_allowed() -> Result<(), String> {
    if CLOSING.load(Ordering::Acquire) { Err("软件正在退出".into()) } else { Ok(()) }
}

/// The Windows job owns the entire process tree from the first instruction.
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
    pub fn take_stderr(&mut self) -> Option<std::process::ChildStderr> { self.child.stderr.take() }

    pub fn try_wait(&mut self) -> std::io::Result<Option<ExitStatus>> {
        self.child.try_wait()
    }

    /// Wait independently of the pipes. A descendant can keep them open even
    /// when the worker has crashed without writing a final message.
    pub fn communicate<T>(mut self, exchange: impl FnOnce() -> Result<T, String>)
        -> Result<(Result<T, String>, ExitStatus), String>
    {
        #[cfg(windows)]
        {
            use crate::train_dataset::win;
            std::thread::scope(|scope| {
                let waiter = scope.spawn(|| {
                    let status = self.child.wait();
                    let _ = win::terminate(&self.job);
                    status
                });
                let result = exchange();
                if result.is_err() { let _ = win::terminate(&self.job); }
                let status = waiter.join().map_err(|_| "等待工作进程退出失败")?
                    .map_err(|error| error.to_string())?;
                Ok((result, status))
            })
        }
        #[cfg(not(windows))]
        {
            let result = exchange();
            if result.is_err() { let _ = self.child.kill(); }
            Ok((result, self.child.wait().map_err(|error| error.to_string())?))
        }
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

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::process::Stdio;
    use std::time::Duration;

    #[test]
    fn worker_exit_releases_inherited_stderr() {
        const ROLE: &str = "LLMCHAT_TEST_PIPE_ROLE";
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", "managed_process::tests::worker_exit_releases_inherited_stderr", "--nocapture"]);
        match std::env::var(ROLE).as_deref() {
            Ok("descendant") => {
                std::thread::sleep(Duration::from_secs(15));
                return;
            }
            Ok("worker") => {
                // The child holds stderr after its parent returns a valid result.
                let _descendant = command.env(ROLE, "descendant").spawn().unwrap();
                std::io::stderr().write_all(b"worker done").unwrap();
                return;
            }
            _ => {}
        }
        command.env(ROLE, "worker").stderr(Stdio::piped()).stdout(Stdio::null());
        let mut worker = ManagedProcess::start(&mut command).unwrap();
        let mut stderr = worker.take_stderr().unwrap();
        let (send, receive) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut output = String::new();
            stderr.read_to_string(&mut output).unwrap();
            let _ = send.send(output);
        });
        let (output, status) = worker.communicate(|| {
            receive.recv_timeout(Duration::from_secs(3)).map_err(|error| error.to_string())
        }).unwrap();
        assert!(status.success());
        assert!(output.expect("a descendant still holds stderr").contains("worker done"));
    }
}
