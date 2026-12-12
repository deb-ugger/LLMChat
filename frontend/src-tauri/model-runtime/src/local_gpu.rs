//! The desktop process coordinates its own work by physical GPU UUID. A backend
//! request or ComfyUI worker holds a loopback connection for the life of its permit.
use std::{
    collections::{HashMap, VecDeque},
    fs::File,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};

pub const ENDPOINT_ENV: &str = "LLMCHAT_LOCAL_GPU";
const POLL: Duration = Duration::from_millis(50);
static WATCHED_LLAMA: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);

pub fn watch_llama_port(port: u16) {
    WATCHED_LLAMA.store(port, Ordering::Release);
}

fn watches_llama(port: u16) -> bool {
    port != 0 && WATCHED_LLAMA.load(Ordering::Acquire) == port
}

static BROKER: OnceLock<Arc<Broker>> = OnceLock::new();

struct Device {
    uuid: String,
    name: String,
    pci: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Work {
    Llm { port: u16, model: u64 },
    Comfy,
    Jasna,
    Maintenance,
}

impl Work {
    fn shares_device(self, active: Self) -> bool {
        matches!(self, Self::Llm { .. }) && self == active
    }
}

#[derive(Default)]
struct DeviceQueue {
    active: Vec<(u64, Work)>,
    waiting: VecDeque<u64>,
}

#[derive(Default)]
struct Gate {
    sequence: AtomicU64,
    devices: Mutex<HashMap<String, DeviceQueue>>,
}

struct Ticket {
    gate: Arc<Gate>,
    device: String,
    id: u64,
    work: Work,
}

impl Gate {
    fn enqueue(self: &Arc<Self>, device: &str, work: Work) -> Ticket {
        let id = self.sequence.fetch_add(1, Ordering::Relaxed);
        self.devices.lock().unwrap().entry(device.to_owned()).or_default().waiting.push_back(id);
        Ticket { gate: Arc::clone(self), device: device.to_owned(), id, work }
    }
}

impl Ticket {
    fn try_enter(&self) -> bool {
        let mut devices = self.gate.devices.lock().unwrap();
        let queue = devices.get_mut(&self.device).unwrap();
        // Later work from the current service cannot pass a waiting service.
        if queue.waiting.front() != Some(&self.id)
            || queue.active.iter().any(|(_, active)| !self.work.shares_device(*active))
        {
            return false;
        }
        queue.waiting.pop_front();
        queue.active.push((self.id, self.work));
        true
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        let mut devices = self.gate.devices.lock().unwrap();
        let queue = devices.get_mut(&self.device).unwrap();
        queue.waiting.retain(|id| *id != self.id);
        queue.active.retain(|(id, _)| *id != self.id);
        if queue.waiting.is_empty() && queue.active.is_empty() {
            devices.remove(&self.device);
        }
    }
}

/// Registered by the service adapter so GPU scheduling does not own its protocol.
pub type ReleaseModels = fn(u16, Instant, &dyn Fn() -> bool) -> Result<(), String>;

enum RuntimeDevice {
    Llama,
    Ollama { log: PathBuf, offset: u64, release: ReleaseModels },
    ConfirmedOllama { release_pending: bool, release: ReleaseModels },
}

struct Service {
    process: Arc<Process>,
    device: RuntimeDevice,
}

struct Broker {
    gate: Arc<Gate>,
    endpoint: String,
    device: Device,
    services: Mutex<HashMap<u16, Service>>,
}

impl Broker {
    fn bind(device: Device, key: String) -> io::Result<Arc<Self>> {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
        let endpoint = format!("{}:{key}", listener.local_addr()?.port());
        let broker = Arc::new(Self { gate: Arc::default(), endpoint, device, services: Mutex::default() });
        let host = Arc::clone(&broker);
        thread::Builder::new().name("local-gpu-broker".into()).spawn(move || {
            const MAX_CONNECTIONS: usize = 24;
            let mut workers = Vec::<thread::JoinHandle<()>>::new();
            for stream in listener.incoming().map_while(Result::ok) {
                workers.retain(|worker| !worker.is_finished());
                if workers.len() < MAX_CONNECTIONS {
                    let host = Arc::clone(&host);
                    let key = key.clone();
                    if let Ok(worker) = thread::Builder::new().name("local-gpu-client".into()).spawn(move || {
                        let _ = host.serve(stream, &key);
                    }) {
                        workers.push(worker);
                    }
                }
            }
        })?;
        Ok(broker)
    }

