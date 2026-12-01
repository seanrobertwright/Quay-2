//! Whether a room waits on the operator, why, and since when: what the attention queue's room item
//! is worked out from. It is read from the room's status every time and never stored by itself, so
//! a room has exactly one room item while it waits and none otherwise.

use serde::Serialize;

use super::budget::{level, BudgetLevel};
use super::gate_plan::chosen_plan;
use super::room::{Entry, GateResult, PauseReason, RoomState, RoomStatus, RoomView};

/// Why a waiting room can't go on without the operator, one for each waiting state in the spec's
/// table. The tab words each one.
///
/// `waiting_of` reaches the two gates. Each pause that waits is reached once the `PauseReason`
/// that makes it exists: whoever adds that reason maps it here in `waiting_of`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WaitingReason {
    ConsensusGate,
    NoConsensusGate,
    /// Paused: a file in the room's folder changed while it deliberated.
    TreeChange,
    /// Paused: the room's spend reached its budget.
    BudgetReached,
    /// Paused: fewer than 2 participants answered a phase.
    TooFewAnswered,
    /// Paused: the Synthesizer's turn failed twice.
    SynthesizerFailed,
    /// Paused: Quay stopped while the room was running.
    Interrupted,
    /// Paused: Quay couldn't save the room.
    SaveFailed,
    /// Paused: the room's folder couldn't be found.
    FolderNotFound,
}

/// A waiting room's reason and when the room entered that state, in epoch milliseconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    pub reason: WaitingReason,
    pub since_ms: i64,
}

/// Whether the room `state` waits on the operator, and why: at either gate, or paused for any
/// reason but the operator's own pause. A room that is stopping, or has ended, doesn't wait.
///
/// The wait counts from the room's `status_since_ms`, so whatever changes the reason a room waits
/// for also sets that time, and the wait starts again.
pub fn waiting_of(state: &RoomState) -> Option<Waiting> {
    if state.stopping {
        return None;
    }
    let reason = match state.status {
        RoomStatus::AtTheGate => match state.gate.as_ref()?.facts.result {
            GateResult::Consensus => WaitingReason::ConsensusGate,
            GateResult::NoConsensus => WaitingReason::NoConsensusGate,
        },
        RoomStatus::Paused => match state.pause_reason? {
            PauseReason::Operator => return None,
            PauseReason::Budget => WaitingReason::BudgetReached,
            PauseReason::TreeChange => WaitingReason::TreeChange,
            PauseReason::TooFewAnswers => WaitingReason::TooFewAnswered,
            PauseReason::SynthesizerFailed => WaitingReason::SynthesizerFailed,
            PauseReason::Interrupted => WaitingReason::Interrupted,
            PauseReason::SaveFailed => WaitingReason::SaveFailed,
            PauseReason::FolderNotFound => WaitingReason::FolderNotFound,
        },
        RoomStatus::Running
        | RoomStatus::PlanSaved
        | RoomStatus::Discarded
        | RoomStatus::Stopped
        | RoomStatus::HandedOff => return None,
    };
    Some(Waiting { reason, since_ms: state.status_since_ms })
}

impl RoomView {
    /// Whether the room waits on the operator, and why (see `waiting_of`).
    pub fn waiting(&self) -> Option<Waiting> {
        waiting_of(&self.state)
    }
}

/// A room as the room manager reports it: its state, whether it waits and why, the plan its gate's
/// actions apply to once there is one, whether its spend has reached its budget (so the gate turns
/// off the actions the room manager refuses then), and its transcript.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Reported<'a> {
    #[serde(flatten)]
    state: &'a RoomState,
    waiting: Option<Waiting>,
    chosen_plan: Option<String>,
    budget_reached: bool,
    transcript: &'a [Entry],
}

impl Serialize for RoomView {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let chosen_plan = self.state.gate.as_ref().and_then(chosen_plan);
        let budget_reached = level(self.state.spent_usd(), self.state.budget_usd) == BudgetLevel::Reached;
        Reported { state: &self.state, waiting: self.waiting(), chosen_plan, budget_reached, transcript: &self.transcript }
            .serialize(serializer)
    }
}
