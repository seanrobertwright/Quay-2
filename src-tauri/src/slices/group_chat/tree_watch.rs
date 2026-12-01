//! Read-only deliberation: the room manager checks the folder's working tree after every phase
//! against the room's snapshot, and any change pauses the room. A path Quay itself exported into
//! the folder doesn't count.

use std::path::Path;

use super::{Inner, RoomManager};
use crate::slices::group_chat::room::{
    Entry, PauseReason, RoomId, RoomStatus, RoomView, TreeChange, MAX_LISTED_CHANGES,
};

impl RoomManager {
    /// Keeps `path`, a file Quay itself exported, in the room's saved state, so the working-tree
    /// check leaves it out. A path outside the room's folder can't change its tree and isn't kept.
    pub fn note_export(&self, id: &str, path: &Path) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        let mut rooms = self.inner.rooms.lock();
        let room = rooms.get_mut(&id).ok_or_else(super::controls::not_open)?;
        if let Some(relative) = path_in(Path::new(&room.state.folder), path) {
            if !room.state.exported_paths.contains(&relative) {
                room.state.exported_paths.push(relative);
                self.inner.keep(room, Vec::new());
            }
        }
        Ok(room.clone())
    }
}

impl Inner {
    /// Checks the working tree of `room`, whose phase is over, against its snapshot. A change other
    /// than a path Quay exported, or a tree that can't be checked, pauses the room, which then
    /// names the phase, the seats whose turns ran in it and the changed paths. Returns the entry
    /// that shows it in the stream, for the caller to keep, when the room paused. Called with the
    /// rooms locked.
    pub(super) fn tree_changed(&self, room: &mut RoomView, at_ms: i64) -> Option<Entry> {
        let seat_ids = room.state.turns.iter().filter(|t| t.started_at_ms.is_some()).map(|t| t.seat_id.clone()).collect();
        self.pause_on_tree_change(room, at_ms, seat_ids)
    }

    /// Checks the working tree of `room` against its snapshot, as `tree_changed` does, and a change
    /// pauses the room naming `seat_ids` as the seats whose turns ran. Returns the entry that shows
    /// it in the stream, for the caller to keep, when the room paused. Called with the rooms locked.
    pub(super) fn pause_on_tree_change(&self, room: &mut RoomView, at_ms: i64, seat_ids: Vec<String>) -> Option<Entry> {
        let state = &room.state;
        let (head_moved, mut files, error) = match self.tree_check.snapshot(Path::new(&state.folder)) {
            Ok(now) => {
                let diff = now.changes_since(&state.tree_snapshot);
                let files = diff.paths.into_iter().filter(|path| !state.exported_paths.contains(path)).collect::<Vec<_>>();
                (diff.head_moved, files, None)
            }
            Err(e) => (false, Vec::new(), Some(e)),
        };
        if !head_moved && files.is_empty() && error.is_none() {
            return None;
        }
        let more_files = files.len().saturating_sub(MAX_LISTED_CHANGES);
        files.truncate(MAX_LISTED_CHANGES);
        let change = TreeChange { phase: state.phase, round: state.round, seat_ids, files, more_files, head_moved, error };
        let state = &mut room.state;
        state.status = RoomStatus::Paused;
        state.pause_reason = Some(PauseReason::TreeChange);
        state.status_since_ms = at_ms;
        state.tree_change = Some(change.clone());
        Some(Entry::TreeChange { at_ms, change })
    }
}

/// `path` relative to `folder`, with `/` separators, as the working-tree check names it, when it
/// is a file in the folder. Both are read as the file system spells them.
fn path_in(folder: &Path, path: &Path) -> Option<String> {
    let folder = folder.canonicalize().ok()?;
    let path = path.canonicalize().ok()?;
    let names: Option<Vec<&str>> = path.strip_prefix(&folder).ok()?.iter().map(|name| name.to_str()).collect();
    let names = names.filter(|names| !names.is_empty())?;
    Some(names.join("/"))
}
