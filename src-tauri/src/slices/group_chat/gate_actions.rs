//! The gate's actions, through the room manager. The room waits at its gate with no timeout and runs
//! no turn until the operator acts. At a No-consensus gate the operator first picks the leading
//! draft or a competing option, and every action here applies to that pick; until then each is
//! refused. Discard, in `manager.rs`, needs no pick.
//!
//! - **Edit** keeps the operator's unfinished edit with the room; the plan itself is untouched until
//!   the edit is approved as edited, which the facts record and no seat reviews, or sent to Review.
//! - **Send to Review** and **Another round** each grant exactly one extra round, and are refused
//!   while the room's spend has reached its budget.
//! - **Save plan** writes the plan to the file the operator confirmed and ends the room as Plan
//!   saved; **Discard** (in `manager.rs`) ends it as Discarded.

use std::collections::HashMap;
use std::path::Path;

use super::controls::{join_interjections, not_open};
use super::{Inner, RoomManager};
use crate::slices::group_chat::budget::{level, BudgetLevel};
use crate::slices::group_chat::failed_turns::bench_turns;
use crate::slices::group_chat::gate_plan::{choose, chosen_plan, parse_plan_edit, PlanChoice, PlanSource, PICK_FIRST};
use crate::slices::group_chat::interjections::parse_interjection;
use crate::slices::group_chat::replies::parse_draft;
use crate::slices::group_chat::room::{Entry, ExtraRoundAction, Gate, Phase, RoomId, RoomStatus, RoomView};
use crate::slices::group_chat::rounds::{extra_round, Run};

impl Inner {
    /// Ends `room` at its gate as `status` at `now`, the one way every gate action that ends a room
    /// does it: a work order drafting turn under way ends with the room, its run never starting or
    /// killed and its reply thrown away. Called with the rooms locked.
    pub(super) fn end_at_gate(&self, room: &mut RoomView, status: RoomStatus, now: i64) {
        room.state.status = status;
        room.state.status_since_ms = now;
        if let Some(orders) = room.state.work_orders.as_mut() {
            orders.run_ended();
        }
        self.cancel_runs(room.state.id);
    }
}

/// Why Another round and Send to Review are off while the room's spend has reached its budget.
pub const BUDGET_REACHED: &str = "The room has reached its budget: raise or clear the budget first.";

/// Why Send to Review and Approve as edited are off with no edit.
const NO_EDIT: &str = "Edit the plan first: there is no edit to send.";

impl RoomManager {
    /// Picks, at the No-consensus gate of room `id`, the leading draft or a competing option as the
    /// plan the gate's actions apply to. The facts record the pick. A pick can be changed until an
    /// action is taken.
    pub fn choose_plan(&self, id: &str, choice: PlanChoice) -> Result<RoomView, String> {
        self.at_gate(id, |room, _| {
            let gate = room.state.gate.as_mut().ok_or_else(only_at_gate)?;
            gate.facts.plan = Some(choose(gate, choice)?);
            Ok(Vec::new())
        })
    }

    /// Keeps `text` as the operator's unfinished edit of the plan of room `id`, saved with the room.
    /// The plan itself is untouched.
    pub fn save_plan_edit(&self, id: &str, text: &str) -> Result<RoomView, String> {
        let text = parse_plan_edit(text)?;
        self.at_gate(id, |room, _| {
            picked(room)?;
            room.state.plan_edit = Some(text);
            Ok(Vec::new())
        })
    }

    /// Throws away the unfinished edit of the plan of room `id`. The plan is as it was.
    pub fn throw_away_plan_edit(&self, id: &str) -> Result<RoomView, String> {
        self.at_gate(id, |room, _| {
            room.state.plan_edit = None;
            Ok(Vec::new())
        })
    }

    /// Approves the edit of the plan of room `id` as edited: it becomes the gate plan, the facts
    /// record that the operator edited it, and no seat reviews it. The room stays at its gate.
    pub fn approve_edit(&self, id: &str) -> Result<RoomView, String> {
        self.at_gate(id, |room, _| {
            picked(room)?;
            let edit = room.state.plan_edit.clone().ok_or_else(|| NO_EDIT.to_string())?;
            let draft = parse_draft(&edit, &room.state.setup.problem)
                .map_err(|e| format!("The edited plan can't be approved: {e}"))?;
            let gate = room.state.gate.as_mut().ok_or_else(only_at_gate)?;
            gate.plan = draft.plan;
            gate.facts.plan = Some(PlanSource::EditedByOperator);
            room.state.plan_edit = None;
            Ok(Vec::new())
        })
    }

    /// Sends the edit of the plan of room `id` straight into a Review, as if the Synthesizer had
    /// written it: one extra round, after which the room returns to its gate.
    pub fn send_to_review(&self, id: &str) -> Result<RoomView, String> {
        self.leave_gate(id, |room, now| {
            let from_gate = picked(room)?.facts.result;
            let edit = room.state.plan_edit.clone().ok_or_else(|| NO_EDIT.to_string())?;
            budget_allows(room)?;
            let draft = parse_draft(&edit, &room.state.setup.problem)
                .map_err(|e| format!("The edited plan can't go to Review: {e}"))?;
            room.state.plan_edit = None;
            let round = room.state.round + 1;
            let (entries, runs) = extra_round::send_to_review(room, draft, now);
            let mut all = vec![Entry::ExtraRound { at_ms: now, round, action: ExtraRoundAction::SendToReview, from_gate }];
            all.extend(entries);
            Ok((all, runs))
        })
    }

