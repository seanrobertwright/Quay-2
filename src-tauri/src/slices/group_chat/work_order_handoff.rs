//! Handoff through the room manager: Approve and start work's second target, Submit as Machina
//! work orders. Only a gate action by the operator leads here.
//!
//! The Synthesizer resumes its session for one more read-only turn, a closing turn, that drafts a
//! work order for each task of the plan's Work breakdown. It runs through the worker pool like
//! every seat run, launched with its CLI's read-only flags, and runs even when the room's budget is
//! reached; its spend is counted. A reply that doesn't parse, or a run that fails, gets one more
//! run, the corrective re-prompt; after that Quay falls back to blank drafts, one per task. The
//! drafts are saved with the room when they arrive and on each change, and the room stays at its
//! gate until the operator confirms, so a restart comes back to the review list. Confirming submits
//! every draft not yet submitted, in task order, each dependency on a task becoming the id Machina
//! gave that task's work order; Machina's own admission checks still run. The room manager reaches
//! Machina only through the command's `submit` argument. Once every draft is in, the room is Handed
//! off to the work orders.
//!
//! Both the drafting turn and the submission are refused while the repository of the room's folder
//! has no approved Machina factory config; the room manager asks its factory check, which is one of
//! its parameters, before either, and the room stays at its gate as it was.
//!
//! A room that ends at its gate while its drafting turn is under way, by Discard, Save plan or Run in
//! one terminal, ends the turn with it: a run still waiting for a pool slot never starts, and one in
//! progress is killed and its reply thrown away.

use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;

use super::{Inner, RoomManager};
use crate::atomic_file::write_atomic;
use crate::slices::group_chat::adapters::{Cli, ParsedReply, Usage};
use crate::slices::group_chat::factory_check::{factory_refusal, FactoryConfig};
use crate::slices::group_chat::gate_plan::{chosen_plan, PICK_FIRST};
use super::handoff::brief_header;
use crate::slices::group_chat::room::{Handoff, HandoffTarget, RoomId, RoomStatus, RoomView, SYNTHESIZER_ID};
use crate::slices::group_chat::rounds;
use crate::slices::group_chat::work_orders::{
    check_drafts, check_title_length, drafting_prompt, drafting_reprompt, parse_drafts, team_cli, work_breakdown_tasks,
    DraftingState, WorkOrderDraft, WorkOrders, MAX_DRAFTING_RUNS,
};
use crate::slices::machina::supervisor::{MAX_BUDGET_USD, MAX_CORRECTIONS_LIMIT, MAX_OBJECTIVE_CHARS};
use super::controls::{already_handing_off, not_open};

/// The most allowed output paths one draft keeps, and the longest one, in characters.
const MAX_PATHS: usize = 100;
const MAX_PATH_CHARS: usize = 1_000;

/// The file, in the room's own storage folder, that holds the gate plan when it is too long to go
/// into a work order's objective.
pub const WORK_ORDER_PLAN_FILE: &str = "work-order-plan.md";

/// Why work orders are refused when the manager was made without a factory check.
const NO_FACTORY_CHECK: &str = "Quay can't check this repository's .machina/factory.json, so Machina can't take work orders here.";

/// Why the drafts can't be used once the room's plan changed after they were drafted.
const STALE: &str = "The plan changed since these work orders were drafted. Draft again to draft them from this plan.";

/// One draft as the tab sends it from the review list, before it is parsed.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftEdit {
    pub title: String,
    pub objective: String,
    pub allowed_output_paths: Vec<String>,
    pub depends_on: Vec<u32>,
    /// The CLI of the work order's author, as `Cli`'s JSON name.
    pub author: String,
    pub budget_usd: f64,
    pub max_corrections: u32,
}

/// One work order to submit to Machina, in the room's folder.
#[derive(Debug, Clone, PartialEq)]
pub struct WorkOrderSubmission {
    pub folder: String,
    pub title: String,
    /// The task's text and what the draft says to do, under the header of the brief, with the full
    /// gate plan attached.
    pub objective: String,
    pub allowed_output_paths: Vec<String>,
    /// The ids Machina gave the work orders of the tasks this one depends on.
    pub depends_on: Vec<String>,
    pub author: Cli,
    pub budget_usd: f64,
    pub max_corrections: u32,
}

