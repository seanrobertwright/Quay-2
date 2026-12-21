//! The Usage data section of Settings: feature tracking's on/off setting, Export and Reveal. The
//! feature-tracking template puts these three in a native menu, and Quay has none, so they are
//! commands here instead. None of them takes a path: Export's comes only from the save dialog,
//! opened here in the backend, and Reveal shows tracking's own log folder.

use std::sync::Arc;

use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::feature_tracking::clock::now_ms;
use crate::feature_tracking::controls::{export_file_name, reveal_target, write_export};
use crate::feature_tracking::{Tracking, TrackingSetting};

/// This run's tracking, absent when it couldn't start.
fn tracking(app: &AppHandle) -> Result<State<'_, Tracking>, String> {
    app.try_state::<Tracking>().ok_or_else(|| "Feature tracking didn't start this run; Quay's log says why.".to_string())
}

/// Whether feature tracking is on.
#[tauri::command]
pub fn usage_data_enabled(setting: State<'_, Arc<TrackingSetting>>) -> bool {
    setting.enabled()
}

/// Turns feature tracking on or off and saves the choice. It holds for this run even when the
/// save fails, and the error says why it wasn't saved.
#[tauri::command]
pub fn usage_data_set_enabled(on: bool, setting: State<'_, Arc<TrackingSetting>>) -> Result<(), String> {
    setting.set_enabled(on)
}

/// Writes every run file, including the current run so far, as one zip where the operator picks
/// in the save dialog. A copy: nothing is moved or removed. Answers the path written, or none
/// when the operator cancels.
#[tauri::command]
pub async fn usage_data_export(window: tauri::Window, app: AppHandle) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        let picked = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Export usage data")
            .set_file_name(export_file_name(now_ms()))
            .add_filter("Zip", &["zip"])
            .blocking_save_file();
        let Some(picked) = picked else { return Ok(None) };
        let path = picked.into_path().map_err(|e| format!("The save dialog chose a place Quay can't write to: {e}"))?;
        write_export(tracking(&app)?.inner(), &path)?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|e| format!("Usage data couldn't be exported: {e}"))?
}

/// Shows tracking's log folder in Explorer, with the run file being written selected when there is
/// one.
#[tauri::command]
pub async fn usage_data_reveal(app: AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let path = reveal_target(tracking(&app)?.inner())?;
        tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| format!("Could not show {}: {e}", path.display()))
    })
    .await
    .map_err(|e| format!("Usage data couldn't be shown: {e}"))?
}
