//! The System One commands the webview calls: read the snapshot, save the settings, Restart,
//! and save, check or remove the Jev key. No reply ever carries the key.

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

/// Saves the System One settings, with `command`, `port` and `models` as typed in their fields
/// and `choice` as the radio group's position name, and hands them to the connection. A value its
/// field's parser refuses is refused with that parser's message, and nothing is stored.
#[tauri::command]
pub fn system_one_save_settings(
    system_one: State<'_, SystemOne>,
    run_local_laya: bool,
    command: String,
    port: String,
    models: String,
    choice: String,
) -> Result<(), String> {
    let command = settings::parse_laya_command(&command)?;
    let port = settings::parse_laya_port(&port)?;
    let models = settings::parse_laya_models(&models)?;
    let choice = settings::parse_choice(&choice)?;
    system_one.save(Config { run_local_laya, port, command, models, choice })
}

/// Restart: starts the local Laya fresh with the restart count reset, after Quay gave up or at
/// any time. A server Quay started is killed first; an adopted one is never stopped.
#[tauri::command]
pub fn system_one_restart(system_one: State<'_, SystemOne>) {
    system_one.restart()
}

/// Saves the Jev key typed in the write-only key field. A malformed key is refused with a
/// message and never stored or sent; a well-formed one goes to Windows Credential Manager and,
/// unless the choice is local only, is checked once. The reply never carries the key.
#[tauri::command]
pub fn system_one_save_key(system_one: State<'_, SystemOne>, key: String) -> Result<(), String> {
    system_one.save_key(&key)
}

/// Checks the stored Jev key again ("Check now"). Under local only it does nothing.
#[tauri::command]
pub fn system_one_check_key(system_one: State<'_, SystemOne>) {
    system_one.check_key()
}

/// Deletes the stored Jev key from Windows Credential Manager ("Remove key").
#[tauri::command]
pub fn system_one_remove_key(system_one: State<'_, SystemOne>) -> Result<(), String> {
    system_one.remove_key()
}
