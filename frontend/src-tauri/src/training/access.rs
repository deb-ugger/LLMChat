//! Keep the existing machine-local training semaphore compatible across
//! application versions. Unlike a Windows mutex, a semaphore can be handed
//! from the Tauri command to the worker thread that finishes the run.
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateSemaphoreW(attributes: RawHandle, initial: i32, maximum: i32, name: *const u16) -> RawHandle;
    fn WaitForSingleObject(handle: RawHandle, milliseconds: u32) -> u32;
    fn ReleaseSemaphore(handle: RawHandle, count: i32, previous: *mut i32) -> i32;
}

pub(super) struct Exclusive(OwnedHandle);

impl Drop for Exclusive {
    fn drop(&mut self) {
        unsafe { ReleaseSemaphore(self.0.as_raw_handle(), 1, std::ptr::null_mut()); }
    }
}

fn acquire(name: &str) -> Result<Exclusive, String> {
    let name: Vec<_> = name.encode_utf16().chain([0]).collect();
    let raw = unsafe { CreateSemaphoreW(std::ptr::null_mut(), 1, 1, name.as_ptr()) };
    if raw.is_null() { return Err(std::io::Error::last_os_error().to_string()); }
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    match unsafe { WaitForSingleObject(handle.as_raw_handle(), 0) } {
        0 => Ok(Exclusive(handle)),
        0x102 => Err("已有训练任务正在运行".into()),
        _ => Err(std::io::Error::last_os_error().to_string()),
    }
}

pub(super) fn exclusive() -> Result<Exclusive, String> {
    acquire(r"Local\LLMChatTrainingEnvironment_v1")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_release_allows_the_next_operation() {
        let name = format!(r"Local\LLMChatTrainingTest_{}", std::process::id());
        let first = acquire(&name).unwrap();
        assert!(acquire(&name).is_err());
        std::thread::spawn(move || drop(first)).join().unwrap();
        let _second = acquire(&name).unwrap();
    }
}
