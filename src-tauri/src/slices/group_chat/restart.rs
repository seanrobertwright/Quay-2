//! Restart and crash: a room survives Quay stopping, whether Quay was closed or crashed. When the
//! room manager is made it loads every room in its storage folder, each on its own, so a room that
//! can't be read is set apart and never stops another loading.
//!
//! A room At the gate or Paused comes back as it was. A room that was Running comes back Paused as
//! Interrupted when Quay stopped, and nothing runs until the operator resumes it. Replies that had
//! arrived are kept. A turn whose run was in progress when Quay stopped is cut off: its re-run
//! doesn't count against the turn's run budget, and the room counts it for its facts panel. A room
//! saved while it was stopping comes back Stopped.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use super::turn_watch::TurnOf;
use super::{Inner, SeatRun};
use crate::slices::group_chat::failed_turns::run_again;
use crate::slices::group_chat::room::{Entry, PauseReason, ResumeTo, RoomId, RoomStatus, RoomView, TurnState};
use crate::slices::group_chat::seat_runner::SeatRunRequest;

/// What a room needs once it is back: the runs to queue on Resume, and the turns waiting for a
/// retry.
struct Back {
    held: Vec<SeatRun>,
    retrying: Vec<TurnOf>,
}

impl Inner {
    /// The first steps of resuming room `id`, paused for a reason Quay stopping or a failed save
    /// left it with. A room paused as Folder not found resumes only once its folder is back, and a
    /// room whose save failed only once Try again saves it; each then goes back to what it was. An
    /// Interrupted room's working tree is checked against the saved snapshot first, and a change
    /// pauses the room for it with no seats named, since none ran. Returns the room when it is to
    /// stay as it is now, or none for Resume to go on as usual. Called with the rooms locked.
    pub(super) fn resume_restored(
        self: &Arc<Self>,
        rooms: &mut HashMap<RoomId, RoomView>,
        id: RoomId,
    ) -> Result<Option<RoomView>, String> {
        let room = rooms.get_mut(&id).ok_or_else(|| "That Group chat room isn't open.".to_string())?;
        let now = (self.clock)();
        if room.state.pause_reason == Some(PauseReason::SaveFailed) {
            self.save_again(room).map_err(|e| format!("The room still can't be saved: {e}"))?;
        }
        if matches!(room.state.pause_reason, Some(PauseReason::FolderNotFound | PauseReason::SaveFailed)) {
            let folder = &room.state.folder;
            if room.state.pause_reason == Some(PauseReason::FolderNotFound) && !Path::new(folder).is_dir() {
                return Err(format!("The room's folder {folder} isn't there. Put it back to resume the room, or stop it."));
            }
            match room.state.resume_to.take() {
                Some(ResumeTo::AtTheGate) => {
                    room.state.status = RoomStatus::AtTheGate;
                    room.state.pause_reason = None;
                    room.state.status_since_ms = now;
                    self.keep(room, Vec::new());
                    return Ok(Some(room.clone()));
                }
                Some(ResumeTo::Paused { reason }) => {
                    room.state.pause_reason = Some(reason);
                    room.state.status_since_ms = now;
                    // A room the operator, or a check, had paused stays paused for that
                    if reason != PauseReason::Interrupted {
                        self.keep(room, Vec::new());
                        return Ok(Some(room.clone()));
                    }
                }
                None => {}
            }
        }
        if room.state.pause_reason != Some(PauseReason::Interrupted) {
            return Ok(None);
        }
        if self.pause_on_tree_change(room, now, Vec::new()) {
            return Ok(Some(room.clone()));
        }
        Ok(None)
    }

    /// Loads every room in the store and brings each back as Quay stopping left it. Called once,
    /// as the room manager is made.
    pub(super) fn restore(self: &Arc<Self>) {
        let (views, unreadable) = self.store.load();
        for room in &unreadable {
            tracing::warn!("Group chat room {} couldn't be read: {}", room.id, room.reason);
        }
        *self.unreadable.lock() = unreadable;
        let now = (self.clock)();
        let mut rooms = self.rooms.lock();
        for mut view in views {
            let id = view.state.id;
            let (entries, changed, back) = come_back(&mut view, now);
            let room = rooms.entry(id).or_insert(view);
            if changed {
                self.keep(room, entries);
            }
            if !back.held.is_empty() {
                self.held.lock().insert(id, back.held);
            }
            for turn in back.retrying {
                self.wait_to_retry(turn);
            }
        }
    }
}

