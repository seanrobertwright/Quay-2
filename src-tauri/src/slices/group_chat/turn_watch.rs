//! The room manager's side of failed turns: it times each run out on the manager's clock, waits
//! for each retry, and runs a phase's failed turns again on Resume. The rules these follow are in
//! `failed_turns`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use super::controls::STOP_PATIENCE_MS;
use super::Inner;
use crate::slices::group_chat::adapters::Cli;
use crate::slices::group_chat::failed_turns::{failed_seats, run_again};
use crate::slices::group_chat::room::{Phase, RoomId, RoomStatus, RoomView, Turn, TurnState};
use crate::slices::group_chat::run_tie::RunTie;

/// How often a run's turn timeout, and a turn waiting for its retry, look at the room manager's
/// clock, in real time.
const POLL: Duration = Duration::from_millis(20);

/// How long, in minutes, Codex runs that started beside other Codex runs have been seen to give no
/// reply before answering. Quay found no cause in how it starts a run (issue 946).
const CODEX_STALL_MINUTES: f64 = 9.5;

/// A turn timeout, in minutes, that outlasts `CODEX_STALL_MINUTES` with a margin. The default of 10
/// leaves none: in the live check it ended stalled runs before they answered.
const CODEX_STALL_OUTLASTED_MINUTES: u32 = 12;

/// Why a run that reached the turn timeout of `minutes` failed. A Codex seat's run whose timeout is
/// shorter than `CODEX_STALL_OUTLASTED_MINUTES` also names that wait, and the timeout that outlasts it.
fn timeout_reason(minutes: u32, cli: Option<Cli>) -> String {
    let reason = format!("The run reached the turn timeout of {minutes} minutes, so Quay ended it.");
    if cli != Some(Cli::Codex) || minutes >= CODEX_STALL_OUTLASTED_MINUTES {
        return reason;
    }
    format!(
        "{reason} Codex runs that start beside other Codex runs have been seen to give no reply for about \
         {CODEX_STALL_MINUTES} minutes; a turn timeout of {CODEX_STALL_OUTLASTED_MINUTES} minutes or more gives such a run time to answer."
    )
}

/// One seat's turn: the room, the seat, and the phase and round the turn belongs to.
pub(super) struct TurnOf {
    pub id: RoomId,
    pub seat_id: String,
    pub phase: Phase,
    pub round: u32,
}

impl Inner {
    /// Runs again each failed turn of room `id`'s current phase, the Synthesizer's or each
    /// participant's that sat out and isn't benched, each with its whole run budget. A sit-out that
    /// is run again no longer counts toward benching. A room with no such turn is still stuck, and
    /// pauses again. Called with the rooms locked, once the room is Running.
    pub(super) fn run_failed_turns_again(self: &Arc<Self>, rooms: &mut HashMap<RoomId, RoomView>, id: RoomId, now: i64) {
        let Some(room) = rooms.get_mut(&id) else { return };
        let mut runs = Vec::new();
        for seat_id in failed_seats(&room.state) {
            let Some(run) = run_again(room, &seat_id) else { continue };
            if let Some(turn) = room.state.turns.iter_mut().find(|t| t.seat_id == seat_id) {
                *turn = Turn::queued(&seat_id);
            }
            if let Some(seat) = room.state.seat_mut(&seat_id) {
                seat.sit_outs_in_a_row = seat.sit_outs_in_a_row.saturating_sub(1);
            }
            runs.push(run);
        }
        if runs.is_empty() {
            self.go_on(rooms, id, now);
            return;
        }
        self.keep(room, Vec::new());
        let (phase, round) = (room.state.phase, room.state.round);
        self.queue_runs(rooms, id, phase, round, runs);
    }

    /// Watches a run of `turn` that started at `started_ms` on the room manager's clock. Unless the
    /// run is `over` first, at `minutes` later it kills the run's tree, waits for the tree to go, or
    /// for `STOP_PATIENCE_MS` on the clock, then ends the turn as failed and frees the run's slot.
    pub(super) fn watch_timeout(self: &Arc<Self>, turn: TurnOf, started_ms: i64, minutes: u32, tie: Arc<RunTie>, over: Arc<AtomicBool>) {
        let deadline = started_ms + i64::from(minutes) * 60_000;
        let inner = self.clone();
        std::thread::spawn(move || {
            while !over.load(Ordering::SeqCst) && (inner.clock)() < deadline {
                std::thread::sleep(POLL);
            }
            if over.swap(true, Ordering::SeqCst) {
                return;
            }
            // Killing a tree can take a while; the turn ends once the tree has gone, or after the
            // stop patience, so the working-tree check after the phase never runs while it may write
            let killing = tie.clone();
            std::thread::spawn(move || killing.kill());
            let since = (inner.clock)();
            while tie.alive_pid().is_some() && (inner.clock)() - since < STOP_PATIENCE_MS {
                std::thread::sleep(POLL);
            }
            let cli = inner.rooms.lock().get(&turn.id).and_then(|room| room.state.seat(&turn.seat_id).map(|seat| seat.cli));
            let reason = timeout_reason(minutes, cli);
            inner.end_turn(turn.id, &turn.seat_id, turn.phase, turn.round, Err(reason), None);
            inner.free_slot(turn.id);
        });
    }

    /// Waits, on the room manager's clock, until `turn` may retry, then queues the retry. A paused
    /// room's retry waits for Resume; a turn the room no longer waits on, or a room that stopped,
    /// drops it.
    pub(super) fn wait_to_retry(self: &Arc<Self>, turn: TurnOf) {
        let inner = self.clone();
        let TurnOf { id, seat_id, phase, round } = turn;
        std::thread::spawn(move || loop {
            std::thread::sleep(POLL);
            let mut rooms = inner.rooms.lock();
            let Some(room) = rooms.get_mut(&id) else { return };
            if !room.state.takes_controls() || room.state.phase != phase || room.state.round != round {
                return;
            }
            let running = room.state.status == RoomStatus::Running;
            let Some(turn) = room.state.turns.iter_mut().find(|t| t.seat_id == seat_id) else { return };
            let Some(retry_at) = turn.retry_at_ms.filter(|_| turn.state == TurnState::Retrying) else { return };
            if !running || (inner.clock)() < retry_at {
                continue;
            }
            turn.state = TurnState::Queued;
            turn.retry_at_ms = None;
            let Some(run) = run_again(room, &seat_id) else { return };
            if !inner.queue_runs(&mut rooms, id, phase, round, vec![run]).contains(&id)
                && let Some(room) = rooms.get_mut(&id)
            {
                inner.keep(room, Vec::new());
            }
            return;
        });
    }
}
