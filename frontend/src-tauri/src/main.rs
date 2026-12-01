#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    llmchat_lib::run_with_context(|| tauri::generate_context!())
}
