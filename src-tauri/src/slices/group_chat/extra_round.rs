//! Extra rounds the operator grants at the gate. Another round goes back to Synthesis, then Review;
//! Send to Review puts the operator's edited plan straight into a Review as if the Synthesizer had
//! written it. Each grants exactly one round: after its Review the room returns to its gate, with
//! consensus or through a fresh deadlock summary. So Another round runs at most `p + 2` turns, a
//! Synthesis, `p` Reviews and a deadlock summary, and Send to Review at most `p + 1`.

use super::{start_review, start_synthesis, Run};
use crate::slices::group_chat::adapters::Usage;
use crate::slices::group_chat::gate_plan::PlanSource;
use crate::slices::group_chat::replies::Draft;
use crate::slices::group_chat::room::{Entry, Gate, RoomState, RoomStatus, RoomView};

/// The seat id a draft the operator wrote is shown under in the stream.
pub const OPERATOR_ID: &str = "operator";

/// Leaves the gate for one extra round of Synthesis and Review. `pick` is what the Synthesizer is
/// told of the operator's pick at a No-consensus gate, when there is one; it ends the prompt.
pub(in crate::slices::group_chat) fn another_round(
    view: &mut RoomView,
    pick: Option<String>,
    at_ms: i64,
) -> (Vec<Entry>, Vec<Run>) {
    let round = view.state.round + 1;
    grant(&mut view.state, round, at_ms);
    let (mut entries, mut runs) = start_synthesis(view, round, at_ms);
    if let Some(pick) = pick {
        for entry in entries.iter_mut() {
            if let Entry::Prompt { text, .. } = entry {
                text.push_str("\n\n");
                text.push_str(&pick);
            }
        }
        for (_, request) in runs.iter_mut() {
            request.prompt.push_str("\n\n");
            request.prompt.push_str(&pick);
        }
    }
    (entries, runs)
}

/// Leaves the gate for one extra round whose draft is the operator's `draft`, which goes straight
/// into a Review. The stream shows it as that round's draft, written by the operator.
pub(in crate::slices::group_chat) fn send_to_review(view: &mut RoomView, draft: Draft, at_ms: i64) -> (Vec<Entry>, Vec<Run>) {
    let round = view.state.round + 1;
    grant(&mut view.state, round, at_ms);
    let entry = Entry::Draft {
        at_ms,
        round,
        seat_id: OPERATOR_ID.to_string(),
        plan: draft.plan.clone(),
        disagreements: draft.disagreements.clone(),
        usage: Usage { input_tokens: 0, output_tokens: 0, cost_usd: Some(0.0) },
    };
    view.state.draft = Some(draft);
    let (mut entries, runs) = start_review(view, at_ms);
    entries.insert(0, entry);
    (entries, runs)
}

/// What the Synthesizer is told when the operator picked a competing option at the No-consensus
/// gate before asking for another round. None for any other plan.
pub(in crate::slices::group_chat) fn pick_note(gate: &Gate) -> Option<String> {
    let Some(PlanSource::Option { number }) = gate.facts.plan else { return None };
    let option = gate.deadlock.as_ref()?.options.iter().find(|o| o.number == number)?;
    Some(format!(
        "At the No-consensus gate the operator picked option {number}, \"{}\", as the plan to work from. \
         Revise your draft plan into that option. The option, as you described it:\n\n{}",
        option.title, option.text
    ))
}

/// Grants the room one extra round, `round`, and sets it running: the room returns to its gate after
/// that round's Review.
fn grant(state: &mut RoomState, round: u32, at_ms: i64) {
    state.extra_rounds += 1;
    state.round = round;
    state.round_limit = Some(round);
    state.gate = None;
    state.status = RoomStatus::Running;
    state.status_since_ms = at_ms;
}
