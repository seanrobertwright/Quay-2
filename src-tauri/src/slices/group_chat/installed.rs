//! Which seat CLIs are installed, for the New Group chat dialog: a CLI is installed when its program
//! is in a folder on Quay's `PATH`, where a seat run, started by the program's bare name, looks for
//! it. Sign-in is not checked: a seat on a signed-out CLI fails its turn.

use std::ffi::OsStr;

use serde::Serialize;

use super::adapters::{Cli, RunInput};

/// One CLI a seat can run on, as the dialog lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatCliInfo {
    pub id: &'static str,
    pub installed: bool,
}

/// Every CLI a seat can run on, and whether its program is in a folder on `path`.
pub fn seat_clis_on(path: Option<&OsStr>) -> Vec<SeatCliInfo> {
    let dirs: Vec<std::path::PathBuf> = path.map(|path| std::env::split_paths(path).collect()).unwrap_or_default();
    Cli::ALL
        .into_iter()
        .map(|cli| {
            let file = program_file(program_of(cli));
            SeatCliInfo { id: cli.adapter().id, installed: dirs.iter().any(|dir| dir.join(&file).is_file()) }
        })
        .collect()
}

/// The program a run of `cli` starts, by its bare name.
fn program_of(cli: Cli) -> &'static str {
    let input = RunInput { prompt: "", resume: None, windows_sandbox: None, launch_dir: std::path::Path::new(""), instructions: None };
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

/// Every CLI a seat can run on, and whether it is installed, in the order the dialog lists them.
#[tauri::command]
pub fn group_chat_seat_clis() -> Vec<SeatCliInfo> {
    seat_clis_on(std::env::var_os("PATH").as_deref())
}

#[cfg(test)]
#[path = "installed_tests.rs"]
mod tests;