/// Brings `view` back as Quay stopping left it, as of `now`. Returns the entries the stream shows
/// for it, whether the room changed, and what it needs to go on.
fn come_back(view: &mut RoomView, now: i64) -> (Vec<Entry>, bool, Back) {
    let mut back = Back { held: Vec::new(), retrying: Vec::new() };
    let state = &mut view.state;
    if state.stopping {
        // Quay ended between Stop and the room showing Stopped, and Quay's end killed every run
        state.status = RoomStatus::Stopped;
        state.status_since_ms = now;
        state.stopping = false;
        state.pause_reason = None;
        state.tree_change = None;
        return (Vec::new(), true, back);
    }
    if state.status.is_final() {
        return (Vec::new(), false, back);
    }
    let (id, phase, round) = (state.id, state.phase, state.round);
    let mut changed = false;
    let mut open = Vec::new();
    for turn in state.turns.iter_mut() {
        match turn.state {
            TurnState::Running => {
                // Cut off: its re-run doesn't count against the turn's runs
                turn.state = TurnState::Queued;
                turn.started_at_ms = None;
                turn.runs = turn.runs.saturating_sub(1);
                state.cut_off_turns += 1;
                changed = true;
                open.push(turn.seat_id.clone());
            }
            TurnState::Queued => open.push(turn.seat_id.clone()),
            TurnState::Retrying => back.retrying.push(TurnOf { id, seat_id: turn.seat_id.clone(), phase, round }),
            _ => {}
        }
    }
    let mut entries = Vec::new();
    if state.status == RoomStatus::Running {
        state.status = RoomStatus::Paused;
        state.pause_reason = Some(PauseReason::Interrupted);
        state.status_since_ms = now;
        entries.push(Entry::Paused { at_ms: now, phase, round, reason: PauseReason::Interrupted });
        changed = true;
    }
    if !Path::new(&state.folder).is_dir() {
        state.resume_to = Some(match (state.status, state.pause_reason) {
            (RoomStatus::Paused, Some(reason)) => ResumeTo::Paused { reason },
            (RoomStatus::Paused, None) => ResumeTo::Paused { reason: PauseReason::Operator },
            _ => ResumeTo::AtTheGate,
        });
        state.status = RoomStatus::Paused;
        state.pause_reason = Some(PauseReason::FolderNotFound);
        state.status_since_ms = now;
        entries.push(Entry::Paused { at_ms: now, phase, round, reason: PauseReason::FolderNotFound });
        changed = true;
    }
    for seat_id in open {
        if let Some((seat_id, request)) = cut_off_run(view, &seat_id) {
            back.held.push(SeatRun { seat_id, phase, round, request });
        }
    }
    (entries, changed, back)
}

/// The run that `seat_id`'s open turn was waiting on or running when Quay stopped: its corrective
/// re-prompt, when that is what the turn last asked, or else the phase's prompt to it.
fn cut_off_run(view: &RoomView, seat_id: &str) -> Option<(String, SeatRunRequest)> {
    let state = &view.state;
    let (phase, round) = (state.phase, state.round);
    let reprompt = view.transcript.iter().rev().find_map(|entry| match entry {
        Entry::Reprompt { phase: p, round: r, seat_id: s, text, .. } if *p == phase && *r == round && s == seat_id => {
            Some(Some(text.clone()))
        }
        // A run that ended after the re-prompt is retried with the phase's prompt
        Entry::Failed { phase: p, round: r, seat_id: s, .. } | Entry::Reply { phase: p, round: r, seat_id: s, .. }
            if *p == phase && *r == round && s == seat_id =>
        {
            Some(None)
        }
        _ => None,
    });
    match reprompt.flatten() {
        Some(prompt) => {
            let seat = state.seat(seat_id)?;
            let request =
                SeatRunRequest { cli: seat.cli, folder: state.folder.clone().into(), prompt, resume: seat.session_id.clone() };
            Some((seat_id.to_string(), request))
        }
        None => run_again(view, seat_id),
    }
}