/// Checks the budget and correction limit of work order `number`.
fn check_limits(number: usize, budget_usd: f64, max_corrections: u32) -> Result<(), String> {
    if !budget_usd.is_finite() || budget_usd <= 0.0 || budget_usd > MAX_BUDGET_USD {
        return Err(format!("Work order {number}'s budget must be more than $0 and at most ${MAX_BUDGET_USD}."));
    }
    if max_corrections > MAX_CORRECTIONS_LIMIT {
        return Err(format!("Work order {number}'s correction limit must be from 0 to {MAX_CORRECTIONS_LIMIT}."));
    }
    Ok(())
}

/// Parses `edit`, work order `number`, at the boundary. A draft being edited may still lack a title
/// or a path; those are checked when it is submitted.
fn parse_edit(number: usize, edit: DraftEdit) -> Result<WorkOrderDraft, String> {
    let author = Cli::from_id(&edit.author).ok_or_else(|| {
        format!("Work order {number}'s author \"{}\" isn't a CLI a work order can run on.", edit.author.chars().take(40).collect::<String>())
    })?;
    check_limits(number, edit.budget_usd, edit.max_corrections)?;
    check_title_length(number, &edit.title)?;
    if edit.objective.chars().count() > MAX_OBJECTIVE_CHARS {
        return Err(format!("Work order {number}'s objective is longer than {MAX_OBJECTIVE_CHARS} characters."));
    }
    if edit.allowed_output_paths.len() > MAX_PATHS || edit.allowed_output_paths.iter().any(|p| p.chars().count() > MAX_PATH_CHARS) {
        return Err(format!("Work order {number} has more than {MAX_PATHS} allowed output paths, or one longer than {MAX_PATH_CHARS} characters."));
    }
    Ok(WorkOrderDraft {
        title: edit.title,
        objective: edit.objective,
        allowed_output_paths: edit.allowed_output_paths,
        depends_on: edit.depends_on,
        author,
        budget_usd: edit.budget_usd,
        max_corrections: edit.max_corrections,
        submitted_id: None,
    })
}

/// The objective of work order `number` of `tasks`: the header of the brief, the task's text and
/// what the draft says to do, then the full gate plan, or, when that would make it longer than
/// Machina takes, where the plan is written.
fn objective(header: &str, tasks: &[String], number: usize, draft: &WorkOrderDraft, plan: &str, plan_path: &str) -> String {
    let task = tasks.get(number - 1).map(String::as_str).unwrap_or_default();
    let mut own = format!(
        "## Your work order: task {number} of {} in the Work breakdown\n\nThis work order covers this one task of the plan. \
         The other tasks are work orders of their own.\n\n{task}\n\n",
        tasks.len()
    );
    if !draft.objective.trim().is_empty() {
        own.push_str(&format!("{}\n\n", draft.objective.trim()));
    }
    let whole = format!("{header}{own}---\n\n## The full gate plan\n\n{plan}");
    if whole.chars().count() <= MAX_OBJECTIVE_CHARS {
        return whole;
    }
    format!("{header}{own}---\n\n## The full gate plan\n\nThe gate plan is too long to include here. Read it in full first, at {plan_path}.")
}

