//! Submit as Machina work orders, through the room manager: Approve and start work's second target.
//! Built over a scripted fake seat runner, a fake clock, a clean fake working tree, a fake factory
//! check and a temporary folder, and driven with the commands the tab sends. Submitting is the command's own argument, a
//! recorder here, so no test reaches Machina or starts a real CLI.

use std::path::Path;
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};

use crate::slices::group_chat::adapters::{Cli, ParsedReply};
use crate::slices::group_chat::budget::NOTICE_SHARE;
use crate::slices::group_chat::room::{Entry, HandoffTarget, RoomStatus, RoomView};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::slices::group_chat::work_orders::{DraftingState, WorkOrderDraft, DEFAULT_BUDGET_USD, DEFAULT_MAX_CORRECTIONS};
use crate::test_support::TempDir;

use crate::slices::group_chat::factory_check::{factory_refusal, FactoryConfig};
use super::test_fakes::{CleanTree, FakeFactory, NOW};
use super::test_support::{claude_seats, wait_for, watched_manager, watched_manager_checking, Asked, Scripted};
use super::work_order_handoff::{DraftEdit, WorkOrderSubmission};
use super::RoomManager;

const TASK_1: &str = "Cache the dependencies.";
const TASK_2: &str = "Split the test job.";

fn plan_draft() -> String {
    format!(
        "## Problem\n\nx\n\n## Agreed approach\n\nCache and split.\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. {TASK_1}\n2. {TASK_2}\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
         ## Open disagreements\n\nNone"
    )
}

const GOOD: &str = r#"```json
[{"title":"Cache deps","objective":"Key the cache on the lockfile.","allowed_output_paths":["ci/cache.yml"],"depends_on":[]},
 {"title":"Split tests","objective":"Two jobs.","allowed_output_paths":["ci/test.yml","scripts/**"],"depends_on":[1]}]
