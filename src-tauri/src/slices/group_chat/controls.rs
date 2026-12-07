//! The operator's controls on a room: Pause, Resume, Stop and interjections. Each is a room
//! command the tab sends; the room manager alone changes the room.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use super::budget_controls::{budget_holds, BUDGET_HOLDS};
use super::{Inner, RoomManager};
use crate::slices::group_chat::interjections::{next_phase, parse_interjection, with_interjections};
use crate::slices::group_chat::room::{
    Entry, PauseReason, RoomId, RoomState, RoomStatus, RoomView, StrayProcess, TurnState,
};
use crate::slices::group_chat::rounds::Run;
use crate::slices::group_chat::run_tie::RunTie;

/// How long Stop waits for the killed process trees to go. After it the room shows Stopped anyway,
/// naming each tree still alive by its seat and process id.
pub const STOP_PATIENCE_MS: i64 = 5_000;

/// How often a stopping room looks again at its process trees, in real time.
const STOP_POLL: Duration = Duration::from_millis(20);

impl RoomManager {
    /// Pauses the running room `id`: turns already running finish and keep their replies, and no
    /// new turn starts until Resume.
    pub fn pause(&self, id: &str) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        let inner = &self.inner;
        let mut rooms = inner.rooms.lock();
        let room = rooms.get_mut(&id).ok_or_else(not_open)?;
        if !room.state.takes_controls() || room.state.status != RoomStatus::Running {
            return Err(format!("Only a running room can be paused; this one is {}.", status_words(&room.state)));
        }
        room.state.status = RoomStatus::Paused;
        room.state.pause_reason = Some(PauseReason::Operator);
        room.state.status_since_ms = (inner.clock)();
        // The turns still queued for a slot are held until Resume
        let held = inner.pool.lock().withdraw(id);
        if !held.is_empty() {
            inner.held.lock().insert(id, held);
        }
        inner.keep(room, Vec::new());
        Ok(room.clone())
    }

    /// Resumes the paused room `id`: its held turns queue for slots again, and a room whose phase
    /// ended while it was paused goes on to the next phase. A room paused for a working-tree change
    /// first takes a new snapshot of the tree as it is now, which later phases are checked against;
    /// a tree that can't be read refuses the Resume. Resume can end in a new pause: a room whose
    /// spend has reached its budget pauses for that instead, and the phase it goes on to can pause
    /// it again, for a tree change or too few answers. A room paused because its phase ended
    /// with too few answers, or with the Synthesizer's turn failed, runs that phase's failed turns
    /// again instead. A room paused as Interrupted, Folder not found or for a failed save takes its
    /// first steps in `restart.rs`: the tree check, the folder's return, or saving what
    /// a failed save held.
    pub fn resume(&self, id: &str) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        let inner = &self.inner;
        let mut rooms = inner.rooms.lock();
        let room = rooms.get_mut(&id).ok_or_else(not_open)?;
        if !room.state.takes_controls() || room.state.status != RoomStatus::Paused {
            return Err(format!("Only a paused room can be resumed; this one is {}.", status_words(&room.state)));
        }
        // A room Quay stopping paused, or whose folder or save failed, has its own first steps
        if let Some(view) = inner.resume_restored(&mut rooms, id)? {
            return Ok(view);
        }
        let room = rooms.get_mut(&id).ok_or_else(not_open)?;
        // Resuming past a tree change accepts the tree as it is now; later phases are checked against it
        if room.state.pause_reason == Some(PauseReason::TreeChange) {
            let folder = std::path::Path::new(&room.state.folder);
            room.state.tree_snapshot =
                inner.tree_check.snapshot(folder).map_err(|e| format!("The room can't resume yet: {e}"))?;
            room.state.tree_change = None;
        }
        let now = (inner.clock)();
        // A room whose spend has reached its budget goes on only once the budget is raised or
        // cleared, whatever else paused it: the budget becomes the pause's one reason
        if budget_holds(room) {
            if room.state.pause_reason == Some(PauseReason::Budget) {
                return Err(BUDGET_HOLDS.to_string());
            }
            let entry = inner.pause_for_budget(room, now);
            inner.keep(room, vec![entry]);
            return Ok(room.clone());
        }
        let failed_turns = matches!(room.state.pause_reason, Some(PauseReason::TooFewAnswers | PauseReason::SynthesizerFailed));
        room.state.run_again(now);
        inner.keep(room, Vec::new());
        if failed_turns {
            inner.run_failed_turns_again(&mut rooms, id, now);
            return Ok(rooms[&id].clone());
        }
        inner.carry_on(&mut rooms, id, now);
        Ok(rooms[&id].clone())
    }

    /// Stops the running or paused room `id`: its running turns are killed at once and their
    /// partial replies thrown away, and no new turn starts. Every turn still open, running, queued
    /// or waiting for its retry, ends as Stopped at once. The room shows Stopped once every
    /// run's process tree has gone, or after `STOP_PATIENCE_MS` with the trees still alive named.
    /// At the gate the room ends through the gate's actions instead.
    pub fn stop(&self, id: &str) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        let inner = &self.inner;
        let mut rooms = inner.rooms.lock();
        let room = rooms.get_mut(&id).ok_or_else(not_open)?;
        match room.state.status {
            _ if room.state.stopping => return Err("This room is already stopping.".to_string()),
            RoomStatus::Running | RoomStatus::Paused => {}
            RoomStatus::AtTheGate => {
                return Err("A room at the gate can't be stopped: it ends through the gate's actions.".to_string())
            }
            RoomStatus::PlanSaved | RoomStatus::Discarded | RoomStatus::Stopped | RoomStatus::HandedOff => {
                return Err(format!("This room has already ended as {}.", status_words(&room.state)))
            }
        }
        room.state.stopping = true;
        // The turns still open are killed now, or never start: none is left saved as running
        for turn in room.state.turns.iter_mut().filter(|t| t.state.is_open()) {
            turn.state = TurnState::Stopped;
            turn.retry_at_ms = None;
        }
        inner.keep(room, Vec::new());
        let view = room.clone();
        let ties = inner.cancel_runs(id);
        let since = (inner.clock)();
        let inner = inner.clone();
        std::thread::spawn(move || inner.finish_stop(id, ties, since));
        Ok(view)
    }

    /// Sends `text` to the whole room `id`: it shows in the stream at once, labelled with the
    /// phase it will join, and starts every prompt of that phase, the next one. Running turns
    /// finish undisturbed. Refused during the deadlock summary, at the gate and on a room that is
    /// over.
    pub fn interject(&self, id: &str, text: &str) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        let text = parse_interjection(text)?;
        let inner = &self.inner;
        let mut rooms = inner.rooms.lock();
        let room = rooms.get_mut(&id).ok_or_else(not_open)?;
        if !room.state.takes_controls() {
            return Err(format!(
                "A message can be sent only to a running or paused room; this one is {}.",
                status_words(&room.state)
            ));
        }
        if room.state.going_to_gate.is_some() {
            return Err("A message can't be sent while the room goes to its gate.".to_string());
        }
        let Some((phase, round)) = next_phase(room.state.phase, room.state.round, room.state.last_round(), room.state.setup.debate) else {
            return Err("A message can't be sent during the deadlock summary: the room goes to its gate next.".to_string());
        };
        room.state.pending_interjections.push(text.clone());
        let entry = Entry::Interjection { at_ms: (inner.clock)(), phase, round, text };
        inner.keep(room, vec![entry]);
        Ok(room.clone())
    }
}

