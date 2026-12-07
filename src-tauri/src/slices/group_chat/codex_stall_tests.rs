//! A Codex seat's run that reaches the turn timeout, through the room manager. Codex runs that start
//! beside other Codex runs have been seen to give no reply for about `CODEX_STALL_MINUTES` minutes, just
//! under the default timeout of 10, so the failed turn says so and points at a longer turn timeout.
//! Built over a fake seat runner whose runs never answer, a fake clock, a fake working-tree check
//! and a temporary folder, and driven with the commands the tab sends. No test starts a real CLI.

use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use crate::slices::group_chat::adapters::{Cli, ParsedReply};
use crate::slices::group_chat::room::{Entry, RoomView, SeatInput, SetupInput};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{wait_for, watched_manager, PROBLEM};

const MINUTE: i64 = 60_000;

/// A seat runner whose runs never answer until the test ends.
struct Silent {
    started: AtomicI64,
    released: AtomicBool,
}

impl Silent {
    fn new() -> Arc<Self> {
        Arc::new(Silent { started: AtomicI64::new(0), released: AtomicBool::new(false) })
    }

    fn wait_for_runs(&self, count: i64) {
        for _ in 0..500 {
            if self.started.load(Ordering::SeqCst) >= count {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("only {} of {count} runs started", self.started.load(Ordering::SeqCst));
    }
}

impl SeatRunner for Silent {
    fn run(&self, _request: SeatRunRequest) -> Result<ParsedReply, String> {
        self.started.fetch_add(1, Ordering::SeqCst);
        while !self.released.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(5));
        }
        Err("ended with the test".to_string())
    }
}

/// A room of one Codex and one Claude participant, with `minutes` as its turn timeout.
fn codex_and_claude(minutes: Option<u32>) -> SetupInput {
    SetupInput {
        problem: PROBLEM.to_string(),
        participants: ["codex", "claude"].iter().map(|cli| SeatInput { cli: (*cli).into(), ..Default::default() }).collect(),
        synthesizer: None,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: minutes.map(serde_json::Value::from),
        debate: false,
    }
}

/// The reason each seat's failed turn gave, by the seat's CLI.
fn failed_reasons(view: &RoomView, cli: Cli) -> Vec<String> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Failed { seat_id, reason, .. } if view.state.seat(seat_id).is_some_and(|s| s.cli == cli) => {
                Some(reason.clone())
            }
            _ => None,
        })
        .collect()
}

/// Runs a room of `setup` until its first runs reach the timeout of `minutes`, and returns the
/// room with both failed turns in.
fn timed_out(setup: &SetupInput, minutes: i64) -> RoomView {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Silent::new();
    let clock = Arc::new(AtomicI64::new(NOW));
    let read = clock.clone();
    let (rooms, changes) = watched_manager(&storage, runner.clone(), Arc::new(move || read.load(Ordering::SeqCst)));
    rooms.start(project.to_str().unwrap(), setup).unwrap();
    runner.wait_for_runs(2);
    clock.store(NOW + minutes * MINUTE, Ordering::SeqCst);
    let view = wait_for(&changes, |v| {
        v.transcript.iter().filter(|e| matches!(e, Entry::Failed { .. })).count() == 2
    });
    runner.released.store(true, Ordering::SeqCst);
    view
}

#[test]
fn a_codex_turn_that_reaches_the_timeout_names_the_codex_stall_and_a_longer_timeout() {
    let view = timed_out(&codex_and_claude(None), 10);
    let codex = failed_reasons(&view, Cli::Codex);
    assert_eq!(
        codex,
        ["The run reached the turn timeout of 10 minutes, so Quay ended it. Codex runs that start beside other \
          Codex runs have been seen to give no reply for about 9.5 minutes; a turn timeout of 12 minutes or more \
          gives such a run time to answer."]
    );
}

#[test]
fn a_turn_on_another_cli_that_reaches_the_timeout_says_only_that_it_timed_out() {
    let view = timed_out(&codex_and_claude(Some(3)), 3);
    assert_eq!(failed_reasons(&view, Cli::Claude), ["The run reached the turn timeout of 3 minutes, so Quay ended it."]);
    assert!(failed_reasons(&view, Cli::Codex)[0].contains("about 9.5 minutes"));
}

#[test]
fn a_codex_turn_with_a_timeout_already_past_the_stall_gets_no_advice_to_raise_it() {
    let view = timed_out(&codex_and_claude(Some(15)), 15);
    assert_eq!(failed_reasons(&view, Cli::Codex), ["The run reached the turn timeout of 15 minutes, so Quay ended it."]);
}
