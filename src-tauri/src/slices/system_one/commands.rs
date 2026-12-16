//! The System One commands the webview calls: read the snapshot, and save the Local Laya settings.

use tauri::State;

use super::core::{Config, Snapshot};
use super::driver::SystemOne;
use super::settings;

/// The event the webview hears each time the snapshot changes.
pub const SYSTEM_ONE_CHANGED_EVENT: &str = "system-one-changed";

/// The System One snapshot as it stands.
#[tauri::command]
pub fn system_one_snapshot(system_one: State<'_, SystemOne>) -> Snapshot {
    system_one.snapshot()
}

/// Saves the Local Laya settings, with `command`, `port` and `models` as typed in their fields,
/// and hands them to the connection. A value its field's parser refuses is refused with that
/// parser's message, and nothing is stored.
#[tauri::command]
pub fn system_one_save_settings(
    system_one: State<'_, SystemOne>,
    run_local_laya: bool,
    command: String,
    port: String,
    models: String,
) -> Result<(), String> {
    let command = settings::parse_laya_command(&command)?;
    let port = settings::parse_laya_port(&port)?;
    let models = settings::parse_laya_models(&models)?;
    system_one.save(Config { run_local_laya, port, command, models })
}
