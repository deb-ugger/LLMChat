//! A same-user, local-only, bounded named pipe. No HTTP listener or shell execution.
use serde_json::{json, Value};
pub const MAX_BYTES: usize = 8 * 1024 * 1024;

pub fn error(code: &str, message: &str) -> Value {
    json!({"version":1,"ok":false,"error":{"code":code,"message":message}})
}
pub fn validate(request: &Value) -> Result<(), Value> {
    if !request.is_object() { return Err(error("INVALID_REQUEST","请求须为JSON对象")); }
    if request["version"] != 1 { return Err(error("UNSUPPORTED_VERSION","只支持测试队列协议版本1")); }
    let operation=request["operation"].as_str().unwrap_or("");
    let formal=operation.starts_with("formal-")&&operation.len()<=64&&operation.bytes().all(|c|c.is_ascii_lowercase()||c==b'-');
    if !formal && !matches!(operation,"capabilities"|"status"|"validate"|"import"|"start-all"|"pause-all"|"start"|"stop"|"remove"|"results") {
        return Err(error("UNSUPPORTED_OPERATION","不支持的测试队列操作"));
    }
    Ok(())
}
pub fn pipe_name(root: &std::path::Path, sid: &str) -> String {
    let path=root.to_string_lossy().trim_end_matches(['\\','/']).replace('/',"\\").to_lowercase();
    let hash=path.as_bytes().iter().fold(14695981039346656037u64,|hash,byte|(hash^u64::from(*byte)).wrapping_mul(1099511628211));
    format!(r"\\.\pipe\LLMChat.TestQueue.v1.{sid}.{hash:016x}")
}

#[cfg(not(test))]
pub mod broker {
    use super::*;
    use std::{collections::HashMap,sync::{Arc,Mutex,atomic::{AtomicBool,AtomicU64,Ordering},mpsc},time::Duration};
    use tauri::{Emitter,Manager};
    pub struct QueueBroker {
        ready: AtomicBool,
        sequence: AtomicU64,
        pending: Mutex<HashMap<String,mpsc::SyncSender<Value>>>,
    }
    #[tauri::command]
    pub fn benchmark_queue_ready(window:tauri::WebviewWindow,state:tauri::State<'_,Arc<QueueBroker>>,ready:bool)->Result<(),String> {
        if window.label()!="main" {return Err("测试队列接口只接受主窗口".into());}
        state.ready.store(ready,Ordering::SeqCst);Ok(())
    }
    #[tauri::command]
    pub fn benchmark_queue_reply(window:tauri::WebviewWindow,state:tauri::State<'_,Arc<QueueBroker>>,id:String,reply:Value)->Result<(),String> {
        if window.label()!="main" {return Err("测试队列接口只接受主窗口".into());}
        if let Some(sender)=state.pending.lock().unwrap().remove(&id) {let _=sender.send(reply);}
        Ok(())
    }
    pub fn install(app:&tauri::AppHandle)->Result<(),String> {
        let state=Arc::new(QueueBroker{ready:AtomicBool::new(false),sequence:AtomicU64::new(0),pending:Mutex::new(HashMap::new())});
        app.manage(state.clone());
        #[cfg(windows)] {
            let sid=super::pipe::current_sid().map_err(|e|e.to_string())?;
            let exe=std::env::current_exe().map_err(|e|e.to_string())?;
            let name=pipe_name(exe.parent().ok_or("无法确定软件目录")?,&sid);
            let app=app.clone();
            std::thread::spawn(move||{
                let handle=move|request:Value|{
                    if let Err(reply)=validate(&request){return reply;}
                    if !state.ready.load(Ordering::SeqCst){return error("APP_STARTING","应用前端尚未就绪，请稍后重试");}
                    let id=format!("{}-{}",std::process::id(),state.sequence.fetch_add(1,Ordering::Relaxed));
                    let (send,receive)=mpsc::sync_channel(1);
                    state.pending.lock().unwrap().insert(id.clone(),send);
                    if app.emit_to("main","benchmark-queue-request",json!({"id":id,"request":request})).is_err() {
                        state.pending.lock().unwrap().remove(&id);
                        return error("APP_UNAVAILABLE","无法连接应用主窗口");
                    }
                    let reply=receive.recv_timeout(Duration::from_secs(30)).unwrap_or_else(|_|error("REQUEST_PENDING","操作尚未返回，请保留requestId查询状态或重试同一请求"));
                    state.pending.lock().unwrap().remove(&id);
                    reply
                };
                let log_failure = |cause: std::io::Error| {
                    let _ = crate::runtime_log("benchmark-queue-ipc", &cause.to_string());
                };
                if let Err(cause) = super::pipe::serve(&name, handle, log_failure) {
                    log_failure(cause);
                }
            });
        }
        Ok(())
    }
}
#[cfg(not(test))]
pub use broker::install;

