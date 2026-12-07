//! Read-only deliberation, through the room manager: the working tree is checked after every
//! phase, and a change pauses the room. Built over a scripted fake seat runner, a fake clock, a fake
//! working-tree check and a temporary folder, and driven with the commands the tab sends. No test
//! starts a real CLI.

use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, OnceLock};

use crate::slices::group_chat::room::{Entry, PauseReason, Phase, RoomState, RoomStatus, RoomView, SYNTHESIZER_ID};
use crate::slices::group_chat::store::STATE_FILE;
use crate::test_support::TempDir;

use super::test_fakes::{FakeTree, NOW};
use super::test_support::{claude_seats, wait_for, watched_manager_over, Asked, Scripted};
use super::RoomManager;

/// A draft under the six headings.
const DRAFT: &str = "## Problem\n\np\n\n## Agreed approach\n\nDRAFT\n\n## Rationale\n\nr\n\n## Work breakdown\n\n\
                     1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
                     ## Open disagreements\n\n- none";

/// Every seat proposes, the Synthesizer drafts and every Review agrees; before it answers, each run
/// does what `act` does with what it was asked and its place among the runs asked the same.
fn agreeing(act: impl Fn(Asked, usize) + Send + Sync + 'static) -> Arc<Scripted> {
    Scripted::new(move |what, n| {
        act(what, n);
        match what {
            Asked::Proposal => format!("PROPOSAL-{n}"),
            Asked::Synthesis(_) => DRAFT.to_string(),
            Asked::Review(_) => "Fine.\nVERDICT: AGREE".to_string(),
            Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
            Asked::Debate => unreachable!("this room runs no Debate"),
        }
    })
}

fn manager(storage: &Path, runner: Arc<Scripted>, tree: Arc<FakeTree>) -> (RoomManager, Receiver<RoomView>) {
    let clock = Arc::new(AtomicI64::new(NOW));
    watched_manager_over(storage, runner, Arc::new(move || clock.load(Ordering::SeqCst)), tree)
}

fn tree_changes(view: &RoomView) -> Vec<&Entry> {
    view.transcript.iter().filter(|e| matches!(e, Entry::TreeChange { .. })).collect()
}

#[test]
fn a_change_to_the_tree_in_proposals_pauses_the_room_and_names_that_phases_seats_and_files() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(FakeTree::default());
    let writer = tree.clone();
    let runner = agreeing(move |what, n| {
        if what == Asked::Proposal && n == 0 {
            writer.write("src/lib.rs");
        }
    });
    let (rooms, changes) = manager(&storage, runner.clone(), tree);
    rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    let change = view.state.tree_change.clone().expect("the pause says what changed");
    assert_eq!(change.phase, Phase::Proposals);
    assert_eq!(change.seat_ids, ["seat-1", "seat-2"]);
    assert_eq!(change.files, ["src/lib.rs"]);
    assert_eq!(change.error, None);
    assert_eq!(tree_changes(&view).len(), 1, "the stream shows the change between the cards");
    std::thread::sleep(std::time::Duration::from_millis(150));
    assert_eq!(runner.asked_in(&project), [Asked::Proposal, Asked::Proposal], "no Synthesis starts");
    assert_eq!(rooms.room(&view.state.id.to_string()).unwrap().state.phase, Phase::Proposals);
}

#[test]
fn resume_after_a_tree_change_takes_the_tree_as_it_is_and_the_room_goes_on() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(FakeTree::default());
    let writer = tree.clone();
    let runner = agreeing(move |what, n| {
        if what == Asked::Proposal && n == 0 {
            writer.write("src/lib.rs");
        }
    });
    let (rooms, changes) = manager(&storage, runner, tree);
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.status == RoomStatus::Paused);

    let resumed = rooms.resume(&id).unwrap();
    assert_eq!(resumed.state.pause_reason, None);
    assert_eq!(resumed.state.tree_change, None);
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(tree_changes(&view).len(), 1, "the change the operator resumed past pauses no later phase");
}

