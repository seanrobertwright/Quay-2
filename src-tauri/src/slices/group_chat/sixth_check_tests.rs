//! The defects the sixth round of live checks found, through the room manager: built over a scripted
//! fake seat runner, a fake clock, a fake working-tree check and a temporary folder, and driven with
//! the commands the tab sends. No test starts a real CLI.
//!
//! Seat runs start in parallel, so no test assumes which seat's run starts first: a script answers
//! by what a run was asked and its place among the runs asked the same.

use std::path::Path;
use std::sync::mpsc::Receiver;
use std::sync::Arc;

use crate::slices::group_chat::export::ExportKind;
use crate::slices::group_chat::replies::{known_heading, DRAFT_HEADINGS};
use crate::slices::group_chat::room::{RoomStatus, RoomView};
use crate::slices::group_chat::work_orders::work_breakdown_tasks;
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
