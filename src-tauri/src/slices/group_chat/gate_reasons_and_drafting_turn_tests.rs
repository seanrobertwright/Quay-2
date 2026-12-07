//! A seat's reason in Reservations adds no heading to the gate plan, and the work order drafting turn
//! reports when it is working, through the room manager: built over a scripted
//! fake seat runner, a fake clock, a fake working-tree check and a temporary folder, and driven with
//! the commands the tab sends. No test starts a real CLI.
//!
//! Seat runs start in parallel, so no test assumes which seat's run starts first: a script answers
//! by what a run was asked and its place among the runs asked the same.

use std::path::Path;
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::slices::group_chat::adapters::ParsedReply;
use crate::slices::group_chat::export::ExportKind;
use crate::slices::group_chat::replies::{known_heading, DRAFT_HEADINGS};
use crate::slices::group_chat::room::{RoomStatus, RoomView};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::slices::group_chat::work_orders::{work_breakdown_tasks, DraftingState};
use crate::test_support::TempDir;

use super::handoff::brief;
use super::test_fakes::{FakeTree, NOW};
use super::test_support::{claude_seats, wait_for, watched_manager_over, Asked, Scripted};
use super::RoomManager;

/// A draft under the six headings, whose Work breakdown has one task.
const DRAFT: &str = "## Problem\n\np\n\n## Agreed approach\n\nCache.\n\n## Rationale\n\nr\n\n## Work breakdown\n\n\
                     1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone";

/// A reason given with an Agree whose lines open headings of their own, one of them a plan section's.
const REASON: &str = "## Review\n\nKeep it small.\n\n## Work breakdown\n\n1. An extra task.";

fn manager(storage: &Path, runner: Arc<Scripted>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager_over(storage, runner, Arc::new(|| NOW), Arc::new(FakeTree::default()))
}

/// Every seat proposes and the Synthesizer drafts; in the Review, the first seat asked agrees with
/// `REASON` and the others agree with no reason.
fn agreeing_with_a_heading() -> Arc<Scripted> {
    Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(_) => DRAFT.to_string(),
        Asked::Review(_) if n == 0 => format!("{REASON}\n\nVERDICT: AGREE"),
        Asked::Review(_) => "VERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    })
}

/// The plan's lines that a reader of its sections takes for one of the six headings, in order.
fn sections_found(plan: &str) -> Vec<&'static str> {
    plan.lines().filter_map(known_heading).filter_map(|index| DRAFT_HEADINGS.get(index).copied()).collect()
}

/// The lines of `markdown` that open a Markdown heading of the plan's level or above.
fn headings(markdown: &str) -> Vec<&str> {
    markdown.lines().filter(|line| line.trim_start().starts_with('#') && !line.starts_with("###")).collect()
}

/// `text` with the quote marks Reservations puts before a reason's lines taken off.
fn unquoted(text: &str) -> String {
    text.lines().map(|line| if line == ">" { "" } else { line.strip_prefix("> ").unwrap_or(line) }).collect::<Vec<_>>().join("\n")
}

#[test]
fn a_reason_that_opens_headings_adds_none_to_the_gate_plan_its_export_save_or_brief() {
    let project = TempDir::new("gc-project");
    let elsewhere = TempDir::new("gc-elsewhere");
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = manager(&storage, agreeing_with_a_heading());
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    let plan = view.state.gate.as_ref().unwrap().plan.clone();

    assert_eq!(sections_found(&plan), DRAFT_HEADINGS.to_vec(), "{plan}");
    assert_eq!(work_breakdown_tasks(&plan), ["Do it."], "{plan}");
    assert!(unquoted(&plan).contains(REASON), "the seat's words stay as written: {plan}");

    let exported = elsewhere.join("plan.md");
    rooms.export_to(&id, ExportKind::Plan, &exported).unwrap();
    let exported = std::fs::read_to_string(&exported).unwrap();
    let brief = brief(&rooms.room(&id).unwrap()).unwrap();
    let saved = elsewhere.join("saved.md");
    rooms.save_plan_to(&id, &saved).unwrap();
    let saved = std::fs::read_to_string(&saved).unwrap();

    let six: Vec<String> = DRAFT_HEADINGS.iter().map(|h| format!("## {h}")).collect();
    for (what, markdown) in [("export", &exported), ("saved plan", &saved), ("brief", &brief)] {
        let found: Vec<&str> = headings(markdown).into_iter().filter(|h| !six.iter().any(|s| s == h)).collect();
        assert!(!found.iter().any(|h| h.contains("Review") || h.contains("Work breakdown")), "{what}: {found:?}");
        assert_eq!(headings(markdown).iter().filter(|h| six.iter().any(|s| s == *h)).count(), 6, "{what}: {markdown}");
        assert!(unquoted(markdown).contains(REASON), "{what} keeps the seat's words");
    }
}

