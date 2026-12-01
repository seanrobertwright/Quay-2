//! Failed turns: how a room survives a seat that misbehaves. A run fails when it reaches the turn
//! timeout, exits with an error, returns an empty response, or can't be tied to Quay; a run whose
//! reply can't be read gets one corrective re-prompt in the same session instead. A turn takes at
//! most `MAX_RUNS_PER_TURN` runs in its phase: the first, at most one re-prompt and at most one
//! retry, which starts `RETRY_DELAY_MS` after the failure. A participant whose turn still fails
//! sits out the phase, and one that sits out two phases in a row is benched.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use super::Inner;
use crate::slices::group_chat::prompts::reprompt_prompt;
use crate::slices::group_chat::room::{
    Entry, PauseReason, Phase, RoomId, RoomState, RoomStatus, RoomView, Turn, TurnState,
};
use crate::slices::group_chat::rounds::Run;
use crate::slices::group_chat::run_tie::RunTie;
use crate::slices::group_chat::seat_runner::SeatRunRequest;

/// The most runs one seat's turn starts in one phase: the first run, at most one corrective
/// re-prompt and at most one retry.
pub const MAX_RUNS_PER_TURN: u32 = 3;

/// How many phases in a row a participant sits out before it is benched.
pub const SIT_OUTS_TO_BENCH: u32 = 2;

/// How long after a failed run its retry starts, in milliseconds.
pub const RETRY_DELAY_MS: i64 = 30_000;

/// How often a run's turn timeout, and a turn waiting for its retry, look at the room manager's
/// clock, in real time.
const POLL: Duration = Duration::from_millis(20);

/// What follows a run that ended.
pub(super) enum Next {
    /// Nothing more for this turn: it is over.
    Done,
    /// The turn waits for its retry.
    Retry,
    /// The turn's corrective re-prompt, to queue now.
    Reprompt(Run),
}

/// Settles `seat_id`'s turn after a run that ended as `ended`, with `entry` the stream's record of
/// it. While the turn has runs left, an unreadable reply gets the turn's one re-prompt, now and in
/// the same session, and a failed run its one retry, `RETRY_DELAY_MS` later. Otherwise the turn
/// ends: answered, or failed for good, when a participant sits out the phase. Returns the entries
/// to keep and what follows.
pub(super) fn settle(
    state: &mut RoomState,
    at_ms: i64,
    seat_id: &str,
    mut entry: Entry,
    ended: TurnState,
    verdict: Option<crate::slices::group_chat::replies::Verdict>,
) -> (Vec<Entry>, Next) {
    let (phase, round) = (state.phase, state.round);
    let resume = seat(state, seat_id).map(|s| (s.cli, s.session_id.clone()));
    let Some(turn) = state.turns.iter_mut().find(|t| t.seat_id == seat_id) else { return (vec![entry], Next::Done) };
    turn.verdict = verdict;
    if let (TurnState::Unreadable, false, true, Some((cli, session))) =
        (ended, turn.reprompted, turn.runs < MAX_RUNS_PER_TURN, resume)
    {
        turn.reprompted = true;
        turn.state = TurnState::Queued;
        let text = reprompt_prompt(phase, &reason_of(&entry));
        let request = SeatRunRequest { cli, folder: state.folder.clone().into(), prompt: text.clone(), resume: session };
        let reprompt = Entry::Reprompt { at_ms, phase, round, seat_id: seat_id.to_string(), text };
        return (vec![entry, reprompt], Next::Reprompt((seat_id.to_string(), request)));
    }
    if ended == TurnState::Failed && !turn.retried && turn.runs < MAX_RUNS_PER_TURN {
        let retry_at = at_ms + RETRY_DELAY_MS;
        turn.retried = true;
        turn.state = TurnState::Retrying;
        turn.retry_at_ms = Some(retry_at);
        if let Entry::Failed { retry_at_ms, .. } = &mut entry {
            *retry_at_ms = Some(retry_at);
        }
        return (vec![entry], Next::Retry);
    }
    let participant = seat_id != state.synthesizer.id;
    let mut entries = vec![entry];
    match ended {
        TurnState::Answered => {
            turn.state = TurnState::Answered;
            if let Some(seat) = state.seats.iter_mut().find(|s| s.id == seat_id) {
                seat.sit_outs_in_a_row = 0;
            }
        }
        // The Synthesizer's failed turn pauses the room once its phase is over
        _ if !participant => turn.state = TurnState::Failed,
        _ => {
            turn.state = TurnState::SatOut;
            let reason = reason_of(&entries[0]);
            entries.push(Entry::SatOut { at_ms, phase, round, seat_id: seat_id.to_string(), reason });
            if let Some(seat) = state.seats.iter_mut().find(|s| s.id == seat_id) {
                seat.sit_outs_in_a_row += 1;
                if seat.sit_outs_in_a_row >= SIT_OUTS_TO_BENCH && !seat.benched {
                    seat.benched = true;
                    entries.push(Entry::Benched { at_ms, phase, round, seat_id: seat_id.to_string() });
                }
            }
        }
    }
    (entries, Next::Done)
}

/// Why the run `entry` records gave no answer.
fn reason_of(entry: &Entry) -> String {
    match entry {
        Entry::Failed { reason, .. } => reason.clone(),
        Entry::Reply { .. } => "The reply didn't end with a verdict line.".to_string(),
        _ => "The run gave no answer.".to_string(),
    }
}