    fn serve(&self, mut stream: TcpStream, key: &str) -> io::Result<()> {
        stream.set_read_timeout(Some(Duration::from_secs(2)))?;
        let mut line = String::new();
        BufReader::new(&stream).take(128).read_line(&mut line)?;
        let Some(request) = line.strip_suffix('\n').and_then(|line| line.strip_prefix(key))
            .and_then(|line| line.strip_prefix(' ')) else { return Ok(()) };
        let work = if request == "comfy" {
            Work::Comfy
        } else if let Some((port, model)) = request.strip_prefix("llm ").and_then(|data| data.split_once(' ')) {
            let (Ok(port), Ok(model)) = (port.parse::<u16>(), model.parse::<u64>()) else { return Ok(()) };
            if !self.uses_device(port) && !watches_llama(port) {
                return stream.write_all(b"-");
            }
            Work::Llm { port, model }
        } else {
            return Ok(());
        };

        stream.set_read_timeout(Some(POLL))?;
        let ticket = self.gate.enqueue(&self.device.uuid, work);
        let mut byte = [0_u8; 1];
        while !ticket.try_enter() {
            match stream.peek(&mut byte) {
                Err(error) if matches!(error.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock) => {}
                _ => return Ok(()),
            }
        }
        match work {
            Work::Llm { port, .. } => {
                if let Some(Service { device: RuntimeDevice::ConfirmedOllama { release_pending, .. }, .. }) =
                    self.services.lock().unwrap().get_mut(&port)
                {
                    *release_pending = true;
                }
            }
            Work::Comfy => self.release_ollama_before_comfy(&mut stream)?,
            Work::Jasna | Work::Maintenance => {}
        }
        stream.write_all(b"+")?;
        stream.set_read_timeout(None)?;
        // Closing the connection drops a pending or active ticket, even when a
        // client process exits before it can explicitly release the permit.
        let _ = stream.read(&mut byte);
        Ok(())
    }

    fn release_ollama_before_comfy(&self, stream: &mut TcpStream) -> io::Result<()> {
        // A Comfy ticket is exclusive and already holds the device here. New
        // inference requests cannot reload an Ollama model before the handoff.
        let pending: Vec<_> = self.services.lock().unwrap().iter().filter_map(|(&port, service)| {
            let RuntimeDevice::ConfirmedOllama { release_pending: true, release } = &service.device else { return None };
            service.process.running().then(|| (port, Arc::clone(&service.process), *release))
        }).collect();
        if pending.is_empty() { return Ok(()); }
        stream.write_all(b"~")?;
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut failed = false;
        for (port, process, release) in pending {
            // A restart can reuse the port while a different service is unloading.
            let owned = || self.services.lock().unwrap().get(&port).is_some_and(|service| {
                Arc::ptr_eq(&service.process, &process) && process.running()
            });
            if release(port, deadline, &owned).is_err() {
                failed = true;
                continue;
            }
            if let Some(Service { device: RuntimeDevice::ConfirmedOllama { release_pending, .. }, .. }) =
                self.services.lock().unwrap().get_mut(&port).filter(|service| Arc::ptr_eq(&service.process, &process))
            {
                *release_pending = false;
            }
        }
        if failed { stream.write_all(b"!")?; }
        Ok(())
    }

