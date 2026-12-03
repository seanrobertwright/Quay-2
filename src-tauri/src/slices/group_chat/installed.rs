//! Which seat CLIs are installed, for the New Group chat dialog: a CLI is installed when its program
//! is in a folder on Quay's `PATH`, where a seat run, started by the program's bare name, looks for
//! it. Sign-in is not checked: a seat on a signed-out CLI fails its turn. A CLI can also be off in
//! the dialog's folder, with the reason the room manager would refuse the room for.

use std::ffi::OsStr;
use std::path::Path;

use serde::Serialize;

use super::adapters::{antigravity, Cli, RunInput};

/// One CLI a seat can run on, as the dialog lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatCliInfo {
    pub id: &'static str,
    pub installed: bool,
    /// Why a seat on it can't run in the dialog's folder, as the dialog shows it, or None.
    pub off_reason: Option<String>,
}

/// Every CLI a seat can run on, and whether its program is in a folder on `path`.
pub fn seat_clis_on(path: Option<&OsStr>) -> Vec<SeatCliInfo> {
    let dirs: Vec<std::path::PathBuf> = path.map(|path| std::env::split_paths(path).collect()).unwrap_or_default();
    Cli::ALL
        .into_iter()
        .map(|cli| {
            let file = program_file(program_of(cli));
            SeatCliInfo { id: cli.adapter().id, installed: dirs.iter().any(|dir| dir.join(&file).is_file()), off_reason: None }
        })
        .collect()
}

/// `seat_clis_on`, with each CLI that can't run a seat in `folder` off and the reason. Only
/// Antigravity is ever off this way: in a project with workspace hooks or custom agents.
pub fn seat_clis_in(path: Option<&OsStr>, folder: Option<&Path>) -> Vec<SeatCliInfo> {
    let mut clis = seat_clis_on(path);
    if let Some(folder) = folder {
        for info in clis.iter_mut().filter(|info| info.id == antigravity::ADAPTER.id) {
            info.off_reason = antigravity::project_off_reason(folder);
        }
    }
    clis
}

/// The program a run of `cli` starts, by its bare name.
fn program_of(cli: Cli) -> &'static str {
    let input = RunInput { prompt: "", resume: None, windows_sandbox: None, launch_dir: std::path::Path::new(""), launch_files: &[] };
    (cli.adapter().command)(&input).program
}

/// The file name a program started by its bare name has on this system.
fn program_file(program: &str) -> String {
    if cfg!(windows) {
        format!("{program}.exe")
    } else {
        program.to_string()
    }
}

/// Every CLI a seat can run on, whether it is installed, and why it is off in `folder`, the
/// dialog's folder, in the order the dialog lists them. An empty folder is no folder.
#[tauri::command]
pub fn group_chat_seat_clis(folder: Option<String>) -> Vec<SeatCliInfo> {
    let folder = folder.filter(|folder| !folder.trim().is_empty());
    seat_clis_in(std::env::var_os("PATH").as_deref(), folder.as_deref().map(Path::new))
}

#[cfg(test)]
#[path = "installed_tests.rs"]
mod tests;
