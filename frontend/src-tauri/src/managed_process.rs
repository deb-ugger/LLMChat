use std::io::Read;
use std::process::{Child, Command, ExitStatus, Output, Stdio};
use std::time::{Duration, Instant};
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
    job: std::sync::Arc<win::Handle>,
}

impl ManagedProcess {
    pub fn start(command: &mut Command) -> Result<Self, String> {
        check_start_allowed()?;
        #[cfg(windows)]
        let job = {
            win::suspended(command);
            std::sync::Arc::new(win::job()?)
        };
        let mut child = command.spawn().map_err(|error| error.to_string())?;
        #[cfg(windows)]
        if let Err(error) = win::assign(&job, &child)
            .and_then(|_| win::resume(&child))
        {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        Ok(Self { child, #[cfg(windows)] job })
    }

    /// Long-lived service handles stay in application state even after a crash.
    /// Reap workers when the service exits, without waiting for another UI action.
    pub fn start_service(command: &mut Command) -> Result<Self, String> {
        let service = Self::start(command)?;
        #[cfg(windows)]
        win::watch_service(&service.child, &service.job)?;
        Ok(service)
    }

    pub fn output(command: &mut Command) -> Result<Output, String> {
        Self::capture(command, None).map(|(output, _)| output)
    }

    /// Drain both streams while waiting. Terminate descendants before joining
    /// the readers, including when a timed probe has left child processes.
    pub fn capture(command: &mut Command, timeout: Option<Duration>) -> Result<(Output, bool), String> {
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut process = Self::start(command)?;
        let stdout = process.take_stdout().unwrap();
        let stderr = process.take_stderr().unwrap();
        std::thread::scope(|scope| {
            let out = scope.spawn(move || read_pipe(stdout));
            let err = scope.spawn(move || read_pipe(stderr));
            let timed_out = if let Some(limit) = timeout {
                let start = Instant::now();
                loop {
                    if process.try_wait().map_err(|e| e.to_string())?.is_some() { break false; }
                    if start.elapsed() >= limit { break true; }
                    std::thread::sleep(Duration::from_millis(40));
                }
            } else { false };
            let status = process.finish(timed_out)?;
            let stdout = out.join().map_err(|_| "无法读取工作进程输出")??;
            let stderr = err.join().map_err(|_| "无法读取工作进程错误")??;
            Ok((Output { status, stdout, stderr }, timed_out))
        })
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
            communicate_in_job(&mut self.child, &self.job, exchange)
        }
        #[cfg(not(windows))]
        {
            let result = exchange();
            if result.is_err() { let _ = self.child.kill(); }
            Ok((result, self.child.wait().map_err(|error| error.to_string())?))
        }
    }

    fn finish(mut self, terminate: bool) -> Result<ExitStatus, String> {
        if terminate {
            #[cfg(windows)]
            win::terminate(&self.job)?;
            #[cfg(not(windows))]
            if self.child.try_wait().map_err(|e| e.to_string())?.is_none() {
                self.child.kill().map_err(|e| e.to_string())?;
            }
        }
        self.child.wait().map_err(|e| e.to_string())
    }

    pub fn stop(self) -> Result<(), String> {
        self.finish(true).map(|_| ())
    }
}

fn read_pipe(mut pipe: impl Read) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    pipe.read_to_end(&mut data).map_err(|error| error.to_string())?;
    Ok(data)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{SocketAddr, TcpListener};
    use std::process::Stdio;
    use std::time::Duration;

    #[test]
    fn dropping_a_running_service_closes_its_job() {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", "managed_process::tests::worker_exit_releases_inherited_stderr"])
            .env("LLMCHAT_TEST_PIPE_ROLE", "descendant").stdout(Stdio::null());
        let service = ManagedProcess::start_service(&mut command).unwrap();
        println!("early drop service={}", service.id());
        let ManagedProcess { mut child, job } = service;
        drop(job);
        let deadline = Instant::now() + Duration::from_secs(3);
        while child.try_wait().unwrap().is_none() {
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("service monitor held the job open");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn service_exit_releases_descendants_while_owner_is_retained() {
        const ROLE: &str = "LLMCHAT_TEST_SERVICE_ROLE";
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", "managed_process::tests::service_exit_releases_descendants_while_owner_is_retained", "--nocapture"]);
        match std::env::var(ROLE).as_deref() {
            Ok("listener") => {
                let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                println!("LISTEN {}", listener.local_addr().unwrap());
                std::io::stdout().flush().unwrap();
                std::thread::sleep(Duration::from_secs(15));
                return;
            }
            Ok("service") => {
                let mut listener = command.env(ROLE, "listener").stdout(Stdio::piped()).spawn().unwrap();
                let address = BufReader::new(listener.stdout.take().unwrap()).lines().map_while(Result::ok)
                    .find_map(|line| line.strip_prefix("LISTEN ").map(str::to_owned)).unwrap();
                eprintln!("{} {address}", listener.id());
                // Simulate the service crashing while its worker still owns stderr and a port.
                std::process::exit(1);
            }
            _ => {}
        }
        command.env(ROLE, "service").stdout(Stdio::null()).stderr(Stdio::piped());
        let mut service = ManagedProcess::start_service(&mut command).unwrap();
        let stderr = service.take_stderr().unwrap();
        let (send, receive) = std::sync::mpsc::channel();
        let reader = std::thread::spawn(move || {
            let mut stderr = BufReader::new(stderr);
            let mut line = String::new();
            stderr.read_line(&mut line).unwrap();
            let _ = send.send(line);
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
            let _ = send.send(String::new());
        });
        let line = receive.recv_timeout(Duration::from_secs(5)).unwrap();
        let (pid, address) = line.trim().split_once(' ').unwrap();
        let address: SocketAddr = address.parse().unwrap();
        println!("service={} listener={pid} address={address}", service.id());
        let released = receive.recv_timeout(Duration::from_secs(3)).is_ok();
        drop(service);
        reader.join().unwrap();
        TcpListener::bind(address).expect("worker port still occupied");
        assert!(released, "service exit left a worker holding stderr until the owner was dropped");
    }

    #[test]
    fn timed_probe_closes_both_pipes_and_reaps_the_child() {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", "managed_process::tests::worker_exit_releases_inherited_stderr"])
            .env("LLMCHAT_TEST_PIPE_ROLE", "descendant");
        let start = Instant::now();
        let (output, timed_out) = ManagedProcess::capture(&mut command, Some(Duration::from_millis(200))).unwrap();
        assert!(timed_out && !output.status.success());
        assert!(start.elapsed() < Duration::from_secs(5));
    }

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

#[cfg(windows)]
pub(crate) fn communicate_in_job<T>(
    child: &mut Child, job: &win::Handle, exchange: impl FnOnce() -> Result<T, String>,
) -> Result<(Result<T, String>, ExitStatus), String> {
    std::thread::scope(|scope| {
        let waiter = scope.spawn(|| {
            let status = child.wait();
            let _ = win::terminate(job);
            status
        });
        let result = exchange();
        if result.is_err() { let _ = win::terminate(job); }
        let status = waiter.join().map_err(|_| "等待工作进程退出失败")?
            .map_err(|error| error.to_string())?;
        Ok((result, status))
    })
}

#[cfg(windows)]
pub(crate) mod win {
    use std::process::Command;
    use std::{ffi::c_void, os::windows::{io::{AsHandle, AsRawHandle}, process::CommandExt}, sync::Arc};
    type Raw = *mut c_void;
    #[link(name="kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attributes: Raw, name: *const u16) -> Raw;
        fn AssignProcessToJobObject(job: Raw, process: Raw) -> i32;
        fn TerminateJobObject(job: Raw, code: u32) -> i32;
        fn CloseHandle(handle: Raw) -> i32;
        fn SetInformationJobObject(job: Raw, class: i32, value: Raw, length: u32) -> i32;
        fn CreateSemaphoreW(attributes: Raw, initial: i32, maximum: i32, name: *const u16) -> Raw;
        fn WaitForSingleObject(handle: Raw, milliseconds: u32) -> u32;
        fn ReleaseSemaphore(handle: Raw, count: i32, previous: *mut i32) -> i32;
    }
    #[link(name="ntdll")]
    unsafe extern "system" { fn NtResumeProcess(process: Raw) -> i32; }
    pub struct Handle(usize);
    impl Handle { fn raw(&self) -> Raw { self.0 as Raw } }
    impl Drop for Handle { fn drop(&mut self) { unsafe { CloseHandle(self.raw()); } } }
    pub struct Exclusive(Handle);
    impl Drop for Exclusive {
        fn drop(&mut self) { unsafe { ReleaseSemaphore(self.0.raw(),1,std::ptr::null_mut()); } }
    }
    pub fn exclusive() -> Result<Exclusive,String> {
        let name="Local\\LLMChatTrainingEnvironment_v1\0".encode_utf16().collect::<Vec<_>>();
        let raw=unsafe {CreateSemaphoreW(std::ptr::null_mut(),1,1,name.as_ptr())};
        if raw.is_null(){return Err(std::io::Error::last_os_error().to_string());}
        let handle=Handle(raw as usize);
        match unsafe {WaitForSingleObject(handle.raw(),0)} {
            0=>Ok(Exclusive(handle)),
            0x102=>Err("已有训练任务正在运行".into()),
            _=>Err(std::io::Error::last_os_error().to_string()),
        }
    }
    pub fn job() -> Result<Handle,String> {
        let handle=unsafe { CreateJobObjectW(std::ptr::null_mut(),std::ptr::null()) };
        if handle.is_null() {return Err(std::io::Error::last_os_error().to_string());}
        let handle=Handle(handle as usize);
        #[repr(C)]
        #[derive(Default)]
        struct Basic { times:[i64;2], flags:u32, minimum:usize, maximum:usize, active:u32, affinity:usize, priority:u32, scheduling:u32 }
        #[repr(C)]
        #[derive(Default)]
        struct Extended { basic:Basic, io:[u64;6], memory:[usize;4] }
        let mut info=Extended::default();info.basic.flags=0x2000;
        if unsafe {SetInformationJobObject(handle.raw(),9,&mut info as *mut _ as Raw,std::mem::size_of::<Extended>() as u32)}==0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(handle)
    }
    pub fn assign(job: &Handle, child: &std::process::Child) -> Result<(),String> {
        if unsafe { AssignProcessToJobObject(job.raw(),child.as_raw_handle()) } == 0 {Err(std::io::Error::last_os_error().to_string())} else {Ok(())}
    }
    pub fn terminate(job: &Handle) -> Result<(),String> {
        if unsafe { TerminateJobObject(job.raw(),1) } == 0 {Err(std::io::Error::last_os_error().to_string())} else {Ok(())}
    }
    pub fn watch_service(child: &std::process::Child, job: &Arc<Handle>) -> Result<(), String> {
        let process = child.as_handle().try_clone_to_owned().map_err(|error| error.to_string())?;
        // A strong job handle here would defeat KILL_ON_JOB_CLOSE on early return.
        let job = Arc::downgrade(job);
        std::thread::Builder::new().name("service-exit".into()).spawn(move || {
            if unsafe { WaitForSingleObject(process.as_raw_handle(), u32::MAX) } == 0 {
                if let Some(job) = job.upgrade() { let _ = terminate(&job); }
            }
        }).map_err(|error| error.to_string())?;
        Ok(())
    }
    pub fn resume(child: &std::process::Child) -> Result<(),String> {
        if unsafe { NtResumeProcess(child.as_raw_handle()) } < 0 {Err("无法恢复工作进程".into())} else {Ok(())}
    }
    pub fn suspended(command: &mut Command) {command.creation_flags(0x08000004);}
}