    fn uses_device(&self, port: u16) -> bool {
        let mut services = self.services.lock().unwrap();
        let Some(service) = services.get_mut(&port) else { return false };
        if !service.process.running() {
            services.remove(&port);
            return false;
        }
        match &service.device {
            RuntimeDevice::Llama | RuntimeDevice::ConfirmedOllama { .. } => true,
            RuntimeDevice::Ollama { log, offset, release } => {
                let mut output = String::new();
                let read = File::open(log).and_then(|mut file| {
                    file.seek(SeekFrom::Start(*offset))?;
                    file.take(256 * 1024).read_to_string(&mut output)
                });
                let matches = read.is_ok() && ollama_device_matches(&output, &self.device);
                if matches { service.device = RuntimeDevice::ConfirmedOllama { release_pending: false, release: *release }; }
                matches
            }
        }
    }
}

pub fn start() -> Result<Option<String>, String> {
    let Some(device) = single_device() else { return Ok(None) };
    let broker = Broker::bind(device, session_key()?).map_err(|error| error.to_string())?;
    let endpoint = broker.endpoint.clone();
    BROKER.set(broker).map_err(|_| "GPU 调度已启动")?;
    Ok(Some(endpoint))
}

fn broker() -> Option<&'static Broker> {
    BROKER.get().map(Arc::as_ref)
}

pub fn with_llama_idle_maintenance(work: impl FnOnce() -> Result<bool, String>) -> Result<bool, String> {
    let Some(broker) = broker() else { return work(); };
    let ticket = broker.gate.enqueue(&broker.device.uuid, Work::Maintenance);
    if !ticket.try_enter() { return Ok(false); }
    work()
}

pub fn comfy_config() -> Option<(&'static str, &'static str)> {
    let broker = broker()?;
    Some((&broker.endpoint, &broker.device.name))
}

pub fn track_ollama(port: u16, pid: u32, log: PathBuf, offset: u64, release: ReleaseModels) {
    track(port, pid, RuntimeDevice::Ollama { log, offset, release });
}

pub fn track_llama(port: u16, pid: u32) {
    track(port, pid, RuntimeDevice::Llama);
}

fn track(port: u16, pid: u32, device: RuntimeDevice) {
    if let (Some(broker), Some(process)) = (broker(), Process::open(pid)) {
        let mut services = broker.services.lock().unwrap();
        services.retain(|_, service| service.process.running());
        services.insert(port, Service { process: Arc::new(process), device });
    }
}

pub fn llama_uses_device(program: &Path) -> bool {
    let Some(broker) = broker() else { return false };
    if ["LLAMA_ARG_DEVICE", "LLAMA_ARG_N_GPU_LAYERS", "LLAMA_ARG_GPU_LAYERS"]
        .iter().any(|key| std::env::var_os(key).is_some()) {
        return false;
    }
    probe(program, &["--list-devices"]).is_some_and(|output| llama_device_matches(&output, &broker.device))
}

pub fn jasna_uses_device(executable: &Path, device: &str) -> bool {
    broker().is_some()
        && matches!(device, "cuda" | "cuda:0")
        && std::env::var_os("CUDA_VISIBLE_DEVICES").is_none()
        && executable.parent().is_some_and(|root| root.join("torch/lib/torch_cuda.dll").is_file())
}

pub struct JasnaPermit {
    _ticket: Ticket,
}

pub fn acquire_jasna(cancelled: impl Fn() -> bool, waiting: impl FnOnce()) -> Result<JasnaPermit, String> {
    let broker = broker().ok_or("GPU 调度未启动")?;
    let ticket = broker.gate.enqueue(&broker.device.uuid, Work::Jasna);
    let mut waiting = Some(waiting);
    loop {
        if cancelled() { return Err("方案测试已取消".into()); }
        if ticket.try_enter() { return Ok(JasnaPermit { _ticket: ticket }); }
        if let Some(waiting) = waiting.take() { waiting(); }
        thread::sleep(POLL);
    }
}

