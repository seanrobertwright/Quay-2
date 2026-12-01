//! Failed turns: how a room survives a seat that misbehaves. A run fails when it reaches the turn
//! timeout, exits with an error, returns an empty response, or can't be tied to Quay; a run whose
//! reply can't be read gets one corrective re-prompt in the same session instead. A turn takes at
//! most `MAX_RUNS_PER_TURN` runs in its phase: the first, at most one re-prompt and at most one
//! retry, which starts `RETRY_DELAY_MS` after the failure. A participant whose turn still fails
//! sits out the phase, and one that sits out two phases in a row is benched.
//!
//! These are the pure rules. The room manager's `turn_watch` runs them on its clock: it times each
//! run out, waits for each retry and runs failed turns again on Resume.

use super::prompts::reprompt_prompt;
use super::replies::Verdict;
use super::room::{Entry, GoingToGate, PauseReason, Phase, RoomState, RoomStatus, RoomView, TurnState};
use super::rounds::Run;
use super::seat_runner::SeatRunRequest;

/// The most runs one seat's turn starts in one phase: the first run, at most one corrective
/// re-prompt and at most one retry.
pub const MAX_RUNS_PER_TURN: u32 = 3;

/// How many phases in a row a participant sits out before it is benched.
pub const SIT_OUTS_TO_BENCH: u32 = 2;

/// How long after a failed run its retry starts, in milliseconds.
pub const RETRY_DELAY_MS: i64 = 30_000;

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
/// the same session, and a failed run its one retry, `RETRY_DELAY_MS` later. A Synthesizer reply
/// still unreadable after its re-prompt is a failed run, and gets the retry too; a participant's
/// isn't. Otherwise the turn ends: answered, or failed for good, when a participant sits out the
/// phase. A room the operator sent to the gate early only waits for the runs that were running, so
/// there a turn gets no further run. Returns the entries to keep and what follows.
pub(super) fn settle(
    state: &mut RoomState,
    at_ms: i64,
    seat_id: &str,
    mut entry: Entry,
    ended: TurnState,
    verdict: Option<Verdict>,
) -> (Vec<Entry>, Next) {
    let (phase, round) = (state.phase, state.round);
    let participant = seat_id != state.synthesizer.id;
    let resume = state.seat(seat_id).map(|s| (s.cli, s.session_id.clone(), s.flags.clone()));
    let last_runs = state.going_to_gate == Some(GoingToGate::AfterRunningTurns);
    let Some(turn) = state.turns.iter_mut().find(|t| t.seat_id == seat_id) else { return (vec![entry], Next::Done) };
    turn.verdict = verdict;
    let runs_left = turn.runs < MAX_RUNS_PER_TURN && !last_runs;
    if let (TurnState::Unreadable, false, true, Some((cli, session, flags))) = (ended, turn.reprompted, runs_left, resume) {
        turn.reprompted = true;
        turn.state = TurnState::Queued;
        let text = reprompt_prompt(phase, &reason_of(&entry));
        let request = SeatRunRequest { cli, folder: state.folder.clone().into(), prompt: text.clone(), resume: session, flags };
        let reprompt = Entry::Reprompt { at_ms, phase, round, seat_id: seat_id.to_string(), text };
        return (vec![entry, reprompt], Next::Reprompt((seat_id.to_string(), request)));
    }
    let failed = ended == TurnState::Failed || (ended == TurnState::Unreadable && !participant);
    if failed && !turn.retried && runs_left {
        let retry_at = at_ms + RETRY_DELAY_MS;
        turn.retried = true;
        turn.state = TurnState::Retrying;
        turn.retry_at_ms = Some(retry_at);
        if let Entry::Failed { retry_at_ms, .. } = &mut entry {
            *retry_at_ms = Some(retry_at);
        }
        return (vec![entry], Next::Retry);
    }
    let mut entries = vec![entry];
    match ended {
        TurnState::Answered => {
            turn.state = TurnState::Answered;
            if let Some(seat) = state.seat_mut(seat_id) {
                seat.sit_outs_in_a_row = 0;
            }
        }
        // The Synthesizer's failed turn pauses the room once its phase is over
        _ if !participant => turn.state = TurnState::Failed,
        _ => {
            turn.state = TurnState::SatOut;
            let reason = reason_of(&entries[0]);
            entries.push(Entry::SatOut { at_ms, phase, round, seat_id: seat_id.to_string(), reason });
            if let Some(seat) = state.seat_mut(seat_id) {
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
pub(super) fn pause_stuck(state: &mut RoomState, at_ms: i64) -> Entry {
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
    let benched = state.benched();
    if benched.is_empty() || runs.is_empty() {
        return;
    }
    for turn in state.turns.iter_mut().filter(|t| benched.contains(&t.seat_id)) {
        turn.state = TurnState::Benched;
    }
    runs.retain(|(seat_id, _)| !benched.contains(seat_id));
}

/// The seats whose turns in the room's current phase failed and may run again: the Synthesizer's
/// that failed, and each participant's that sat out and isn't benched.
pub(super) fn failed_seats(state: &RoomState) -> Vec<String> {
    let benched = state.benched();
    state
        .turns
        .iter()
        .filter(|t| matches!(t.state, TurnState::SatOut | TurnState::Failed) && !benched.contains(&t.seat_id))
        .map(|t| t.seat_id.clone())
        .collect()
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
    let seat = state.seat(seat_id)?;
    let request = SeatRunRequest {
        cli: seat.cli,
        folder: state.folder.clone().into(),
        prompt,
        resume: seat.session_id.clone(),
        flags: seat.flags.clone(),
    };
    Some((seat_id.to_string(), request))
}