/// A draft whose Work breakdown has two tasks.
const TWO_TASKS: &str = "## Problem\n\np\n\n## Agreed approach\n\nCache.\n\n## Rationale\n\nr\n\n## Work breakdown\n\n\
                         1. Cache the dependencies.\n2. Split the test job.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone";

/// Work order drafts for `TWO_TASKS` that parse.
const GOOD_DRAFTS: &str = r#"[{"title":"Cache deps","objective":"o","allowed_output_paths":["ci/cache.yml"],"depends_on":[]},
 {"title":"Split tests","objective":"o","allowed_output_paths":["ci/test.yml"],"depends_on":[1]}]"#;

/// A seat runner for a room that agrees on `TWO_TASKS`, whose work order drafting runs each wait
/// for the test to let them answer, then answer with what `drafts` gives for their place among the
/// drafting runs: an empty answer is a failed run.
struct HeldDrafting {
    room: Arc<Scripted>,
    drafts: fn(usize) -> &'static str,
    answered: Mutex<usize>,
    go: Mutex<Receiver<()>>,
}

impl HeldDrafting {
    fn new(drafts: fn(usize) -> &'static str) -> (Arc<Self>, std::sync::mpsc::Sender<()>) {
        let room = Scripted::new(|what, n| match what {
            Asked::Proposal => format!("PROPOSAL-{n}"),
            Asked::Synthesis(_) => TWO_TASKS.to_string(),
            Asked::Review(_) => "VERDICT: AGREE".to_string(),
            Asked::Deadlock => String::new(),
            Asked::Debate => unreachable!("this room runs no Debate"),
        });
        let (tx, rx) = std::sync::mpsc::channel();
        (Arc::new(HeldDrafting { room, drafts, answered: Mutex::new(0), go: Mutex::new(rx) }), tx)
    }
}

impl SeatRunner for HeldDrafting {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        if !request.prompt.contains("Machina work order") {
            return self.room.run(request);
        }
        self.go.lock().unwrap().recv_timeout(Duration::from_secs(10)).expect("the test never let the drafting run answer");
        let n = {
            let mut answered = self.answered.lock().unwrap();
            *answered += 1;
            *answered - 1
        };
        let mut reply = self.room.run(SeatRunRequest { prompt: "PROPOSAL".to_string(), ..request })?;
        reply.text = (self.drafts)(n).to_string();
        if reply.text.is_empty() {
            return Err("The run failed.".to_string());
        }
        Ok(reply)
    }
}

/// When the room's work order drafting turn got its pool slot, while it is under way.
fn drafting_since(view: &RoomView) -> Option<i64> {
    view.state.work_orders.as_ref().and_then(|w| w.running_since_ms)
}

fn ready(view: &RoomView) -> bool {
    view.state.work_orders.as_ref().is_some_and(|w| w.state == DraftingState::Ready)
}

#[test]
fn the_work_order_drafting_turn_is_reported_running_until_it_ends_fails_or_is_drafted_again() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // The first two drafting runs fail, so Quay falls back to blank drafts; Draft again's run parses
    let (runner, go) = HeldDrafting::new(|n| if n < 2 { "" } else { GOOD_DRAFTS });
    let (rooms, changes) = watched_manager_over(&storage, runner, Arc::new(|| NOW), Arc::new(FakeTree::default()));
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    let at_gate = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(drafting_since(&at_gate), None);

    rooms.draft_work_orders(&id).unwrap();
    let running = wait_for(&changes, |v| drafting_since(v).is_some());
    assert_eq!(drafting_since(&running), Some(NOW));
    assert_eq!(running.state.status, RoomStatus::AtTheGate);

    // The first run fails: its re-prompt is the same turn, running again
    go.send(()).unwrap();
    let reprompted = wait_for(&changes, |v| v.state.work_orders.as_ref().is_some_and(|w| w.runs == 2) && drafting_since(v).is_some());
    assert!(!ready(&reprompted));

    // The re-prompt fails too: the turn ends with blank drafts, and nothing runs
    go.send(()).unwrap();
    let fell_back = wait_for(&changes, ready);
    assert_eq!(drafting_since(&fell_back), None);

    // Draft again replaces the drafts with a fresh turn, running until its drafts arrive
    rooms.draft_work_orders(&id).unwrap();
    wait_for(&changes, |v| drafting_since(v).is_some());
    go.send(()).unwrap();
    let drafted = wait_for(&changes, ready);
    assert_eq!(drafting_since(&drafted), None);
    assert_eq!(drafted.state.work_orders.as_ref().unwrap().drafts[0].title, "Cache deps");
}