fn single_device() -> Option<Device> {
    let program = PathBuf::from(std::env::var_os("SystemRoot")?).join("System32/nvidia-smi.exe");
    let output = probe(&program, &["--query-gpu=uuid,name,pci.bus_id,mig.mode.current", "--format=csv,noheader"])?;
    parse_single_device(&output)
}

fn normalized_pci(value: &str) -> &str {
    value.trim_start_matches('0')
}

fn parse_single_device(output: &str) -> Option<Device> {
    let mut rows = output.lines().filter(|row| !row.trim().is_empty());
    let mut fields = rows.next()?.splitn(4, ',').map(str::trim);
    let (uuid, name, pci, mig) = (fields.next()?, fields.next()?, fields.next()?, fields.next()?);
    if rows.next().is_some() || !uuid.starts_with("GPU-") || name.is_empty() || !pci.contains(':')
        || !matches!(mig, "Disabled" | "[N/A]") {
        return None;
    }
    Some(Device { uuid: uuid.to_owned(), name: name.to_owned(), pci: normalized_pci(pci).to_ascii_lowercase() })
}

fn ollama_device_matches(output: &str, device: &Device) -> bool {
    let compute = output.lines().filter(|line| line.contains("msg=\"inference compute\""));
    let mut cuda = false;
    for line in compute {
        let library = line.split_whitespace().find_map(|field| field.strip_prefix("library="));
        if matches!(library, Some("CPU" | "cpu")) { continue; }
        if !matches!(library, Some("CUDA" | "cuda")) { return false; }
        let matches = line.split_whitespace().any(|field| {
            field.strip_prefix("id=").is_some_and(|id| id == device.uuid)
                || field.strip_prefix("pci_id=").is_some_and(|pci| normalized_pci(pci).eq_ignore_ascii_case(&device.pci))
        });
        if !matches { return false; }
        cuda = true;
    }
    cuda
}

fn llama_device_matches(output: &str, device: &Device) -> bool {
    let Some((_, devices)) = output.split_once("Available devices:") else { return false };
    let mut found = false;
    for row in devices.lines().map(str::trim).filter(|row| !row.is_empty()) {
        let Some((backend, description)) = row.split_once(": ") else { return false };
        let Some((name, _)) = description.rsplit_once(" (") else { return false };
        if !(backend.starts_with("CUDA") || backend.starts_with("Vulkan")) || name != device.name {
            return false;
        }
        found = true;
    }
    found
}

fn probe(program: &Path, args: &[&str]) -> Option<String> {
    if !program.is_file() { return None; }
    let mut command = Command::new(program);
    command.args(args);
    let (output, timed_out) = crate::managed_process::ManagedProcess::capture(&mut command, Some(Duration::from_secs(3))).ok()?;
    if timed_out || !output.status.success() { return None; }
    String::from_utf8(output.stdout).ok()
}

#[cfg(windows)]
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

#[cfg(windows)]
struct Process(OwnedHandle);

#[cfg(windows)]
impl Process {
    fn open(pid: u32) -> Option<Self> {
        let process = unsafe { OpenProcess(0x0010_0000, 0, pid) }; // SYNCHRONIZE
        (!process.is_null()).then(|| Self(unsafe { OwnedHandle::from_raw_handle(process) }))
    }

    fn running(&self) -> bool {
        // WAIT_TIMEOUT means the process handle has not been signalled.
        unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) == 258 }
    }
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> std::os::windows::io::RawHandle;
    fn WaitForSingleObject(handle: std::os::windows::io::RawHandle, timeout: u32) -> u32;
}

#[cfg(not(windows))]
struct Process;
#[cfg(not(windows))]
impl Process {
    fn open(_pid: u32) -> Option<Self> { None }
    fn running(&self) -> bool { false }
}

#[cfg(windows)]
fn session_key() -> Result<String, String> {
    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptGenRandom(algorithm: *mut std::ffi::c_void, buffer: *mut u8, length: u32, flags: u32) -> i32;
    }
    let mut key = [0_u8; 16];
    let status = unsafe { BCryptGenRandom(std::ptr::null_mut(), key.as_mut_ptr(), key.len() as u32, 2) };
    if status != 0 { return Err(format!("无法生成 GPU 调度凭证（{status:#x}）")); }
    Ok(key.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(not(windows))]