/// Pauses a room whose phase ended with too little to go on: fewer than 2 participants answered,
/// or the Synthesizer's turn failed for good. Returns the entry that says so.
pub(in crate::slices::group_chat) fn pause_stuck(state: &mut RoomState, at_ms: i64) -> Entry {
    let reason = match state.phase {
        Phase::Synthesis | Phase::Deadlock => PauseReason::SynthesizerFailed,
        Phase::Opening | Phase::Proposals | Phase::Review => PauseReason::TooFewAnswers,
    };
    state.status = RoomStatus::Paused;
    state.pause_reason = Some(reason);
    state.status_since_ms = at_ms;
    Entry::Paused { at_ms, phase: state.phase, round: state.round, reason }
}

/// Gives each benched seat's turn in a phase that is starting the Benched state, and drops its run:
/// a benched seat gets no further turn.
pub(super) fn bench_turns(state: &mut RoomState, runs: &mut Vec<Run>) {
    let benched: Vec<String> = state.seats.iter().filter(|s| s.benched).map(|s| s.id.clone()).collect();
    if benched.is_empty() || runs.is_empty() {
        return;
    }
    for turn in state.turns.iter_mut().filter(|t| benched.contains(&t.seat_id)) {
        turn.state = TurnState::Benched;
    }
    runs.retain(|(seat_id, _)| !benched.contains(seat_id));
}

/// The run that asks `seat_id` again in the room's current phase: the prompt the phase sent it,
/// word for word, resuming its session when it has one.
pub(super) fn run_again(view: &RoomView, seat_id: &str) -> Option<Run> {
    let state = &view.state;
    let (phase, round) = (state.phase, state.round);
    let prompt_to = |to: Option<&str>| {
        view.transcript.iter().rev().find_map(|entry| match entry {
            Entry::Prompt { phase: p, round: r, seat_id: s, text, .. } if *p == phase && *r == round && s.as_deref() == to => {
                Some(text.clone())
            }
            _ => None,
        })
    };
    let prompt = prompt_to(Some(seat_id)).or_else(|| prompt_to(None))?;
    let seat = seat(state, seat_id)?;
    let request = SeatRunRequest { cli: seat.cli, folder: state.folder.clone().into(), prompt, resume: seat.session_id.clone() };
    Some((seat_id.to_string(), request))
}

fn seat<'a>(state: &'a RoomState, seat_id: &str) -> Option<&'a crate::slices::group_chat::room::Seat> {
    if seat_id == state.synthesizer.id {
        return Some(&state.synthesizer);
    }
    state.seats.iter().find(|s| s.id == seat_id)
}

impl Inner {
    /// Runs again each failed turn of room `id`'s current phase, the Synthesizer's or each
    /// participant's that sat out and isn't benched, each with its whole run budget. A sit-out that
    /// is run again no longer counts toward benching. A room with no such turn is still stuck, and
    /// pauses again. Called with the rooms locked, once the room is Running.
    pub(super) fn run_failed_turns_again(self: &Arc<Self>, rooms: &mut HashMap<RoomId, RoomView>, id: RoomId, now: i64) {
        let Some(room) = rooms.get_mut(&id) else { return };
        let benched: Vec<String> = room.state.seats.iter().filter(|s| s.benched).map(|s| s.id.clone()).collect();
        let failed: Vec<String> = room
            .state
            .turns
            .iter()
            .filter(|t| matches!(t.state, TurnState::SatOut | TurnState::Failed) && !benched.contains(&t.seat_id))
            .map(|t| t.seat_id.clone())
            .collect();
        let mut runs = Vec::new();
        for seat_id in &failed {
            let Some(run) = run_again(room, seat_id) else { continue };
            if let Some(turn) = room.state.turns.iter_mut().find(|t| &t.seat_id == seat_id) {
                *turn = Turn::queued(seat_id);
            }
            if let Some(seat) = room.state.seats.iter_mut().find(|s| &s.id == seat_id) {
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

    /// Watches a run of `seat_id`'s turn that started at `started_ms` on the room manager's clock.
    /// Unless the run is `over` first, at `minutes` later it kills the run's tree, ends the turn as
    /// failed and frees the run's slot, without waiting for the run to exit.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn watch_timeout(
        self: &Arc<Self>,
        id: RoomId,
        seat_id: String,
        phase: Phase,
        round: u32,
        started_ms: i64,
        minutes: u32,
        tie: Arc<RunTie>,
        over: Arc<AtomicBool>,
    ) {
        let deadline = started_ms + i64::from(minutes) * 60_000;
        let inner = self.clone();
        std::thread::spawn(move || {
            while !over.load(Ordering::SeqCst) && (inner.clock)() < deadline {
                std::thread::sleep(POLL);
            }
            if over.swap(true, Ordering::SeqCst) {
                return;
            }
            // Killing a tree can take a while, and the turn doesn't wait for it
            std::thread::spawn(move || tie.kill());
            let reason = format!("The run reached the turn timeout of {minutes} minutes, so Quay ended it.");
            inner.end_turn(id, &seat_id, phase, round, Err(reason));
            inner.free_slot(id);
        });
    }

    /// Waits, on the room manager's clock, until `seat_id`'s turn in `phase` and `round` of room
    /// `id` may retry, then queues the retry. A paused room's retry waits for Resume; a turn the
    /// room no longer waits on, or a room that stopped, drops it.
    pub(super) fn wait_to_retry(self: &Arc<Self>, id: RoomId, seat_id: String, phase: Phase, round: u32) {
        let inner = self.clone();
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
            if !inner.queue_runs(&mut rooms, id, phase, round, vec![run]).contains(&id) {
                if let Some(room) = rooms.get_mut(&id) {
                    inner.keep(room, Vec::new());
                }
            }
            return;
        });
    }
}
