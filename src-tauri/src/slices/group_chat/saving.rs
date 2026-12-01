//! Saving a room, and what a save that fails does. The room is saved after every change: the
//! entries it gained go on the end of its transcript, then its state file is replaced whole. A save
//! that fails pauses the room: running turns finish, their replies are held in memory, and no new
//! turn starts. Nothing more of the room is written until the operator's Try again, which is Resume
//! on a room paused for it: it writes what was held, then takes the room back to what it was.

use super::Inner;
use crate::slices::group_chat::room::{Entry, PauseReason, ResumeTo, RoomStatus, RoomView};

impl Inner {
    /// Saves `room`, whose transcript gained the entries from `first_new` on. A room whose save
    /// already failed writes nothing until Try again. Returns whether the room is saved; when it
    /// isn't, the room has paused for it. Called with the rooms locked.
    pub(super) fn save(&self, room: &mut RoomView, first_new: usize) -> bool {
        let id = room.state.id;
        if self.unsaved.lock().contains_key(&id) {
            return false;
        }
        match self.write(room, first_new) {
            Ok(()) => true,
            Err((from, e)) => {
                tracing::warn!("Group chat room {id}: {e}");
                self.unsaved.lock().insert(id, from);
                self.pause_for_save(room);
                false
            }
        }
    }

    /// Try again: writes what `room` holds in memory since its save failed. On success the room
    /// saves as usual again. Called with the rooms locked.
    pub(super) fn save_again(&self, room: &mut RoomView) -> Result<(), String> {
        let id = room.state.id;
        let Some(from) = self.unsaved.lock().get(&id).copied() else { return Ok(()) };
        match self.write(room, from) {
            Ok(()) => {
                self.unsaved.lock().remove(&id);
                Ok(())
            }
            Err((from, e)) => {
                self.unsaved.lock().insert(id, from);
                Err(e)
            }
        }
    }

    /// Adds the transcript entries of `room` from `from` on to its transcript file, then saves its
    /// state. On failure, returns the first entry not written and why.
    fn write(&self, room: &RoomView, from: usize) -> Result<(), (usize, String)> {
        let id = room.state.id;
        for (i, entry) in room.transcript.iter().enumerate().skip(from) {
            self.store.append(&id, entry).map_err(|e| (i, e))?;
        }
        self.store.save_state(&room.state).map_err(|e| (room.transcript.len(), e))
    }

    /// Pauses `room`, whose save just failed, unless it has ended or is stopping: no new turn
    /// starts, and the runs it had queued are held. Try again takes it back to what it was: Running,
    /// paused as before, or At the gate. A room paused as Folder not found stays so.
    fn pause_for_save(&self, room: &mut RoomView) {
        let state = &mut room.state;
        let back_to = match (state.status, state.pause_reason) {
            _ if state.stopping || state.status.is_final() => return,
            (_, Some(PauseReason::SaveFailed | PauseReason::FolderNotFound)) => return,
            (RoomStatus::Running, _) => None,
            (RoomStatus::Paused, reason) => Some(ResumeTo::Paused { reason: reason.unwrap_or(PauseReason::Operator) }),
            _ => Some(ResumeTo::AtTheGate),
        };
        let at_ms = (self.clock)();
        state.resume_to = back_to;
        state.status = RoomStatus::Paused;
        state.pause_reason = Some(PauseReason::SaveFailed);
        state.status_since_ms = at_ms;
        let entry = Entry::Paused { at_ms, phase: state.phase, round: state.round, reason: PauseReason::SaveFailed };
        room.transcript.push(entry);
        let held = self.pool.lock().withdraw(state.id);
        if !held.is_empty() {
            self.held.lock().entry(state.id).or_default().extend(held);
        }
    }
}
