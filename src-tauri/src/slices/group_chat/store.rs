//! The room store: one folder per room under the storage folder, named by the room's id, holding
//! the room's state file and its transcript, and the transcript as Markdown once it is asked for.

use std::io::Write;
use std::path::{Path, PathBuf};

use super::room::{Entry, RoomId, RoomState};
use crate::atomic_file::write_atomic;

/// The room's state, replaced whole after every change.
pub const STATE_FILE: &str = "state.json";
/// The room's transcript, one JSON entry per line, which grows as each entry arrives.
pub const TRANSCRIPT_FILE: &str = "transcript.jsonl";
/// The room's transcript as Markdown, written only when asked for, for a handoff to point a
/// fresh terminal at.
pub const TRANSCRIPT_MARKDOWN_FILE: &str = "transcript.md";

pub struct RoomStore {
    root: PathBuf,
}

impl RoomStore {
    /// A store whose rooms are folders in `root`.
    pub fn new(root: PathBuf) -> Self {
        RoomStore { root }
    }

    /// The room's folder. A `RoomId` is only ever a UUID, so this is always a child of the root.
    pub fn room_dir(&self, id: &RoomId) -> PathBuf {
        self.root.join(id.to_string())
    }

    /// Makes the room's folder.
    pub fn create(&self, id: &RoomId) -> Result<(), String> {
        std::fs::create_dir_all(self.room_dir(id))
            .map_err(|e| format!("The room's folder couldn't be made in {}: {e}", self.root.display()))
    }

    /// Writes the room's state to a temporary file beside its state file and renames it over it.
    pub fn save_state(&self, state: &RoomState) -> Result<(), String> {
        let body = serde_json::to_vec_pretty(state).map_err(|e| format!("The room's state couldn't be written: {e}"))?;
        write_atomic(&self.room_dir(&state.id).join(STATE_FILE), &body)
            .map_err(|e| format!("The room's state couldn't be saved: {e}"))
    }

    /// Adds `entry` to the end of the room's transcript.
    pub fn append(&self, id: &RoomId, entry: &Entry) -> Result<(), String> {
        let mut line = serde_json::to_vec(entry).map_err(|e| format!("A transcript entry couldn't be written: {e}"))?;
        line.push(b'\n');
        append_to(&self.room_dir(id).join(TRANSCRIPT_FILE), &line)
            .map_err(|e| format!("The room's transcript couldn't be saved: {e}"))
    }
}

fn append_to(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_data()
}