impl RoomManager {
    /// Submit as Machina work orders, first step: the Synthesizer's drafting turn for the plan at
    /// room `id`'s gate, or Draft again for a fresh one. The room stays at its gate. Refused for a
    /// room that isn't at its gate, at a No-consensus gate until the operator picks, for a plan whose
    /// Work breakdown has no numbered task, while a drafting turn or a submission is under way, and
    /// once a work order was submitted. Refused first while the factory config isn't approved.
    pub fn draft_work_orders(&self, id: &str) -> Result<RoomView, String> {
        self.check_factory(id)?;
        let room_id = RoomId::parse(id)?;
        let inner = &self.inner;
        let mut rooms = inner.rooms.lock();
        let room = rooms.get_mut(&room_id).ok_or_else(not_open)?;
        let plan = gate_plan(room)?;
        let tasks = work_breakdown_tasks(&plan);
        if tasks.is_empty() {
            return Err("The plan's Work breakdown lists no numbered task, so there is nothing to draft.".to_string());
        }
        if inner.handing_off.lock().contains(&room_id) {
            return Err(already_handing_off());
        }
        let before = room.state.work_orders.take();
        let refusal = match &before {
            Some(w) if w.state == DraftingState::Drafting => Some("The Synthesizer is drafting the work orders already."),
            Some(w) if w.drafts.iter().any(|d| d.submitted_id.is_some()) => {
                Some("Some of these work orders were submitted already, so they can't be drafted again. Submit sends the rest.")
            }
            _ => None,
        };
        if let Some(refusal) = refusal {
            room.state.work_orders = before;
            return Err(refusal.to_string());
        }
        // Draft again keeps the drafts on show until the fresh ones arrive
        let drafts = before.filter(|w| w.plan == plan).map(|w| w.drafts).unwrap_or_default();
        let prompt = drafting_prompt(&tasks);
        room.state.work_orders = Some(WorkOrders { state: DraftingState::Drafting, plan, tasks, drafts, runs: 1, fell_back: None, running_since_ms: None });
        let request = rounds::request(&room.state, &room.state.synthesizer, &prompt);
        let (phase, round) = (room.state.phase, room.state.round);
        inner.keep(room, Vec::new());
        inner.queue_runs(&mut rooms, room_id, phase, round, vec![(SYNTHESIZER_ID.to_string(), request)]);
        Ok(rooms[&room_id].clone())
    }

    /// Keeps the operator's edit of room `id`'s work order drafts, one per task, parsed at the
    /// boundary. A draft already submitted keeps what was submitted.
    pub fn edit_work_orders(&self, id: &str, edits: Vec<DraftEdit>) -> Result<RoomView, String> {
        let room_id = RoomId::parse(id)?;
        let inner = &self.inner;
        let mut rooms = inner.rooms.lock();
        let room = rooms.get_mut(&room_id).ok_or_else(not_open)?;
        let plan = gate_plan(room)?;
        if inner.handing_off.lock().contains(&room_id) {
            return Err(already_handing_off());
        }
        let orders = ready_drafts(room, &plan)?;
        if edits.len() != orders.tasks.len() {
            return Err(format!("There are {} work order drafts, but the Work breakdown has {} tasks.", edits.len(), orders.tasks.len()));
        }
        let mut drafts = edits.into_iter().enumerate().map(|(at, e)| parse_edit(at + 1, e)).collect::<Result<Vec<_>, _>>()?;
        for (draft, kept) in drafts.iter_mut().zip(&orders.drafts) {
            if kept.submitted_id.is_some() {
                *draft = kept.clone();
            }
        }
        let orders = room.state.work_orders.as_mut().expect("ready drafts");
        orders.drafts = drafts;
        inner.keep(room, Vec::new());
        Ok(room.clone())
    }

    /// Submit as Machina work orders, confirmed: submits each of room `id`'s drafts not yet
    /// submitted, in task order, through `submit`, which answers the id Machina gave it. Every draft
    /// is checked first, and none is submitted while one fails its check. A submission Machina
    /// refuses stops there: the drafts before it stay submitted and the room stays at its gate, so
    /// Submit again sends only the rest. Once every draft is in, the room is Handed off to the work
    /// orders. Refused first, with nothing submitted, while the factory config isn't approved.
    pub fn hand_off_to_work_orders(
        &self,
        id: &str,
        mut submit: impl FnMut(&WorkOrderSubmission) -> Result<String, String>,
    ) -> Result<RoomView, String> {
        self.check_factory(id)?;
        let room_id = RoomId::parse(id)?;
        let inner = &self.inner;
        let (orders, header, folder) = {
            let rooms = inner.rooms.lock();
            let room = rooms.get(&room_id).ok_or_else(not_open)?;
            let plan = gate_plan(room)?;
            let orders = ready_drafts(room, &plan)?.clone();
            let checked = check_drafts(orders.drafts.iter().map(WorkOrderDraft::as_parsed).collect(), orders.tasks.len())?;
            for (at, draft) in orders.drafts.iter().enumerate() {
                check_limits(at + 1, draft.budget_usd, draft.max_corrections)?;
            }
            let mut orders = orders;
            for (draft, parsed) in orders.drafts.iter_mut().zip(checked) {
                draft.title = parsed.title;
                draft.allowed_output_paths = parsed.allowed_output_paths;
                draft.depends_on = parsed.depends_on;
            }
            let mut handing_off = inner.handing_off.lock();
            if handing_off.contains(&room_id) {
                return Err(already_handing_off());
            }
            handing_off.push(room_id);
            (orders, brief_header(room), room.state.folder.clone())
        };
        let submitted = self.submit_each(room_id, &orders, &header, &folder, &mut submit);
        let mut rooms = inner.rooms.lock();
        inner.handing_off.lock().retain(|r| *r != room_id);
        let work_order_ids = submitted?;
        let room = rooms.get_mut(&room_id).ok_or_else(not_open)?;
        if room.state.status != RoomStatus::AtTheGate {
            return Err(format!(
                "The work orders were submitted, but the room had already ended as {}; it stays as it ended.",
                room.state.status.words()
            ));
        }
        let now = (inner.clock)();
        room.state.handoff = Some(Handoff { at_ms: now, target: HandoffTarget::WorkOrders { work_order_ids } });
        inner.end_at_gate(room, RoomStatus::HandedOff, now);
        inner.keep(room, Vec::new());
        Ok(room.clone())
    }