fn session_key() -> Result<String, String> { Err("当前平台不支持本地 GPU 调度".into()) }

#[cfg(test)]
mod tests {
    use super::*;

    fn nvidia() -> Device {
        parse_single_device("GPU-123, NVIDIA GeForce RTX 4060 Ti, 00000000:01:00.0, [N/A]\n").unwrap()
    }

    #[test]
    fn same_service_can_overlap_but_cannot_pass_a_waiting_service() {
        let gate = Arc::new(Gate::default());
        let model = Work::Llm { port: 11434, model: 1 };
        let ollama = gate.enqueue("gpu-a", model);
        let concurrent = gate.enqueue("gpu-a", model);
        assert!(ollama.try_enter());
        assert!(concurrent.try_enter());
        let image = gate.enqueue("gpu-a", Work::Comfy);
        let other_model = gate.enqueue("gpu-a", Work::Llm { port: 11434, model: 2 });
        let later = gate.enqueue("gpu-a", model);
        let other_device = gate.enqueue("gpu-b", Work::Jasna);
        assert!(!later.try_enter());
        assert!(!image.try_enter());
        assert!(other_device.try_enter());
        drop(ollama);
        assert!(!image.try_enter());
        drop(concurrent);
        assert!(image.try_enter());
        assert!(!later.try_enter());
        drop(image);
        assert!(other_model.try_enter());
        assert!(!later.try_enter());
        drop(other_model);
        assert!(later.try_enter());
        drop(later);
        drop(other_device);
        assert!(gate.devices.lock().unwrap().is_empty());
    }

    #[test]
    fn device_identity_requires_matching_runtime_evidence() {
        let gpu = nvidia();
        assert!(ollama_device_matches("msg=\"inference compute\" id=0 library=CUDA pci_id=0000:01:00.0", &gpu));
        assert!(ollama_device_matches("msg=\"inference compute\" id=GPU-123 library=cuda", &gpu));
        assert!(!ollama_device_matches("msg=\"inference compute\" id=0 library=CPU", &gpu));
        assert!(!ollama_device_matches("msg=\"inference compute\" id=0 library=CUDA pci_id=0000:02:00.0", &gpu));
        assert!(llama_device_matches("Available devices:\n  Vulkan0: NVIDIA GeForce RTX 4060 Ti (16107 MiB)", &gpu));
        assert!(!llama_device_matches("Available devices:\n  Vulkan0: AMD Radeon (16107 MiB)", &gpu));
        assert!(parse_single_device("GPU-123, name, 0000:01:00.0, Enabled").is_none());
        assert!(parse_single_device("GPU-123, name, 0000:01:00.0, Disabled\nGPU-456, name, 0000:02:00.0, Disabled").is_none());
    }

