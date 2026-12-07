//! Go to the gate now: the way to the gate the budget pause offers. Once the turns that were running
//! finish, the Synthesizer runs one closing turn: the deadlock summary from the latest draft and the
//! answers so far, or a first draft from the proposals (and a debate room's Debate replies) when the
//! room has none. Then the room goes to a No-consensus gate. A closing turn always runs, even over
//! budget.

use super::{closes_next, go_to_no_consensus_gate, replies_of, request, start_synthesis, Run};
use crate::slices::group_chat::deadlock::gate_now_prompt;
use crate::slices::group_chat::failed_turns::pause_stuck;
use crate::slices::group_chat::prompts::Labelled;
use crate::slices::group_chat::room::{Entry, GoingToGate, Phase, RoomView, Turn, TurnState, SYNTHESIZER_ID};

/// The next step of a room on its way to the gate early, or none for a room that isn't.
pub(super) fn step(view: &mut RoomView, at_ms: i64) -> Option<(Vec<Entry>, Vec<Run>)> {
    match view.state.going_to_gate? {
        GoingToGate::AfterRunningTurns => {
            // A phase that ended where the room goes to its gate, or to its deadlock summary, anyway
            // takes its own way there
            if closes_next(view) {
                view.state.going_to_gate = None;
                return None;
            }
            Some(start_closing_turn(view, at_ms))
        }
        GoingToGate::ClosingTurn => {
            if view.state.turns.iter().any(|t| t.state == TurnState::Answered) {
                view.state.going_to_gate = None;
                // A first draft ran no Review round
                if view.state.phase == Phase::Synthesis {
                    view.state.round = 0;
                }
                go_to_no_consensus_gate(view, at_ms);
                return Some((Vec::new(), Vec::new()));
            }
            // A closing turn that failed for good pauses the room, as any turn of the Synthesizer's
            // does: Resume runs it again, and the room is still on its way to the gate
            Some((vec![pause_stuck(&mut view.state, at_ms)], Vec::new()))
        }
    }
}

/// Starts the Synthesizer's closing turn: the deadlock summary of the latest draft, with its
/// Review's answers so far, or a first draft from the proposals when no draft exists.
fn start_closing_turn(view: &mut RoomView, at_ms: i64) -> (Vec<Entry>, Vec<Run>) {
    let latest = view.transcript.iter().rev().find_map(|entry| match entry {
        Entry::Draft { round, .. } => Some(*round),
        _ => None,
    });
    let Some(round) = latest.filter(|_| view.state.draft.is_some()) else {
        let first_draft = start_synthesis(view, 1, None, at_ms);
        view.state.going_to_gate = Some(GoingToGate::ClosingTurn);
        return first_draft;
    };
    let answers: Vec<Labelled> =
        replies_of(view, Phase::Review, round).into_iter().map(|(_, a)| a).filter(|a| a.verdict.is_some()).collect();
    let prompt = gate_now_prompt(round, &answers, &view.state.seats, &view.state.synthesizer);
    let state = &mut view.state;
    state.phase = Phase::Deadlock;
    state.round = round;
    state.going_to_gate = Some(GoingToGate::ClosingTurn);
    state.turns = vec![Turn::queued(SYNTHESIZER_ID)];
    let synthesizer = &state.synthesizer;
    let run = request(state, synthesizer, &prompt);
    let entry = Entry::Prompt { at_ms, phase: Phase::Deadlock, round, seat_id: None, text: prompt };
    (vec![entry], vec![(SYNTHESIZER_ID.to_string(), run)])
}
