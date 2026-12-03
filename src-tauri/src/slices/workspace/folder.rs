//! The project folder path the frontend sends: parsed before a workspace command saves it.

use std::path::Path;

use serde::Serialize;

/// Whether a saved project's folder can be used now, by `parse_project_folder`'s rules. Worked out
/// each time the projects are listed and never saved, so a project whose drive comes back is `Ok`
/// again on the next listing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderState {
    /// The full path of a folder that exists.
    Ok,
    /// A full path with no folder there now, or one Quay can't read, such as a folder on a drive
    /// that is offline.
    Missing,
    /// An empty, whitespace-only or relative path. It can never work.
    Invalid,
}

/// Why `parse_project_folder` refused a path: the message it shows, and what that makes the
/// folder's state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderRefusal {
    pub state: FolderState,
    pub message: String,
}

impl From<FolderRefusal> for String {
    fn from(refusal: FolderRefusal) -> String {
        refusal.message
    }
}

/// Whether the project folder at `path` can be used now.
pub fn folder_state(path: &str) -> FolderState {
    match parse_project_folder(path) {
        Ok(_) => FolderState::Ok,
        Err(refusal) => refusal.state,
    }
}

/// How many characters of a refused path a message quotes: as many as a Windows path usually
/// has (MAX_PATH), so a real path shows whole and only a runaway value is cut.
const SHOWN_CHARS: usize = 260;

/// Reads a project folder path as the frontend sends it, and returns it unchanged when it is the
/// full path of a folder that exists. Refuses an empty or whitespace-only path, a relative path, a
/// path to nothing, a path to something that is not a folder and a path it cannot read, each with
/// a message that quotes the path, cut to its first `SHOWN_CHARS` characters, and the
/// `FolderState` the refusal makes the folder: `Invalid` for an empty or relative path, `Missing`
/// for the rest.
pub fn parse_project_folder(path: &str) -> Result<&str, FolderRefusal> {
    let refuse = |state, message| Err(FolderRefusal { state, message });
    if path.trim().is_empty() {
        return refuse(FolderState::Invalid, format!("The project folder path is empty: {}.", shown(path)));
    }
    if !Path::new(path).is_absolute() {
        return refuse(
            FolderState::Invalid,
            format!("The project folder path is relative: {}. Give the full path, from the drive.", shown(path)),
        );
    }
    match std::fs::metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            refuse(FolderState::Missing, format!("There is no folder at {}.", shown(path)))
        }
        Err(e) => refuse(FolderState::Missing, format!("Couldn't read the project folder {}: {}", shown(path), e)),
        Ok(found) if !found.is_dir() => refuse(FolderState::Missing, format!("{} is not a folder.", shown(path))),
        Ok(_) => Ok(path),
    }
}

/// `path` in quotes, cut to its first characters when it is long.
fn shown(path: &str) -> String {
    let mut chars = path.chars();
    let head: String = chars.by_ref().take(SHOWN_CHARS).collect();
    if chars.next().is_some() {
        format!("\"{head}...\"")
    } else {
        format!("\"{head}\"")
    }
}