```"#;

/// A seat runner that answers the work order drafting turn with `drafts`, given how many drafting
/// runs came before, and every other run as a room of agreeing seats does.
struct Drafting {
    room: Arc<Scripted>,
    drafts: Box<dyn Fn(usize) -> String + Send + Sync>,
    prompts: Mutex<Vec<SeatRunRequest>>,
}

impl Drafting {
    fn new(drafts: impl Fn(usize) -> String + Send + Sync + 'static) -> Arc<Self> {
        let room = Scripted::new(|what, n| match what {
            Asked::Proposal => format!("PROPOSAL-{n}"),
            Asked::Synthesis(_) => plan_draft(),
            Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
            Asked::Deadlock => String::new(),
        });
        Arc::new(Drafting { room, drafts: Box::new(drafts), prompts: Mutex::new(Vec::new()) })
    }

    /// Every drafting run so far, in order.
    fn drafting_runs(&self) -> Vec<SeatRunRequest> {
        self.prompts.lock().unwrap().clone()
    }
}

impl SeatRunner for Drafting {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        if !request.prompt.contains("Machina work order") {
            return self.room.run(request);
        }
        let n = {
            let mut prompts = self.prompts.lock().unwrap();
            prompts.push(request.clone());
            prompts.len() - 1
        };
        let mut reply = self.room.run(SeatRunRequest { prompt: "PROPOSAL".to_string(), ..request })?;
        reply.text = (self.drafts)(n);
        // Above every running total the room's other runs reported, so the turn's own share is more than nothing
        reply.usage.cost_usd = Some(1.0);
        if reply.text.is_empty() {
            return Err("The run failed.".to_string());
        }
        Ok(reply)
    }
}

fn at_gate(id: &str) -> impl Fn(&RoomView) -> bool + '_ {
    move |v| v.state.id.to_string() == id && v.state.status == RoomStatus::AtTheGate
}

fn drafted(id: &str) -> impl Fn(&RoomView) -> bool + '_ {
    move |v| {
        v.state.id.to_string() == id && v.state.work_orders.as_ref().is_some_and(|w| w.state == DraftingState::Ready)
    }
}

/// A room of two Claude participants at its gate, and its id.
fn room_at_gate(storage: &Path, project: &Path, runner: Arc<Drafting>) -> (RoomManager, Receiver<RoomView>, String) {
    let (rooms, changes) = watched_manager(storage, runner, Arc::new(|| NOW));
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate(&id));
    (rooms, changes, id)
}

fn edits(drafts: &[WorkOrderDraft]) -> Vec<DraftEdit> {
    drafts
        .iter()
        .map(|d| DraftEdit {
            title: d.title.clone(),
            objective: d.objective.clone(),
            allowed_output_paths: d.allowed_output_paths.clone(),
            depends_on: d.depends_on.clone(),
            author: d.author.adapter().id.to_string(),
            budget_usd: d.budget_usd,
            max_corrections: d.max_corrections,
        })
        .collect()
}

/// A submitter that records each submission and answers with `answers`, one per submission in
/// turn; past the last it admits the work order as `WO-<n>`.
#[derive(Default)]
struct Machina {
    submitted: Mutex<Vec<WorkOrderSubmission>>,
    answers: Mutex<Vec<Result<String, String>>>,
}

impl Machina {
    fn submit(&self, submission: &WorkOrderSubmission) -> Result<String, String> {
        let mut submitted = self.submitted.lock().unwrap();
        submitted.push(submission.clone());
        let mut answers = self.answers.lock().unwrap();
        if answers.is_empty() {
            Ok(format!("WO-{}", submitted.len()))
        } else {
            answers.remove(0)
        }
    }

    fn submitted(&self) -> Vec<WorkOrderSubmission> {
        self.submitted.lock().unwrap().clone()
    }
}

#[test]
fn the_synthesizer_drafts_one_work_order_per_task_in_a_read_only_turn_and_the_room_stays_at_the_gate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|_| GOOD.to_string());
    let (rooms, changes, id) = room_at_gate(&storage, &project, runner.clone());
    let session = rooms.room(&id).unwrap().state.synthesizer.session_id.clone();

    rooms.draft_work_orders(&id).unwrap();
    let view = wait_for(&changes, drafted(&id));

    assert_eq!(view.state.status, RoomStatus::AtTheGate, "nothing is submitted until the operator confirms");
    let runs = runner.drafting_runs();
    assert_eq!(runs.len(), 1, "one turn");
    assert_eq!(runs[0].resume, session, "it resumes the Synthesizer's session");
    assert!(runs[0].prompt.contains(TASK_1) && runs[0].prompt.contains(TASK_2), "the prompt lists the tasks");
    assert!(runs[0].prompt.contains("read-only"), "the prompt says the turn is read-only");
    let orders = view.state.work_orders.clone().unwrap();
    assert_eq!(orders.tasks, vec![TASK_1.to_string(), TASK_2.to_string()]);
    assert_eq!(orders.drafts.len(), 2);
    assert_eq!(orders.drafts[1].title, "Split tests");
    assert_eq!(orders.drafts[1].allowed_output_paths, vec!["ci/test.yml".to_string(), "scripts/**".to_string()]);
    assert_eq!(orders.drafts[1].depends_on, vec![1]);
    for draft in &orders.drafts {
        assert_eq!(draft.author, Cli::Claude, "the author is the team CLI");
        assert_eq!(draft.budget_usd, DEFAULT_BUDGET_USD);
        assert_eq!(draft.max_corrections, DEFAULT_MAX_CORRECTIONS);
    }
    assert!(orders.fell_back.is_none());

    // The drafts are saved with the room: a restart comes back at the gate with them
    drop(rooms);
    let (again, _changes) = watched_manager(&storage, runner, Arc::new(|| NOW));
    let back = again.room(&id).unwrap();
    assert_eq!(back.state.status, RoomStatus::AtTheGate);
    assert_eq!(back.state.work_orders.unwrap().drafts, orders.drafts);
}

#[test]
fn the_drafting_turn_is_a_closing_turn_that_runs_while_the_budget_is_reached_and_its_spend_counts() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|_| GOOD.to_string());
    let (rooms, changes, id) = room_at_gate(&storage, &project, runner.clone());
    rooms.set_budget(&id, Some(0.01)).unwrap();
    let spent = rooms.room(&id).unwrap().state.spent_usd();
    assert!(spent >= 0.01, "the budget is reached");

    rooms.draft_work_orders(&id).unwrap();
    let view = wait_for(&changes, drafted(&id));

    assert_eq!(runner.drafting_runs().len(), 1);
    assert_eq!(view.state.work_orders.as_ref().unwrap().drafts.len(), 2);
    assert!(view.state.spent_usd() > spent, "the closing turn's spend is counted");
    assert_eq!(view.state.status, RoomStatus::AtTheGate, "the budget doesn't pause a room at its gate");
}

#[test]
fn a_drafting_turn_that_carries_the_spend_past_80_percent_posts_the_one_budget_notice() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|_| GOOD.to_string());
    let (rooms, changes, id) = room_at_gate(&storage, &project, runner.clone());
    // 80% of $1.20 is $0.96: the room is short of it at the gate, and the drafting turn's $1 run carries it past
    let budget = 1.2;
    rooms.set_budget(&id, Some(budget)).unwrap();
    let spent = rooms.room(&id).unwrap().state.spent_usd();
    assert!(spent < budget * NOTICE_SHARE, "the room is under 80% at the gate: {spent}");

    rooms.draft_work_orders(&id).unwrap();
    let view = wait_for(&changes, drafted(&id));

    let after = view.state.spent_usd();
    assert!(after >= budget * NOTICE_SHARE && after < budget, "the drafting turn carries the room past 80% and short of 100%: {after}");
    let notices: Vec<_> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::BudgetNotice { spent_usd, budget_usd, .. } => Some((*spent_usd, *budget_usd)),
            _ => None,
        })
        .collect();
    assert_eq!(notices, vec![(after, budget)], "one notice, posted with the drafting turn's spend");
    assert_eq!(view.state.status, RoomStatus::AtTheGate);
}

#[test]
fn a_bad_reply_gets_one_corrective_re_prompt() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|n| if n == 0 { "Here you go: no JSON at all.".to_string() } else { GOOD.to_string() });
    let (rooms, changes, id) = room_at_gate(&storage, &project, runner.clone());

    rooms.draft_work_orders(&id).unwrap();
    let view = wait_for(&changes, drafted(&id));

    let runs = runner.drafting_runs();
    assert_eq!(runs.len(), 2, "one re-prompt");
    assert!(runs[1].prompt.contains("no JSON list"), "the re-prompt says what was wrong: {}", runs[1].prompt);
    let orders = view.state.work_orders.unwrap();
    assert_eq!(orders.drafts[0].title, "Cache deps");
    assert!(orders.fell_back.is_none());
}

#[test]
fn after_a_second_bad_reply_quay_falls_back_to_blank_drafts_one_per_task() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let cycle = r#"[{"title":"A","objective":"a","allowed_output_paths":["a"],"depends_on":[2]},{"title":"B","objective":"b","allowed_output_paths":["b"],"depends_on":[1]}]"#;
    let runner = Drafting::new(move |n| if n == 0 { String::new() } else { cycle.to_string() });
    let (rooms, changes, id) = room_at_gate(&storage, &project, runner.clone());

    rooms.draft_work_orders(&id).unwrap();
    let view = wait_for(&changes, drafted(&id));

    assert_eq!(runner.drafting_runs().len(), 2, "no third run");
    let orders = view.state.work_orders.unwrap();
    assert_eq!(orders.drafts.len(), 2, "one blank draft per task");
    for draft in &orders.drafts {
        assert!(draft.title.is_empty() && draft.allowed_output_paths.is_empty() && draft.depends_on.is_empty());
        assert_eq!(draft.author, Cli::Claude);
    }
    assert!(orders.fell_back.unwrap().contains("cycle"), "it says why");
    assert_eq!(view.state.status, RoomStatus::AtTheGate);
}

#[test]
fn edits_are_saved_with_the_room_and_draft_again_asks_for_a_fresh_turn() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|n| GOOD.replace("Cache deps", &format!("Cache deps {n}")));
    let (rooms, changes, id) = room_at_gate(&storage, &project, runner.clone());
    rooms.draft_work_orders(&id).unwrap();
    let drafts = wait_for(&changes, drafted(&id)).state.work_orders.unwrap().drafts;

    let mut edited = edits(&drafts);
    edited[0].title = "Cache the lockfile".to_string();
    edited[0].author = "codex".to_string();
    edited[0].budget_usd = 2.5;
    edited[0].max_corrections = 1;
    rooms.edit_work_orders(&id, edited).unwrap();
    drop(rooms);

    let (rooms, changes) = watched_manager(&storage, runner.clone(), Arc::new(|| NOW));
    let kept = rooms.room(&id).unwrap().state.work_orders.unwrap().drafts;
    assert_eq!(kept[0].title, "Cache the lockfile");
    assert_eq!(kept[0].author, Cli::Codex);
    assert_eq!(kept[0].budget_usd, 2.5);
    assert_eq!(kept[0].max_corrections, 1);

    rooms.draft_work_orders(&id).unwrap();
    let fresh = wait_for(&changes, drafted(&id)).state.work_orders.unwrap().drafts;
    assert_eq!(runner.drafting_runs().len(), 2, "Draft again runs a fresh turn");
    assert_eq!(fresh[0].title, "Cache deps 1");
}

#[test]
fn an_edit_out_of_range_is_refused_at_the_boundary() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|_| GOOD.to_string());
    let (rooms, changes, id) = room_at_gate(&storage, &project, runner);
    rooms.draft_work_orders(&id).unwrap();
    let drafts = wait_for(&changes, drafted(&id)).state.work_orders.unwrap().drafts;

    let cases: [(&str, Box<dyn Fn(&mut Vec<DraftEdit>)>, &str); 5] = [
        ("a missing row", Box::new(|e| { e.pop(); }), "2"),
        ("an unknown author", Box::new(|e| e[0].author = "gemini".to_string()), "author"),
        ("a budget of nothing", Box::new(|e| e[0].budget_usd = 0.0), "budget"),
        ("a budget that isn't a number", Box::new(|e| e[0].budget_usd = f64::NAN), "budget"),
        ("too many corrections", Box::new(|e| e[0].max_corrections = 11), "correction"),
    ];
    for (what, change, says) in cases {
        let mut edited = edits(&drafts);
        change(&mut edited);
        let error = rooms.edit_work_orders(&id, edited).expect_err(what);
        assert!(error.to_lowercase().contains(says), "{what}: {error}");
    }
    assert_eq!(rooms.room(&id).unwrap().state.work_orders.unwrap().drafts, drafts, "nothing was kept");
}

#[test]
fn confirming_submits_every_draft_in_order_with_the_brief_header_and_hands_the_room_off_to_the_work_orders() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|_| GOOD.to_string());
    let (rooms, changes, id) = room_at_gate(&storage, &project, runner);
    rooms.draft_work_orders(&id).unwrap();
    wait_for(&changes, drafted(&id));
    let plan = rooms.room(&id).unwrap().state.gate.unwrap().plan;
    let machina = Machina::default();

    let view = rooms.hand_off_to_work_orders(&id, |s| machina.submit(s)).unwrap();

    let submitted = machina.submitted();
    assert_eq!(submitted.len(), 2);
    assert_eq!(submitted[0].title, "Cache deps");
    assert_eq!(submitted[1].depends_on, vec!["WO-1".to_string()], "a task number becomes the work order's id");
    assert_eq!(submitted[1].folder, project.to_str().unwrap());
    assert_eq!(submitted[1].author, Cli::Claude);
    assert_eq!(submitted[1].budget_usd, DEFAULT_BUDGET_USD);
    let objective = &submitted[1].objective;
    assert!(objective.contains("**Provenance:** Consensus"), "the header Quay writes: {objective}");
    assert!(objective.contains("Deliberation is over."), "the instruction");
    assert!(objective.contains(TASK_2), "its task text");
    assert!(objective.contains(&plan), "the full gate plan");
    assert_eq!(view.state.status, RoomStatus::HandedOff);
    match view.state.handoff.unwrap().target {
        HandoffTarget::WorkOrders { work_order_ids } => assert_eq!(work_order_ids, vec!["WO-1".to_string(), "WO-2".to_string()]),
        other => panic!("handed to {other:?}"),
    }
}

#[test]
fn a_submission_machina_refuses_keeps_the_room_at_the_gate_and_submit_again_sends_only_the_rest() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|_| GOOD.to_string());
    let (rooms, changes, id) = room_at_gate(&storage, &project, runner);
    rooms.draft_work_orders(&id).unwrap();
    wait_for(&changes, drafted(&id));
    let machina = Machina::default();
    machina.answers.lock().unwrap().extend([Ok("WO-7".to_string()), Err("The factory is HALTED.".to_string())]);

    let error = rooms.hand_off_to_work_orders(&id, |s| machina.submit(s)).unwrap_err();
    assert!(error.contains("HALTED") && error.contains('2'), "{error}");
    let room = rooms.room(&id).unwrap();
    assert_eq!(room.state.status, RoomStatus::AtTheGate);
    assert_eq!(room.state.work_orders.unwrap().drafts[0].submitted_id.as_deref(), Some("WO-7"));

    let view = rooms.hand_off_to_work_orders(&id, |s| machina.submit(s)).unwrap();
    let submitted = machina.submitted();
    assert_eq!(submitted.len(), 3, "the first isn't sent twice");
    assert_eq!(submitted[2].depends_on, vec!["WO-7".to_string()]);
    assert_eq!(view.state.status, RoomStatus::HandedOff);
}

#[test]
fn drafts_with_an_absolute_path_or_no_title_are_refused_before_anything_is_submitted() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|_| String::new());
    let (rooms, changes, id) = room_at_gate(&storage, &project, runner);
    rooms.draft_work_orders(&id).unwrap();
    let drafts = wait_for(&changes, drafted(&id)).state.work_orders.unwrap().drafts;
    let machina = Machina::default();

    let error = rooms.hand_off_to_work_orders(&id, |s| machina.submit(s)).unwrap_err();
    assert!(error.contains("title"), "blank drafts aren't submitted: {error}");

    let mut edited = edits(&drafts);
    for (at, e) in edited.iter_mut().enumerate() {
        e.title = format!("Task {}", at + 1);
        e.allowed_output_paths = vec!["src/**".to_string()];
    }
    edited[1].allowed_output_paths = vec!["C:\\Windows".to_string()];
    rooms.edit_work_orders(&id, edited).unwrap();
    let error = rooms.hand_off_to_work_orders(&id, |s| machina.submit(s)).unwrap_err();
    assert!(error.contains("absolute"), "{error}");
    assert!(machina.submitted().is_empty());
    assert_eq!(rooms.room(&id).unwrap().state.status, RoomStatus::AtTheGate);
}

#[test]
fn a_restart_while_the_synthesizer_drafts_comes_back_to_the_review_list_with_blank_drafts() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (started, drafting_started) = std::sync::mpsc::channel::<()>();
    let started = Mutex::new(started);
    // The drafting run is still running when Quay stops
    let runner = Drafting::new(move |_| {
        let _ = started.lock().unwrap().send(());
        std::thread::sleep(std::time::Duration::from_secs(3));
        String::new()
    });
    let (rooms, _changes, id) = room_at_gate(&storage, &project, runner.clone());
    rooms.draft_work_orders(&id).unwrap();
    drafting_started.recv_timeout(std::time::Duration::from_secs(10)).expect("the drafting run started");

    let (again, _changes) = watched_manager(&storage, runner, Arc::new(|| NOW));

    let back = again.room(&id).unwrap();
    assert_eq!(back.state.status, RoomStatus::AtTheGate);
    let orders = back.state.work_orders.unwrap();
    assert_eq!(orders.state, DraftingState::Ready, "the review list opens");
    assert_eq!(orders.drafts.len(), 2, "one blank draft per task");
    assert!(orders.fell_back.unwrap().contains("Quay stopped"));
}

/// A room of two Claude participants at its gate whose repository's factory config is `factory`'s,
/// and its id.
fn room_at_gate_checking(
    storage: &Path,
    project: &Path,
    runner: Arc<Drafting>,
    factory: Arc<FakeFactory>,
) -> (RoomManager, Receiver<RoomView>, String) {
    let (rooms, changes) = watched_manager_checking(storage, runner, Arc::new(|| NOW), Arc::new(CleanTree), factory);
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate(&id));
    (rooms, changes, id)
}

/// The refusal for `config`, as the operator reads it.
fn refusal(config: FactoryConfig) -> &'static str {
    factory_refusal(config == FactoryConfig::Missing, config == FactoryConfig::Approved).expect("a config that refuses")
}

#[test]
fn without_an_approved_factory_config_drafting_is_refused_and_the_room_stays_at_the_gate_as_it_was() {
    for config in [FactoryConfig::Missing, FactoryConfig::Unapproved] {
        let project = TempDir::new("gc-project");
        let storage = TempDir::new("gc-storage");
        let runner = Drafting::new(|_| GOOD.to_string());
        let factory = Arc::new(FakeFactory::default());
        factory.set(config);
        let (rooms, _changes, id) = room_at_gate_checking(&storage, &project, runner.clone(), factory);
        let before = rooms.room(&id).unwrap();

        let error = rooms.draft_work_orders(&id).expect_err("refused");

        assert_eq!(error, refusal(config), "{config:?}");
        assert!(runner.drafting_runs().is_empty(), "{config:?}: no drafting turn runs");
        let after = rooms.room(&id).unwrap();
        assert_eq!(after.state.status, RoomStatus::AtTheGate, "{config:?}");
        assert!(after.state.work_orders.is_none(), "{config:?}: nothing is drafted");
        assert_eq!(after.transcript.len(), before.transcript.len(), "{config:?}: nothing is posted");
    }
}

#[test]
fn without_an_approved_factory_config_submitting_is_refused_and_the_room_stays_at_the_gate_as_it_was() {
    for config in [FactoryConfig::Missing, FactoryConfig::Unapproved] {
        let project = TempDir::new("gc-project");
        let storage = TempDir::new("gc-storage");
        let runner = Drafting::new(|_| GOOD.to_string());
        let factory = Arc::new(FakeFactory::default());
        let (rooms, changes, id) = room_at_gate_checking(&storage, &project, runner, factory.clone());
        rooms.draft_work_orders(&id).unwrap();
        wait_for(&changes, drafted(&id));
        let before = rooms.room(&id).unwrap();
        // The config is taken away, or changed, after the drafts are made
        factory.set(config);
        let machina = Machina::default();

        let error = rooms.hand_off_to_work_orders(&id, |s| machina.submit(s)).expect_err("refused");

        assert_eq!(error, refusal(config), "{config:?}");
        assert!(machina.submitted().is_empty(), "{config:?}: nothing reaches Machina");
        let after = rooms.room(&id).unwrap();
        assert_eq!(after.state.status, RoomStatus::AtTheGate, "{config:?}");
        assert!(after.state.handoff.is_none(), "{config:?}");
        assert_eq!(after.state.work_orders, before.state.work_orders, "{config:?}: the drafts are as they were");
    }
}

#[test]
fn once_the_factory_config_is_approved_submitting_proceeds() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|_| GOOD.to_string());
    let factory = Arc::new(FakeFactory::default());
    let (rooms, changes, id) = room_at_gate_checking(&storage, &project, runner, factory.clone());
    rooms.draft_work_orders(&id).unwrap();
    wait_for(&changes, drafted(&id));
    factory.set(FactoryConfig::Unapproved);
    let machina = Machina::default();
    rooms.hand_off_to_work_orders(&id, |s| machina.submit(s)).expect_err("refused while unapproved");

    factory.set(FactoryConfig::Approved);
    let view = rooms.hand_off_to_work_orders(&id, |s| machina.submit(s)).unwrap();

    assert_eq!(machina.submitted().len(), 2);
    assert_eq!(view.state.status, RoomStatus::HandedOff);
}

#[test]
fn a_factory_check_that_fails_refuses_with_its_reason() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Drafting::new(|_| GOOD.to_string());
    let factory = Arc::new(FakeFactory::default());
    let (rooms, changes, id) = room_at_gate_checking(&storage, &project, runner.clone(), factory.clone());
    rooms.draft_work_orders(&id).unwrap();
    wait_for(&changes, drafted(&id));
    factory.fail("C:/project is not in a git repository");
    let machina = Machina::default();

    let drafting = rooms.draft_work_orders(&id).expect_err("refused");
    let submitting = rooms.hand_off_to_work_orders(&id, |s| machina.submit(s)).expect_err("refused");

    assert_eq!(drafting, "C:/project is not in a git repository");
    assert_eq!(submitting, "C:/project is not in a git repository");
    assert_eq!(runner.drafting_runs().len(), 1, "no second drafting turn");
    assert!(machina.submitted().is_empty());
    assert_eq!(rooms.room(&id).unwrap().state.status, RoomStatus::AtTheGate);
}
