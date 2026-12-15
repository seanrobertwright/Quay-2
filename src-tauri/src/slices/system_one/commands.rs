//! The System One commands the webview calls: read the snapshot, and save the Local Laya settings.

use tauri::State;

use super::core::{Config, Snapshot};
use super::driver::SystemOne;
use crate::slices::workspace::settings;

/// The event the webview hears each time the snapshot changes.
pub const SYSTEM_ONE_CHANGED_EVENT: &str = "system-one-changed";

/// The System One snapshot as it stands.
#[tauri::command]
pub fn system_one_snapshot(system_one: State<'_, SystemOne>) -> Snapshot {
    system_one.snapshot()
}

/// Saves the Local Laya settings, with `port` as typed in the Port field, and hands them to the
/// connection. A port that isn't a whole number from 1 to 65535 is refused with a message and
/// never stored.
#[tauri::command]
pub fn system_one_save_settings(system_one: State<'_, SystemOne>, run_local_laya: bool, port: String) -> Result<(), String> {
    let port = settings::parse_laya_port(&port)?;
    system_one.save(Config { run_local_laya, port })
}