    /// Another round for room `id`: the operator's answer to "What should change?" becomes an
    /// interjection, and the room goes back to Synthesis, then Review, for one extra round.
    pub fn another_round(&self, id: &str, what_should_change: &str) -> Result<RoomView, String> {
        let text = parse_interjection(what_should_change)?;
        self.leave_gate(id, |room, now| {
            let gate = picked(room)?;
            budget_allows(room)?;
            let from_gate = gate.facts.result;
            let pick = extra_round::pick_note(gate);
            let round = room.state.round + 1;
            let (entries, runs) = extra_round::another_round(room, pick, now);
            room.state.pending_interjections.push(text.clone());
            let mut all = vec![
                Entry::ExtraRound { at_ms: now, round, action: ExtraRoundAction::AnotherRound, from_gate },
                Entry::Interjection { at_ms: now, phase: Phase::Synthesis, round, text },
            ];
            all.extend(entries);
            Ok((all, runs))
        })
    }

    /// Refuses, with why, a Save plan that `save_plan_to` would refuse for room `id` as it is now,
    /// so a save dialog never opens for nothing.
    pub fn check_save_plan(&self, id: &str) -> Result<(), String> {
        let room = self.room(id)?;
        if room.state.status != RoomStatus::AtTheGate {
            return Err(only_at_gate());
        }
        picked(&room).map(|_| ())
    }

    /// Save plan: writes the plan of room `id` as Markdown to `path`, the file the operator
    /// confirmed in a save dialog, with Plan saved as the status in its header, then ends the room
    /// as Plan saved. A work order drafting turn under way ends with the room: its run never
    /// starts, or is killed.
    pub fn save_plan_to(&self, id: &str, path: &Path) -> Result<RoomView, String> {
        self.check_save_plan(id)?;
        self.export_plan_as(id, RoomStatus::PlanSaved, path)?;
        self.at_gate(id, |room, now| {
            self.inner.end_at_gate(room, RoomStatus::PlanSaved, now);
            Ok(Vec::new())
        })
    }

    /// Changes room `id`, which must be at its gate, with `change`, then keeps the entries it
    /// returns, saves the room and reports it.
    fn at_gate(
        &self,
        id: &str,
        change: impl FnOnce(&mut RoomView, i64) -> Result<Vec<Entry>, String>,
    ) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        let mut rooms = self.inner.rooms.lock();
        let (room, entries) = change_at_gate(&mut rooms, &id, (self.inner.clock)(), change)?;
        self.inner.keep(room, entries);
        Ok(room.clone())
    }

    /// Takes room `id` from its gate into an extra round that `start` sets up, and queues the
    /// round's first runs with the interjections waiting for them.
    fn leave_gate(
        &self,
        id: &str,
        start: impl FnOnce(&mut RoomView, i64) -> Result<(Vec<Entry>, Vec<Run>), String>,
    ) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        let inner = &self.inner;
        let mut rooms = inner.rooms.lock();
        let (room, (mut entries, mut runs)) = change_at_gate(&mut rooms, &id, (inner.clock)(), start)?;
        bench_turns(&mut room.state, &mut runs);
        join_interjections(&mut room.state, &mut entries, &mut runs);
        inner.keep(room, entries);
        let (phase, round) = (room.state.phase, room.state.round);
        inner.queue_runs(&mut rooms, id, phase, round, runs);
        Ok(rooms[&id].clone())
    }
}

/// Applies `change` at `now` to a copy of room `id`, which must be at its gate, and swaps the copy in
/// only when `change` succeeds, so a refused action leaves the room as it was.
fn change_at_gate<'a, T>(
    rooms: &'a mut HashMap<RoomId, RoomView>,
    id: &RoomId,
    now: i64,
    change: impl FnOnce(&mut RoomView, i64) -> Result<T, String>,
) -> Result<(&'a mut RoomView, T), String> {
    let room = rooms.get_mut(id).ok_or_else(not_open)?;
    if room.state.status != RoomStatus::AtTheGate {
        return Err(only_at_gate());
    }
    let mut changed = room.clone();
    let out = change(&mut changed, now)?;
    *room = changed;
    Ok((room, out))
}

/// The gate of `room` once the plan its actions apply to is settled: at a No-consensus gate, once
/// the operator picked.
fn picked(room: &RoomView) -> Result<&Gate, String> {
    let gate = room.state.gate.as_ref().ok_or_else(only_at_gate)?;
    match chosen_plan(gate) {
        Some(_) => Ok(gate),
        None => Err(PICK_FIRST.to_string()),
    }
}

/// Refuses a gate action that runs turns while the room's spend has reached its budget.
fn budget_allows(room: &RoomView) -> Result<(), String> {
    match level(room.state.spent_usd(), room.state.budget_usd) {
        BudgetLevel::Reached => Err(BUDGET_REACHED.to_string()),
        _ => Ok(()),
    }
}

fn only_at_gate() -> String {
    "This applies only at the gate.".to_string()
}