    /// Refuses unless the repository of room `id`'s folder has an approved factory config. The check
    /// runs git, so it runs with the rooms unlocked.
    fn check_factory(&self, id: &str) -> Result<(), String> {
        let folder = self.room(id)?.state.folder;
        let check = self.inner.factory_check.as_ref().ok_or_else(|| NO_FACTORY_CHECK.to_string())?;
        let config = check.config(Path::new(&folder))?;
        match factory_refusal(config == FactoryConfig::Missing, config == FactoryConfig::Approved) {
            Some(refusal) => Err(refusal.to_string()),
            None => Ok(()),
        }
    }

    /// Submits each of `orders`' drafts not yet submitted, in task order, and records each id
    /// Machina gives with the room as it comes. Returns every work order's id, in task order.
    fn submit_each(
        &self,
        room_id: RoomId,
        orders: &WorkOrders,
        header: &str,
        folder: &str,
        submit: &mut impl FnMut(&WorkOrderSubmission) -> Result<String, String>,
    ) -> Result<Vec<String>, String> {
        let plan_file = self.inner.store.room_dir(&room_id).join(WORK_ORDER_PLAN_FILE);
        let plan_path = plan_file.display().to_string();
        let mut ids: HashMap<u32, String> = HashMap::new();
        let mut plan_written = false;
        for (at, draft) in orders.drafts.iter().enumerate() {
            let number = at + 1;
            if let Some(done) = &draft.submitted_id {
                ids.insert(number as u32, done.clone());
                continue;
            }
            let objective = objective(header, &orders.tasks, number, draft, &orders.plan, &plan_path);
            if !plan_written && !objective.contains(&orders.plan) {
                write_atomic(&plan_file, orders.plan.as_bytes())
                    .map_err(|e| format!("The gate plan couldn't be written to {plan_path}: {e}"))?;
                plan_written = true;
            }
            let submission = WorkOrderSubmission {
                folder: folder.to_string(),
                title: draft.title.clone(),
                objective,
                allowed_output_paths: draft.allowed_output_paths.clone(),
                depends_on: draft.depends_on.iter().filter_map(|d| ids.get(d).cloned()).collect(),
                author: draft.author,
                budget_usd: draft.budget_usd,
                max_corrections: draft.max_corrections,
            };
            let id = submit(&submission).map_err(|e| {
                let before = if number == 1 { "" } else { " The ones before it were submitted." };
                format!("Work order {number} couldn't be submitted: {e}{before} The room stays at the gate, and Submit sends the rest.")
            })?;
            ids.insert(number as u32, id.clone());
            let mut rooms = self.inner.rooms.lock();
            if let Some(room) = rooms.get_mut(&room_id) {
                if let Some(kept) = room.state.work_orders.as_mut().and_then(|w| w.drafts.get_mut(at)) {
                    kept.submitted_id = Some(id);
                }
                self.inner.keep(room, Vec::new());
            }
        }
        Ok((1..=orders.drafts.len() as u32).filter_map(|n| ids.get(&n).cloned()).collect())
    }
}