#[cfg(windows)]
pub mod pipe {
    use super::*;
    use std::{ffi::c_void,io,sync::Arc,thread,time::{Duration,Instant}};
    type Handle=*mut c_void;
    const PIPE_INSTANCES: u32 = 4;
    #[repr(C)] struct SecurityAttributes {length:u32,descriptor:*mut c_void,inherit:i32}
    #[repr(C)] struct SidAndAttributes {sid:*mut c_void,attributes:u32}
    #[link(name="kernel32")]
    extern "system" {
        fn GetCurrentProcess()->Handle;
        fn CloseHandle(handle:Handle)->i32;
        fn LocalFree(memory:*mut c_void)->*mut c_void;
        fn CreateNamedPipeW(name:*const u16,open:u32,mode:u32,instances:u32,out_size:u32,in_size:u32,timeout:u32,security:*const SecurityAttributes)->Handle;
        fn ConnectNamedPipe(pipe:Handle,overlapped:*mut c_void)->i32;
        fn SetNamedPipeHandleState(pipe:Handle,mode:*const u32,count:*const u32,timeout:*const u32)->i32;
        fn DisconnectNamedPipe(pipe:Handle)->i32;
        fn ReadFile(handle:Handle,buffer:*mut c_void,length:u32,read:*mut u32,overlapped:*mut c_void)->i32;
        fn WriteFile(handle:Handle,buffer:*const c_void,length:u32,written:*mut u32,overlapped:*mut c_void)->i32;
    }
    #[link(name="advapi32")]
    extern "system" {
        fn OpenProcessToken(process:Handle,access:u32,token:*mut Handle)->i32;
        fn GetTokenInformation(token:Handle,class:u32,data:*mut c_void,length:u32,needed:*mut u32)->i32;
        fn ConvertSidToStringSidW(sid:*mut c_void,text:*mut *mut u16)->i32;
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(text:*const u16,revision:u32,descriptor:*mut *mut c_void,size:*mut u32)->i32;
    }
    struct OwnedHandle(Handle);
    // A Win32 HANDLE belongs to the process, and this wrapper transfers its unique owner.
    unsafe impl Send for OwnedHandle {}
    impl Drop for OwnedHandle {fn drop(&mut self){unsafe{CloseHandle(self.0);}}}
    struct LocalMemory(*mut c_void);
    impl Drop for LocalMemory {fn drop(&mut self){unsafe{LocalFree(self.0);}}}
    fn wide(value:&str)->Vec<u16>{value.encode_utf16().chain(Some(0)).collect()}
    pub fn current_sid()->io::Result<String> {
        unsafe {
            let mut token=std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(),8,&mut token)==0{return Err(io::Error::last_os_error());}
            let token=OwnedHandle(token);let mut needed=0;
            GetTokenInformation(token.0,1,std::ptr::null_mut(),0,&mut needed);
            if needed==0{return Err(io::Error::last_os_error());}
            // A usize buffer keeps TOKEN_USER and the embedded SID pointer aligned.
            let mut data=vec![0usize;(needed as usize).div_ceil(std::mem::size_of::<usize>())];
            if GetTokenInformation(token.0,1,data.as_mut_ptr().cast(),needed,&mut needed)==0{return Err(io::Error::last_os_error());}
            let sid=(*(data.as_ptr().cast::<SidAndAttributes>())).sid;
            let mut text=std::ptr::null_mut();
            if ConvertSidToStringSidW(sid,&mut text)==0{return Err(io::Error::last_os_error());}
            let _memory=LocalMemory(text.cast());let mut length=0;
            while *text.add(length)!=0{length+=1;}
            Ok(String::from_utf16_lossy(std::slice::from_raw_parts(text,length)))
        }
    }
    pub fn security_sddl(sid:&str)->String{format!("D:P(A;;GA;;;{sid})")}
    fn transfer(handle:Handle,bytes:&mut [u8],write:bool,deadline:Instant)->io::Result<()> {
        let mut offset=0;
        while offset<bytes.len() {
            if Instant::now()>deadline{return Err(io::Error::new(io::ErrorKind::TimedOut,"命名管道读写超时"));}
            let mut count=0;
            let ok=unsafe {if write{WriteFile(handle,bytes[offset..].as_ptr().cast(),(bytes.len()-offset) as u32,&mut count,std::ptr::null_mut())}
                else{ReadFile(handle,bytes[offset..].as_mut_ptr().cast(),(bytes.len()-offset) as u32,&mut count,std::ptr::null_mut())}};
            if ok!=0&&count>0{offset+=count as usize;continue;}
            let cause=io::Error::last_os_error();
            if ok!=0||matches!(cause.raw_os_error(),Some(232|231|536)){thread::sleep(Duration::from_millis(5));continue;}
            return Err(cause);
        }
        Ok(())
    }
    fn receive(handle:Handle)->io::Result<Value> {
        let deadline=Instant::now()+Duration::from_secs(10);
        let mut header=[0u8;4];transfer(handle,&mut header,false,deadline)?;
        let length=u32::from_le_bytes(header) as usize;
        if length==0||length>MAX_BYTES{return Err(io::Error::new(io::ErrorKind::InvalidData,"请求不能超过8MiB"));}
        let mut body=vec![0;length];transfer(handle,&mut body,false,deadline)?;
        serde_json::from_slice(&body).map_err(|e|io::Error::new(io::ErrorKind::InvalidData,e))
    }
    fn send(handle:Handle,reply:Value)->io::Result<()> {
        let mut body=serde_json::to_vec(&reply)?;
        if body.len()>MAX_BYTES{body=serde_json::to_vec(&error("OUTPUT_TOO_LARGE","结果超过8MiB，请按单个任务读取"))?;}
        let deadline=Instant::now()+Duration::from_secs(10);
        transfer(handle,&mut (body.len() as u32).to_le_bytes(),true,deadline)?;
        transfer(handle,&mut body,true,deadline)?;
        // Disconnecting before the client drains the response discards buffered bytes.
        // A one-byte ACK bounds the wait without an unbounded FlushFileBuffers call.
        let _=transfer(handle,&mut [0u8;1],false,Instant::now()+Duration::from_secs(2));
        Ok(())
    }
    pub fn serve(
        name: &str,
        handler: impl Fn(Value) -> Value + Send + Sync + 'static,
        on_worker_error: impl Fn(io::Error) + Send + Sync + 'static,
    ) -> io::Result<()> {
        let sid=current_sid()?;
        let mut descriptor=std::ptr::null_mut();
        unsafe {
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(wide(&security_sddl(&sid)).as_ptr(),1,&mut descriptor,std::ptr::null_mut())==0 {
                return Err(io::Error::last_os_error());
            }
        }
        let _descriptor=LocalMemory(descriptor);
        let security=SecurityAttributes{length:std::mem::size_of::<SecurityAttributes>() as u32,descriptor,inherit:0};
        let name = wide(name);
        // Claim the endpoint before creating the remaining instances. Each instance
        // blocks while listening and switches to nonblocking I/O for bounded transfers.
        let mut instances = Vec::with_capacity(PIPE_INSTANCES as usize);
        for index in 0..PIPE_INSTANCES {
            let mode = 3 | if index == 0 { 0x00080000 } else { 0 }; // DUPLEX, FIRST_PIPE_INSTANCE
            let handle = unsafe { CreateNamedPipeW(name.as_ptr(), mode, 8, PIPE_INSTANCES, 65536, 65536, 0, &security) };
            if handle as isize == -1 { return Err(io::Error::last_os_error()); }
            instances.push(OwnedHandle(handle));
        }
        let handler = Arc::new(handler);
        let on_worker_error = Arc::new(on_worker_error);
        for instance in instances {
            let handler = Arc::clone(&handler);
            let on_worker_error = Arc::clone(&on_worker_error);
            thread::Builder::new().name("benchmark-queue-pipe".into()).spawn(move || {
                if let Err(cause) = serve_instance(instance, handler.as_ref()) {
                    on_worker_error(cause);
                }
            })?;
        }
        Ok(())
    }

    fn serve_instance(handle: OwnedHandle, handler: &impl Fn(Value) -> Value) -> io::Result<()> {
        loop {
            let connected=unsafe{ConnectNamedPipe(handle.0,std::ptr::null_mut())}!=0;
            let cause=io::Error::last_os_error();
            if !connected&&cause.raw_os_error()!=Some(535){
                if cause.raw_os_error()==Some(232){unsafe{DisconnectNamedPipe(handle.0);}continue;}
                return Err(cause);
            }
            if unsafe{SetNamedPipeHandleState(handle.0,&1,std::ptr::null(),std::ptr::null())}==0{return Err(io::Error::last_os_error());}
            let reply=match receive(handle.0){
                Ok(request)=>match validate(&request){Ok(())=>handler(request),Err(reply)=>reply},
                Err(cause)=>error("INVALID_REQUEST",&cause.to_string()),
            };
            let _=send(handle.0,reply);
            unsafe{DisconnectNamedPipe(handle.0);}
            if unsafe{SetNamedPipeHandleState(handle.0,&0,std::ptr::null(),std::ptr::null())}==0{return Err(io::Error::last_os_error());}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn only_known_operations_and_versions() {
        assert!(validate(&json!({"version":1,"operation":"status"})).is_ok());
        assert_eq!(validate(&json!({"version":2,"operation":"status"})).unwrap_err()["error"]["code"],"UNSUPPORTED_VERSION");
        for operation in ["exec","read-file","write-file"]{assert!(validate(&json!({"version":1,"operation":operation})).is_err());}
    }
    #[test] fn endpoint_is_scoped_to_install_and_user() {
        assert_eq!(pipe_name(std::path::Path::new(r"C:\App"),"user"),pipe_name(std::path::Path::new("c:/app/"),"user"));
        assert_ne!(pipe_name(std::path::Path::new(r"C:\Other"),"user"),pipe_name(std::path::Path::new(r"C:\App"),"user"));
        assert_ne!(pipe_name(std::path::Path::new(r"C:\App"),"other"),pipe_name(std::path::Path::new(r"C:\App"),"user"));
        #[cfg(windows)] assert_eq!(pipe::security_sddl("S-1-test"),"D:P(A;;GA;;;S-1-test)");
    }
}
