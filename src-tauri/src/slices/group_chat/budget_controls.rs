//! The room budget, through the room manager: the check each time a turn's spend arrives, and the
//! commands that change the budget or take the room to its gate from the budget pause. The room
//! budget is independent of Quay's daily spend limit: no room ever pauses on that.

use super::{Inner, RoomManager};
use crate::slices::group_chat::budget::{level, parse_budget, raised, BudgetLevel};
use crate::slices::group_chat::room::{
    Entry, GoingToGate, PauseReason, Phase, RoomId, RoomStatus, RoomView, TurnState,
};
use crate::slices::group_chat::rounds::closes_next;

/// Why a room paused at its budget can't simply resume.
pub(super) const BUDGET_HOLDS: &str =
    "The room has reached its budget: raise or clear the budget, go to the gate now, or stop the room.";

impl RoomManager {
    /// Sets the room budget of `id` to `budget`, as the tab sends it: dollars above $0 and at most
    /// $10,000, or null for No budget. Lowering it to the room's spend or below pauses a running room
    /// at once; raising or clearing it carries on a room paused at its budget.
    pub fn set_budget(&self, id: &str, budget: &serde_json::Value) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        let budget_usd = parse_budget(budget)?;
        let inner = &self.inner;
        let mut rooms = inner.rooms.lock();
        let room = rooms.get_mut(&id).ok_or_else(|| "That Group chat room isn't open.".to_string())?;
        if room.state.status.is_final() || room.state.stopping {
            return Err("The budget can't change once the room has ended.".to_string());
        }
        let now = (inner.clock)();
        let state = &mut room.state;
        state.budget_usd = budget_usd;
        // Spend already past 80% of the new budget gets no notice of its own: the operator set it
        state.budget_notice = level(state.spent_usd(), budget_usd) >= BudgetLevel::Notice;
        let mut entries = vec![Entry::BudgetSet { at_ms: now, budget_usd }];
        let holds = Inner::budget_holds(room);
        match (room.state.status, room.state.pause_reason) {
            (RoomStatus::Running, _) if holds => entries.push(inner.pause_for_budget(room, now)),
            (RoomStatus::Paused, Some(PauseReason::Budget)) if !holds => {
                room.state.status = RoomStatus::Running;
                room.state.pause_reason = None;
                room.state.status_since_ms = now;
                inner.keep(room, entries);
                inner.carry_on(&mut rooms, id, now);
                return Ok(rooms[&id].clone());
            }
            _ => {}
        }
        inner.keep(room, entries);
        Ok(room.clone())
    }

    /// Raises the budget of `id` by 50%, as the budget pause offers, and carries on the room when
    /// its spend is then under the budget.
    pub fn raise_budget(&self, id: &str) -> Result<RoomView, String> {
        let budget = self.room(id)?.state.budget_usd.ok_or_else(|| "The room has no budget to raise.".to_string())?;
        self.set_budget(id, &serde_json::json!(raised(budget)))
    }

    /// Takes the room `id`, paused at its budget, to its gate now: once the turns that were running
    /// finish, the Synthesizer runs one closing turn, the deadlock summary from the latest draft and
    /// the answers so far, or a first draft from the proposals when no draft exists, and the room
    /// goes to a No-consensus gate. The turns still waiting for a slot never run.
    pub fn go_to_gate_now(&self, id: &str) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        let inner = &self.inner;
        let mut rooms = inner.rooms.lock();
        let room = rooms.get_mut(&id).ok_or_else(|| "That Group chat room isn't open.".to_string())?;
        if !room.state.takes_controls() || room.state.pause_reason != Some(PauseReason::Budget) {
            return Err("Go to the gate now applies to a room paused at its budget.".to_string());
        }
        let now = (inner.clock)();
        inner.held.lock().remove(&id);
        let state = &mut room.state;
        state.turns.retain(|t| t.state != TurnState::Queued);
        state.status = RoomStatus::Running;
        state.pause_reason = None;
        state.status_since_ms = now;
        state.going_to_gate = Some(GoingToGate::AfterRunningTurns);
        let running = state.turns.iter().any(|t| t.state == TurnState::Running);
        inner.keep(room, vec![Entry::GoingToGate { at_ms: now }]);
        if !running {
            inner.go_on(&mut rooms, id, now);
        }
        Ok(rooms[&id].clone())
    }
}

impl Inner {
    /// Checks the budget of a room whose turn's spend has just arrived: posts the one notice at 80%,
    /// and at 100% pauses a running room the way Pause does. Returns the entries to keep.
    pub(super) fn spend_arrived(&self, room: &mut RoomView, at_ms: i64) -> Vec<Entry> {
        let state = &mut room.state;
        let Some(budget_usd) = state.budget_usd else { return Vec::new() };
        let spent_usd = state.spent_usd();
        let mut entries = Vec::new();
        let level = level(spent_usd, Some(budget_usd));
        if level >= BudgetLevel::Notice && !state.budget_notice {
            state.budget_notice = true;
            // Spend that passed both marks at once gets the budget reached notice alone
            if level == BudgetLevel::Notice {
                entries.push(Entry::BudgetNotice { at_ms, spent_usd, budget_usd });
            }
        }
        if state.status == RoomStatus::Running && Self::budget_holds(room) {
            entries.push(self.pause_for_budget(room, at_ms));
        }
        entries
    }

    /// Whether the room's budget keeps it from starting a turn: its spend reached the budget and its
    /// next turn would be no closing turn. A closing turn runs even over budget, so a room in one, on
    /// its way to the gate, or whose ended phase leads straight to the gate or the deadlock summary,
    /// is not held.
    pub(super) fn budget_holds(room: &RoomView) -> bool {
        let state = &room.state;
        if level(state.spent_usd(), state.budget_usd) != BudgetLevel::Reached
            || state.going_to_gate.is_some()
            || state.phase == Phase::Deadlock
            || state.gate.is_some()
        {
            return false;
        }
        let phase_over = state.turns.iter().all(|t| !matches!(t.state, TurnState::Queued | TurnState::Running));
        !(phase_over && closes_next(room))
    }

    /// Pauses the room at its budget the way Pause does: running turns finish and keep their
    /// replies, and the turns still queued for a slot are held. Returns the budget reached notice.
    pub(super) fn pause_for_budget(&self, room: &mut RoomView, at_ms: i64) -> Entry {
        let state = &mut room.state;
        let id = state.id;
        state.status = RoomStatus::Paused;
        state.pause_reason = Some(PauseReason::Budget);
        state.status_since_ms = at_ms;
        let withdrawn = self.pool.lock().withdraw(id);
        if !withdrawn.is_empty() {
            self.held.lock().entry(id).or_default().extend(withdrawn);
        }
        Entry::BudgetReached { at_ms, spent_usd: state.spent_usd(), budget_usd: state.budget_usd.unwrap_or_default() }
    }
}