impl Inner {
    /// Cancels every run of room `id`: a run waiting for a pool slot or held leaves and never
    /// starts, and every run in progress is killed, its reply thrown away. Returns the killed runs'
    /// ties. Called with the rooms locked.
    pub(super) fn cancel_runs(&self, id: RoomId) -> Vec<(String, Arc<RunTie>)> {
        self.pool.lock().withdraw(id);
        self.held.lock().remove(&id);
        let ties = self.ties.lock().remove(&id).unwrap_or_default();
        for (_, tie) in &ties {
            // Killing a tree can take a while, and every tree is killed at once; a run's slot is
            // freed once its thread sees the kill
            let tie = tie.clone();
            std::thread::spawn(move || tie.kill());
        }
        ties
    }

    /// Carries on a room that was paused and runs again: a room whose phase ended meanwhile goes
    /// on to the next phase, and its held turns queue for slots again. Called with the rooms locked.
    pub(super) fn carry_on(self: &Arc<Self>, rooms: &mut HashMap<RoomId, RoomView>, id: RoomId, now: i64) {
        let Some(room) = rooms.get(&id) else { return };
        let phase_over = room.state.phase_over();
        let held = self.held.lock().remove(&id).unwrap_or_default();
        if phase_over {
            self.go_on(rooms, id, now);
        } else if !held.is_empty() {
            {
                let mut pool = self.pool.lock();
                for run in held {
                    pool.queue(id, run);
                }
            }
            self.dispatch(rooms);
        }
    }

    /// Waits for the process trees of stopping room `id` to go, or for `STOP_PATIENCE_MS` since
    /// `since` on the room manager's clock, then ends the room as Stopped, naming the trees still
    /// alive.
    fn finish_stop(self: &Arc<Self>, id: RoomId, ties: Vec<(String, Arc<RunTie>)>, since: i64) {
        let strays = loop {
            let alive: Vec<StrayProcess> = ties
                .iter()
                .filter_map(|(seat_id, tie)| tie.alive_pid().map(|pid| StrayProcess { seat_id: seat_id.clone(), pid }))
                .collect();
            if alive.is_empty() || (self.clock)() - since >= STOP_PATIENCE_MS {
                break alive;
            }
            std::thread::sleep(STOP_POLL);
        };
        let mut rooms = self.rooms.lock();
        let Some(room) = rooms.get_mut(&id) else { return };
        let state = &mut room.state;
        state.status = RoomStatus::Stopped;
        state.status_since_ms = (self.clock)();
        state.pause_reason = None;
        state.tree_change = None;
        state.resume_to = None;
        state.stopping = false;
        state.strays = strays;
        self.keep(room, Vec::new());
    }
}

/// Gives every prompt of a phase about to start the interjections waiting for it.
/// A phase that starts no run, such as the gate, leaves them waiting.
pub(super) fn join_interjections(state: &mut RoomState, entries: &mut [Entry], runs: &mut [Run]) {
    if runs.is_empty() || state.pending_interjections.is_empty() {
        return;
    }
    let interjections = std::mem::take(&mut state.pending_interjections);
    for (_, request) in runs.iter_mut() {
        request.prompt = with_interjections(&request.prompt, &interjections);
    }
    // The stream shows each prompt as it was sent
    for entry in entries.iter_mut() {
        if let Entry::Prompt { text, .. } = entry {
            *text = with_interjections(text, &interjections);
        }
    }
}

/// The refusal for a room id the room manager doesn't hold.
pub(super) fn not_open() -> String {
    "That Group chat room isn't open.".to_string()
}

/// The refusal while a handoff of the room is already under way.
pub(super) fn already_handing_off() -> String {
    "This room is already being handed off.".to_string()
}

/// The room's status in words, for a refusal.
fn status_words(state: &RoomState) -> &'static str {
    if state.stopping {
        return "stopping";
    }
    state.status.words()
}