/// The plan at `room`'s gate, which the work orders are drafted from. Refused for a room that isn't
/// at its gate, and at a No-consensus gate until the operator picks.
fn gate_plan(room: &RoomView) -> Result<String, String> {
    if room.state.status != RoomStatus::AtTheGate {
        return Err("Work starts only from the gate.".to_string());
    }
    let gate = room.state.gate.as_ref().ok_or_else(|| "Work starts only from the gate.".to_string())?;
    chosen_plan(gate).ok_or_else(|| PICK_FIRST.to_string())
}

/// `room`'s drafts in the review list, drafted from `plan`.
fn ready_drafts<'a>(room: &'a RoomView, plan: &str) -> Result<&'a WorkOrders, String> {
    let orders = room.state.work_orders.as_ref().ok_or_else(|| "No work orders were drafted yet.".to_string())?;
    if orders.state == DraftingState::Drafting {
        return Err("The Synthesizer is still drafting the work orders.".to_string());
    }
    if orders.plan != plan {
        return Err(STALE.to_string());
    }
    Ok(orders)
}

impl Inner {
    /// Ends the Synthesizer's drafting turn of room `id`, at its gate, with its reply or why its run
    /// failed, and what a failed run spent when its CLI still reported it. The turn's spend counts
    /// toward the room and goes through the budget check any turn's spend does: crossing 80% posts the
    /// one budget notice, and the budget never pauses the room at its gate. Drafts that parse go to
    /// the review list; otherwise the turn gets its one corrective re-prompt, and after that the
    /// review list gets blank drafts, one per task. A result the room isn't drafting for is
    /// dropped. Called with the rooms locked.
    pub(super) fn end_drafting_turn(
        self: &std::sync::Arc<Self>,
        rooms: &mut HashMap<RoomId, RoomView>,
        id: RoomId,
        seat_id: &str,
        result: Result<ParsedReply, String>,
        spent: Option<Usage>,
    ) {
        let Some(room) = rooms.get_mut(&id) else { return };
        let drafting = room.state.work_orders.as_ref().is_some_and(|w| w.state == DraftingState::Drafting);
        if !drafting || seat_id != SYNTHESIZER_ID {
            return;
        }
        let tasks = room.state.work_orders.as_ref().map(|w| w.tasks.clone()).unwrap_or_default();
        let parsed = match result {
            Ok(reply) => {
                let seat = &mut room.state.synthesizer;
                seat.spend.add_run(seat.cli, &reply.session_id, &reply.usage);
                seat.session_id = Some(reply.session_id.clone());
                parse_drafts(&reply.text, tasks.len())
            }
            Err(reason) => {
                if let Some(usage) = &spent {
                    rounds::count_failed_run(&mut room.state, SYNTHESIZER_ID, usage);
                }
                Err(reason)
            }
        };
        let author = team_cli(&room.state.seats, room.state.synthesizer.cli);
        let Some(orders) = room.state.work_orders.as_mut() else { return };
        orders.run_ended();
        let again = match parsed {
            Ok(drafts) => {
                orders.drafts = drafts.into_iter().map(|d| WorkOrderDraft::from_parsed(d, author)).collect();
                orders.state = DraftingState::Ready;
                orders.fell_back = None;
                None
            }
            Err(reason) if orders.runs < MAX_DRAFTING_RUNS => {
                orders.runs += 1;
                Some(drafting_reprompt(&reason, &tasks))
            }
            Err(reason) => {
                orders.drafts = tasks.iter().map(|_| WorkOrderDraft::blank(author)).collect();
                orders.state = DraftingState::Ready;
                orders.fell_back = Some(format!(
                    "The Synthesizer's drafts couldn't be used: {reason} Quay made a blank draft for each task, for you to fill in."
                ));
                None
            }
        };
        if let Some(orders) = room.state.work_orders.as_mut().filter(|o| o.state == DraftingState::Ready) {
            orders.runs = 0;
        }
        let request = again.map(|prompt| rounds::request(&room.state, &room.state.synthesizer, &prompt));
        let (phase, round) = (room.state.phase, room.state.round);
        let entries = self.spend_arrived(room, (self.clock)());
        self.keep(room, entries);
        if let Some(request) = request {
            self.queue_runs(rooms, id, phase, round, vec![(SYNTHESIZER_ID.to_string(), request)]);
        }
    }
}
