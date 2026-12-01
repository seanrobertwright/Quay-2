//! The room store: one folder per room under the storage folder, named by the room's id, holding
//! the room's state file and its transcript, and the transcript as Markdown once it is asked for. Each
//! room is loaded on its own, so a room that can't be read never stops another loading.

use std::io::Write;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::room::{Entry, RoomId, RoomState, RoomView};
use crate::atomic_file::write_atomic;

/// The room's state, replaced whole after every change.
pub const STATE_FILE: &str = "state.json";
/// The room's transcript, one JSON entry per line, which grows as each entry arrives.
pub const TRANSCRIPT_FILE: &str = "transcript.jsonl";
/// The room's transcript as Markdown, written only when asked for, for a handoff to point a
/// fresh terminal at.
pub const TRANSCRIPT_MARKDOWN_FILE: &str = "transcript.md";

/// The version of the state file this Quay writes. A state file of a later version was written by
/// a newer Quay, and this one doesn't read it.
pub const STATE_VERSION: u64 = 1;

/// A room whose folder is in the store but that couldn't be read: its state file is damaged or
/// missing, or a newer Quay wrote it. It isn't live, and it never stops another room loading.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadableRoom {
    pub id: RoomId,
    /// The room's folder in the store.
    pub folder: PathBuf,
    /// The folder the room belonged to, when its state file still names one; none when it can't
    /// be told.
    pub project_folder: Option<String>,
    /// Why it couldn't be read.
    pub reason: String,
}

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
        let written = |e: serde_json::Error| format!("The room's state couldn't be written: {e}");
        let mut value = serde_json::to_value(state).map_err(written)?;
        if let Some(fields) = value.as_object_mut() {
            fields.insert("version".to_string(), STATE_VERSION.into());
        }
        let body = serde_json::to_vec_pretty(&value).map_err(written)?;
        write_atomic(&self.room_dir(&state.id).join(STATE_FILE), &body)
            .map_err(|e| format!("The room's state couldn't be saved: {e}"))
    }

    /// Removes the room's folder and everything in it. A folder already gone is no error. Only the
    /// room's own folder is removed, never a CLI's session files.
    pub fn remove(&self, id: &RoomId) -> Result<(), String> {
        match std::fs::remove_dir_all(self.room_dir(id)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("The room's folder couldn't be removed: {e}")),
        }
    }

    /// Adds `entry` to the end of the room's transcript.
    pub fn append(&self, id: &RoomId, entry: &Entry) -> Result<(), String> {
        let mut line = serde_json::to_vec(entry).map_err(|e| format!("A transcript entry couldn't be written: {e}"))?;
        line.push(b'\n');
        append_to(&self.room_dir(id).join(TRANSCRIPT_FILE), &line)
            .map_err(|e| format!("The room's transcript couldn't be saved: {e}"))
    }
}

impl RoomStore {
    /// Every room in the store, each read on its own, and the rooms that couldn't be read. A folder
    /// not named by a room id isn't a room and is passed over.
    pub fn load(&self) -> (Vec<RoomView>, Vec<UnreadableRoom>) {
        let mut rooms = Vec::new();
        let mut unreadable = Vec::new();
        let Ok(folders) = std::fs::read_dir(&self.root) else { return (rooms, unreadable) };
        for folder in folders.flatten() {
            let Some(id) = folder.file_name().to_str().and_then(|name| RoomId::parse(name).ok()) else { continue };
            if !folder.path().is_dir() {
                continue;
            }
            match self.load_room(&id) {
                Ok(view) => rooms.push(view),
                Err(reason) => unreadable.push(UnreadableRoom {
                    id,
                    folder: self.room_dir(&id),
                    project_folder: self.project_folder_of(&id),
                    reason,
                }),
            }
        }
        (rooms, unreadable)
    }

    /// The folder a room that can't be read belonged to, read from its state file's `folder` alone,
    /// when the file is JSON that names one.
    fn project_folder_of(&self, id: &RoomId) -> Option<String> {
        let body = std::fs::read(self.room_dir(id).join(STATE_FILE)).ok()?;
        let value: serde_json::Value = serde_json::from_slice(&body).ok()?;
        value.get("folder")?.as_str().filter(|folder| !folder.trim().is_empty()).map(str::to_string)
    }

    /// The room `id` as its files hold it.
    fn load_room(&self, id: &RoomId) -> Result<RoomView, String> {
        let dir = self.room_dir(id);
        let body = std::fs::read(dir.join(STATE_FILE)).map_err(|e| format!("Its state file couldn't be read: {e}"))?;
        let value: serde_json::Value =
            serde_json::from_slice(&body).map_err(|e| format!("Its state file is damaged: {e}"))?;
        match value.get("version").map(serde_json::Value::as_u64) {
            None => {}
            Some(Some(version)) if version <= STATE_VERSION => {}
            Some(_) => return Err("A newer version of Quay saved it.".to_string()),
        }
        let state: RoomState = serde_json::from_value(value).map_err(|e| format!("Its state file is damaged: {e}"))?;
        if state.id != *id {
            return Err("Its state file names another room.".to_string());
        }
        let transcript = read_transcript(&dir.join(TRANSCRIPT_FILE))?;
        Ok(RoomView { state, transcript })
    }
}

/// The entries of the transcript at `path`, none when there is no file. A last line cut short, as a
/// crash mid-write leaves one, is dropped; a damaged line anywhere else is an error.
fn read_transcript(path: &Path) -> Result<Vec<Entry>, String> {
    let body = match std::fs::read(path) {
        Ok(body) => body,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Its transcript couldn't be read: {e}")),
    };
    let complete = body.ends_with(b"\n");
    let lines: Vec<&[u8]> = body.split(|&b| b == b'\n').filter(|line| !line.is_empty()).collect();
    let mut entries = Vec::with_capacity(lines.len());
    for (i, line) in lines.iter().enumerate() {
        match serde_json::from_slice::<Entry>(line) {
            Ok(entry) => entries.push(entry),
            Err(_) if i + 1 == lines.len() && !complete => {}
            Err(e) => return Err(format!("Its transcript is damaged at entry {}: {e}", i + 1)),
        }
    }
    Ok(entries)
}

fn append_to(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_data()
}
