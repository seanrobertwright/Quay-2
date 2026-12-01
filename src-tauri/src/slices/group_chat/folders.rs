//! Rooms and folders. A room belongs to the folder that was selected when it was created, a project
//! or a worktree of one, and the folder is fixed for the room's life. A folder has at most one live
//! room: the room manager keys live rooms on their folder and refuses a second. Removing a folder
//! stops its live rooms first.

use std::sync::Arc;
use std::time::{Duration, Instant};

use super::controls::STOP_PATIENCE_MS;
use super::{Inner, RoomManager};
use crate::slices::group_chat::room::{RoomId, RoomStatus, RoomView};

/// How often a folder's removal looks again at the rooms it is stopping, in real time.
const STOP_POLL: Duration = Duration::from_millis(20);

/// How long, in real time, a folder's removal waits for its rooms to show Stopped. A room shows
/// Stopped at the latest `STOP_PATIENCE_MS` after Stop on the room manager's clock; this bounds the
/// wait when that clock is slow to get there.
const STOP_WAIT: Duration = Duration::from_millis(STOP_PATIENCE_MS as u64 + 1_000);

/// How many times a folder's removal looks at a room whose status changes under it before it gives
/// up with Stop's refusal.
const STOP_TRIES: usize = 3;

/// How many characters of its problem name the live room a second start in its folder is refused
/// for. The shell names a room by as many, in its tab and in a removal's confirmation.
const ROOM_NAME_CHARS: usize = 80;

/// `folder` in the one form live rooms are keyed on: forward slashes, no trailing slash, lower
/// case, so two spellings of one Windows folder are one key.
pub(super) fn folder_key(folder: &str) -> String {
    folder.trim().replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// Whether the folder keyed `key` is the folder keyed `parent` or sits inside it.
fn is_in(key: &str, parent: &str) -> bool {
    key == parent || key.strip_prefix(parent).is_some_and(|rest| rest.starts_with('/'))
}

/// A folder a room is being started in. While it is held, no other room can start there; it is
/// let go when the start ends, by which time the room, if it started, is live in the manager.
pub(super) struct FolderClaim {
    inner: Arc<Inner>,
    key: String,
}

impl Drop for FolderClaim {
    fn drop(&mut self) {
        self.inner.starting.lock().retain(|key| key != &self.key);
    }
}

impl Inner {
    /// Claims `folder` for a room about to start. Refused while the folder has a live room, or a
    /// room is being started in it.
    pub(super) fn claim_folder(self: &Arc<Self>, folder: &str) -> Result<FolderClaim, String> {
        let key = folder_key(folder);
        let rooms = self.rooms.lock();
        if let Some(room) = rooms.values().find(|room| is_live_in(room, &key)) {
            return Err(format!(
                "This folder already has a live Group chat: \"{}\". Open it instead, or end it first.",
                room.state.setup.problem.chars().take(ROOM_NAME_CHARS).collect::<String>()
            ));
        }
        let mut starting = self.starting.lock();
        if starting.contains(&key) {
            return Err("A Group chat is already being started in this folder.".to_string());
        }
        starting.push(key.clone());
        Ok(FolderClaim { inner: self.clone(), key })
    }
}

/// Whether `room` is live and belongs to the folder keyed `key`.
fn is_live_in(room: &RoomView, key: &str) -> bool {
    !room.state.status.is_final() && folder_key(&room.state.folder) == key
}

impl RoomManager {
    /// Whether room `id`'s folder is there now. The tab of a room paused as Folder not found keeps
    /// Resume off until this says the folder is back; Resume itself checks again.
    pub fn folder_found(&self, id: &str) -> Result<bool, String> {
        let folder = self.room(id)?.state.folder;
        Ok(std::path::Path::new(&folder).is_dir())
    }

    /// The live room of `folder`, if it has one: the room a second start there is refused for.
    pub fn live_room_in(&self, folder: &str) -> Option<RoomView> {
        let key = folder_key(folder);
        self.inner.rooms.lock().values().find(|room| is_live_in(room, &key)).cloned()
    }

    /// Stops every live room whose folder is one of `folders` or sits inside one, because the
    /// folder is being removed, and returns once each shows Stopped, or after `STOP_WAIT` in real
    /// time. A Running or Paused room stops as Stop stops it; a room at the gate ends as Stopped at
    /// once. Each room's record is kept. Returns the rooms that have ended as Stopped. A room that
    /// can't be stopped is an error, and the removal should not go on.
    pub fn stop_rooms_in(&self, folders: &[String]) -> Result<Vec<RoomView>, String> {
        let keys: Vec<String> = folders.iter().map(|f| folder_key(f)).collect();
        if keys.iter().any(String::is_empty) {
            return Err("A folder to stop Group chats in can't be blank.".to_string());
        }
        let ids: Vec<RoomId> = {
            let rooms = self.inner.rooms.lock();
            rooms
                .values()
                .filter(|room| !room.state.status.is_final())
                .filter(|room| keys.iter().any(|parent| is_in(&folder_key(&room.state.folder), parent)))
                .map(|room| room.state.id)
                .collect()
        };
        for id in &ids {
            self.stop_for_removal(*id)?;
        }
        let deadline = Instant::now() + STOP_WAIT;
        loop {
            let ended: Vec<RoomView> = {
                let rooms = self.inner.rooms.lock();
                ids.iter().filter_map(|id| rooms.get(id)).filter(|r| r.state.status.is_final()).cloned().collect()
            };
            if ended.len() == ids.len() || Instant::now() >= deadline {
                return Ok(ended);
            }
            std::thread::sleep(STOP_POLL);
        }
    }

    /// Ends the room `id` because its folder is being removed: a Running or Paused room stops as
    /// Stop stops it, a room at the gate ends as Stopped at once, and a room already stopping or
    /// over is left as it is. When Stop refuses, because the room's status changed after it was looked
    /// at, the room is looked at again, up to `STOP_TRIES` times, and then Stop's refusal is returned.
    fn stop_for_removal(&self, id: RoomId) -> Result<(), String> {
        let mut refusal = None;
        for _ in 0..STOP_TRIES {
            {
                let inner = &self.inner;
                let mut rooms = inner.rooms.lock();
                let Some(room) = rooms.get_mut(&id) else { return Ok(()) };
                if room.state.stopping || room.state.status.is_final() {
                    return Ok(());
                }
                if room.state.status == RoomStatus::AtTheGate {
                    room.state.status = RoomStatus::Stopped;
                    room.state.status_since_ms = (inner.clock)();
                    inner.keep(room, Vec::new());
                    return Ok(());
                }
            }
            match self.stop(&id.to_string()) {
                Ok(_) => return Ok(()),
                Err(e) => refusal = Some(e),
            }
        }
        Err(refusal.unwrap_or_else(|| "The folder's Group chat couldn't be stopped.".to_string()))
    }
}
