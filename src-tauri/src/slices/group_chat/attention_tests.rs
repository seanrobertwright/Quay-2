//! The room item's source: which rooms the room manager reports as waiting, why, and since when.
//! Through the room manager, built over a scripted fake seat runner, a fake clock, a fake
//! working-tree check and a temporary folder, and driven with the commands the tab sends. No test
//! starts a real CLI.

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;
use std::time::Duration;

use crate::slices::group_chat::adapters::{ParsedReply, Usage};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::slices::group_chat::room::{PauseReason, RoomStatus, RoomView, SetupInput};
use crate::slices::group_chat::waiting::{Waiting, WaitingReason};
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{claude_seats, wait_for, watched_manager, Asked, Scripted};
use super::RoomManager;

/// A manager whose clock moves on a second each time it is read, so each change has its own time.
fn manager(storage: &Path, runner: Arc<Scripted>) -> (RoomManager, Receiver<RoomView>) {
    let clock = Arc::new(AtomicI64::new(NOW));
    watched_manager(storage, runner, Arc::new(move || clock.fetch_add(1000, Ordering::SeqCst)))
}

fn capped(count: usize, round_cap: u32) -> SetupInput {
    SetupInput { round_cap: Some(serde_json::json!(round_cap)), ..claude_seats(count) }
}

/// A draft under the six headings.
const DRAFT: &str = "## Problem\n\nx\n\n## Agreed approach\n\nDo it.\n\n## Rationale\n\nr\n\n\
                     ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
                     ## Open disagreements\n\n- none";

/// A room in which every Review answer agrees, or, when `split`, the first of each round objects.
fn runner(split: bool) -> Arc<Scripted> {
    Scripted::new(move |what, n| match what {
        Asked::Proposal => "A PROPOSAL.".to_string(),
        Asked::Synthesis(_) => DRAFT.to_string(),
        Asked::Review(_) if split && n == 0 => "No.\nVERDICT: OBJECT".to_string(),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\n### Option 1: Keep it\n\nAs is.\n\nBacked by: Claude 1".to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    })
}

fn at_the_gate(view: &RoomView) -> bool {
    view.state.status == RoomStatus::AtTheGate
}

/// The `waiting` the tab reads of `view`, as the room manager reports it.
fn reported(view: &RoomView) -> serde_json::Value {
    serde_json::to_value(view).unwrap()["waiting"].clone()
}

#[test]
fn a_room_at_a_consensus_gate_waits_from_when_it_reached_the_gate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = manager(&storage, runner(false));
    let started = rooms.start(project.to_str().unwrap(), &capped(2, 1)).unwrap();
    assert_eq!(started.waiting(), None, "a Running room doesn't wait");
    assert_eq!(reported(&started), serde_json::Value::Null);

    let view = wait_for(&changes, at_the_gate);

    let since = view.state.status_since_ms;
    assert!(since > started.state.status_since_ms, "the wait starts at the gate, not when the room started");
    assert_eq!(view.waiting(), Some(Waiting { reason: WaitingReason::ConsensusGate, since_ms: since }));
    assert_eq!(reported(&view), serde_json::json!({ "reason": "consensusGate", "sinceMs": since }));
    // Every room listed says the same
    let listed = rooms.rooms();
    assert_eq!(listed.len(), 1);
    assert_eq!(reported(&listed[0]), serde_json::json!({ "reason": "consensusGate", "sinceMs": since }));
}

#[test]
fn a_room_at_a_no_consensus_gate_waits_with_that_reason() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = manager(&storage, runner(true));
    rooms.start(project.to_str().unwrap(), &capped(2, 1)).unwrap();

    let view = wait_for(&changes, at_the_gate);

    assert_eq!(
        view.waiting(),
        Some(Waiting { reason: WaitingReason::NoConsensusGate, since_ms: view.state.status_since_ms })
    );
    assert_eq!(reported(&view)["reason"], "noConsensusGate");
}

/// A seat runner whose runs answer only once the test lets them, so a room stays Running meanwhile.
struct Held(AtomicBool);

impl SeatRunner for Held {
    fn run(&self, _request: SeatRunRequest) -> Result<ParsedReply, String> {
        while !self.0.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(5));
        }
        Ok(ParsedReply {
            text: "A PROPOSAL.".to_string(),
            session_id: "11111111-1111-4111-8111-111111111111".to_string(),
            usage: Usage { input_tokens: 1, output_tokens: 1, cost_usd: None },
        })
    }
}

#[test]
fn a_room_paused_by_the_operator_does_not_wait_nor_does_a_stopped_one() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let held = Arc::new(Held(AtomicBool::new(false)));
    let (rooms, changes) = watched_manager(&storage, held.clone(), Arc::new(|| NOW));
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();

    let paused = rooms.pause(&id).unwrap();
    assert_eq!(paused.state.status, RoomStatus::Paused);
    assert_eq!(paused.waiting(), None, "a room paused by the operator has no item");
    assert_eq!(reported(&paused), serde_json::Value::Null);

    // Any other pause waits on the operator: the same paused room, with each reason Quay itself pauses a room for
    for (reason, waits_for) in [
        (PauseReason::TreeChange, WaitingReason::TreeChange),
        (PauseReason::Budget, WaitingReason::BudgetReached),
        (PauseReason::TooFewAnswers, WaitingReason::TooFewAnswered),
        (PauseReason::SynthesizerFailed, WaitingReason::SynthesizerFailed),
    ] {
        let mut failed = paused.clone();
        failed.state.pause_reason = Some(reason);
        assert_eq!(failed.waiting(), Some(Waiting { reason: waits_for, since_ms: failed.state.status_since_ms }));
    }

    rooms.stop(&id).unwrap();
    held.0.store(true, Ordering::SeqCst);
    let stopped = wait_for(&changes, |v| v.state.status == RoomStatus::Stopped);
    assert_eq!(stopped.waiting(), None, "a Stopped room has no item");
}

#[test]
fn a_discarded_room_does_not_wait() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = manager(&storage, runner(false));
    let id = rooms.start(project.to_str().unwrap(), &capped(2, 1)).unwrap().state.id.to_string();
    assert!(wait_for(&changes, at_the_gate).waiting().is_some());

    let discarded = rooms.discard(&id).unwrap();

    assert_eq!(discarded.state.status, RoomStatus::Discarded);
    assert_eq!(discarded.waiting(), None);
    assert_eq!(reported(&discarded), serde_json::Value::Null);
}