#[test]
fn a_change_in_synthesis_names_only_the_synthesizer() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(FakeTree::default());
    let writer = tree.clone();
    let runner = agreeing(move |what, _| {
        if what == Asked::Synthesis(1) {
            writer.write("PLAN.md");
        }
    });
    let (rooms, changes) = manager(&storage, runner, tree);
    rooms.start(project.to_str().unwrap(), &claude_seats(3)).unwrap();

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    let change = view.state.tree_change.expect("the pause says what changed");
    assert_eq!((change.phase, change.round), (Phase::Synthesis, 1));
    assert_eq!(change.seat_ids, [SYNTHESIZER_ID]);
    assert_eq!(change.files, ["PLAN.md"]);
}

#[test]
fn a_path_quay_exported_into_the_folder_is_kept_in_the_saved_state_and_does_not_pause_the_room() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    std::fs::create_dir_all(project.join("docs")).unwrap();
    let exported = project.join("docs").join("plan.md");
    std::fs::write(&exported, "the plan").unwrap();
    let tree = Arc::new(FakeTree::default());
    let writer = tree.clone();
    let shared: Arc<OnceLock<RoomManager>> = Arc::new(OnceLock::new());
    let exporter = shared.clone();
    let runner = agreeing(move |what, n| {
        if what == Asked::Proposal && n == 0 {
            // Quay's own export writes into the folder while the room runs
            let rooms = exporter.get().expect("the manager is set before the room starts");
            let id = rooms.rooms()[0].state.id.to_string();
            rooms.note_export(&id, &exported).unwrap();
            writer.write("docs/plan.md");
        }
    });
    let (rooms, changes) = manager(&storage, runner, tree);
    assert!(shared.set(rooms.clone()).is_ok());
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id;

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert!(tree_changes(&view).is_empty());
    assert_eq!(view.state.exported_paths, ["docs/plan.md"]);
    let saved: RoomState =
        serde_json::from_slice(&std::fs::read(storage.join(id.to_string()).join(STATE_FILE)).unwrap()).unwrap();
    assert_eq!(saved.exported_paths, ["docs/plan.md"]);
}

#[test]
fn an_export_outside_the_rooms_folder_is_not_kept() {
    let project = TempDir::new("gc-project");
    let elsewhere = TempDir::new("gc-elsewhere");
    let storage = TempDir::new("gc-storage");
    let file = elsewhere.join("plan.md");
    std::fs::write(&file, "the plan").unwrap();
    let runner = agreeing(|_, _| {});
    let (rooms, changes) = manager(&storage, runner, Arc::new(FakeTree::default()));
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);

    assert!(rooms.note_export(&id, &file).unwrap().state.exported_paths.is_empty());
}

#[test]
fn a_tree_that_cannot_be_checked_after_a_phase_pauses_the_room_and_says_why() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(FakeTree::default());
    let breaker = tree.clone();
    let runner = agreeing(move |what, n| {
        if what == Asked::Proposal && n == 0 {
            breaker.fail("git is gone");
        }
    });
    let (rooms, changes) = manager(&storage, runner, tree);
    rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    let change = view.state.tree_change.expect("the pause says what happened");
    assert_eq!(change.error.as_deref(), Some("git is gone"));
    assert!(change.files.is_empty());
}

#[test]
fn a_room_whose_folder_cannot_be_checked_does_not_start() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(FakeTree::default());
    tree.fail("not a git repository");
    let (rooms, _changes) = manager(&storage, agreeing(|_, _| {}), tree);
    let error = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap_err();
    assert!(error.contains("not a git repository"), "{error}");
    assert!(rooms.rooms().is_empty());
}

#[test]
fn a_commit_that_leaves_the_tree_clean_pauses_the_room_and_lists_no_file() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(FakeTree::default());
    let committer = tree.clone();
    let runner = agreeing(move |what, n| {
        if what == Asked::Proposal && n == 0 {
            committer.move_head();
        }
    });
    let (rooms, changes) = manager(&storage, runner, tree);
    rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    let change = view.state.tree_change.expect("the pause says what changed");
    assert!(change.head_moved, "the pause says HEAD moved");
    assert!(change.files.is_empty(), "a HEAD move is not listed as a file: {:?}", change.files);
}