    #[cfg(windows)]
    #[test]
    fn comfy_releases_gpu_weights_after_inference_and_only_once() {
        let ollama = TcpListener::bind("127.0.0.1:0").unwrap();
        let model_port = ollama.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            for (path, response) in [
                ("GET /api/ps", r#"{"error":"not ready"}"#),
                ("GET /api/ps", r#"{"models":[{"name":"gpu","size_vram":100},{"name":"cpu","size_vram":0}]}"#),
                ("POST /api/generate", r#"{"done":true}"#),
                ("GET /api/ps", r#"{"models":[{"name":"cpu","size_vram":0}]}"#),
            ] {
                let (mut stream, _) = ollama.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                let mut reader = BufReader::new(&stream);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert!(line.starts_with(&format!("{path} HTTP/")));
                let mut length = 0;
                loop {
                    line.clear();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" { break; }
                    if let Some(value) = line.strip_prefix("Content-Length: ") { length = value.trim().parse().unwrap(); }
                }
                if path.starts_with("POST") {
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
                    assert_eq!(value, serde_json::json!({"model": "gpu", "keep_alive": 0, "stream": false}));
                }
                write!(stream, "HTTP/1.0 200 OK\r\nContent-Length: {}\r\n\r\n{response}", response.len()).unwrap();
            }
        });
        let broker = Broker::bind(nvidia(), "testkey".into()).unwrap();
        let port = broker.endpoint.split_once(':').unwrap().0.parse::<u16>().unwrap();
        broker.services.lock().unwrap().insert(model_port, Service {
            process: Arc::new(Process::open(std::process::id()).unwrap()),
            device: RuntimeDevice::ConfirmedOllama { release_pending: false, release: crate::ollama_transport::release_gpu_models },
        });
        let connect = |request: &str| {
            let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            writeln!(socket, "testkey {request}").unwrap();
            socket
        };
        let mut answer = [0];
        let mut inference = connect(&format!("llm {model_port} 1"));
        inference.read_exact(&mut answer).unwrap();
        assert_eq!(&answer, b"+");
        let mut comfy = connect("comfy");
        comfy.set_read_timeout(Some(Duration::from_millis(150))).unwrap();
        assert!(matches!(comfy.peek(&mut answer).unwrap_err().kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock));
        drop(inference);
        comfy.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut failed = [0; 3];
        comfy.read_exact(&mut failed).unwrap();
        assert_eq!(&failed, b"~!+");
        drop(comfy);
        let mut comfy = connect("comfy");
        let mut handoff = [0, 0];
        comfy.read_exact(&mut handoff).unwrap();
        assert_eq!(&handoff, b"~+");
        server.join().unwrap();
        drop(comfy);
        connect("comfy").read_exact(&mut answer).unwrap();
        assert_eq!(&answer, b"+");
    }

    #[test]
    fn worker_socket_close_cancels_waiters_and_releases_active_work() {
        let broker = Broker::bind(nvidia(), "testkey".into()).unwrap();
        let port = broker.endpoint.split_once(':').unwrap().0.parse::<u16>().unwrap();
        let connect = |request| {
            let mut client = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port)).unwrap();
            client.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            writeln!(client, "testkey {request}").unwrap();
            client
        };
        let mut unknown = connect("llm 11434 1");
        let mut reply = [0];
        unknown.read_exact(&mut reply).unwrap();
        assert_eq!(&reply, b"-");

        #[cfg(windows)]
        broker.services.lock().unwrap().insert(11434, Service {
            process: Arc::new(Process::open(std::process::id()).unwrap()),
            device: RuntimeDevice::Llama,
        });
        #[cfg(windows)]
        let current = {
            let mut client = connect("llm 11434 1");
            client.read_exact(&mut reply).unwrap();
            assert_eq!(&reply, b"+");
            client
        };
        #[cfg(not(windows))]
        let current = {
            let ticket = broker.gate.enqueue(&broker.device.uuid, Work::Llm { port: 11434, model: 1 });
            assert!(ticket.try_enter());
            ticket
        };
        let cancelled = connect("comfy");
        let pending_count = || broker.gate.devices.lock().unwrap().get(&broker.device.uuid)
            .map_or(0, |queue| queue.waiting.len());
        let until = |check: &dyn Fn() -> bool| {
            let deadline = Instant::now() + Duration::from_secs(2);
            while !check() { assert!(Instant::now() < deadline); thread::sleep(POLL); }
        };
        until(&|| pending_count() == 1);
        let mut next = connect("comfy");
        until(&|| pending_count() == 2);
        drop(cancelled);
        until(&|| pending_count() == 1);
        drop(current);
        next.read_exact(&mut reply).unwrap();
        assert_eq!(&reply, b"+");
        let jasna = broker.gate.enqueue(&broker.device.uuid, Work::Jasna);
        assert!(!jasna.try_enter());
        drop(next);
        until(&|| jasna.try_enter());
    }
}
