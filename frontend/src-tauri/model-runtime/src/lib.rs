//! Local inference and process control, independent of Tauri and WebView state.
pub mod idle;
pub mod llama_catalog;
pub mod llama_transport;
pub mod local_gpu;
pub mod managed_process;
pub mod ollama_transport;
