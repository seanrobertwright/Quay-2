//! A failed turn's notice, through the room manager: a run that failed with what its CLI printed on
//! its error stream keeps that text in the notice, as plain text and cut to a stated length. Built
//! over a scripted fake seat runner, a fake clock, a clean working tree and a temporary folder, and
//! driven with the commands the tab sends. No test starts a real CLI.
//!
//! Seat runs start in parallel, so the test fails every Proposals run and doesn't care which seat's
//! run fails first.

use std::sync::Arc;

use crate::slices::group_chat::adapters::ParsedReply;
use crate::slices::group_chat::room::{Entry, RoomView};
use crate::slices::group_chat::run_failure::MAX_FAILURE_NOTICE_CHARS;
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{claude_seats, wait_for, watched_manager};

/// A seat runner whose every run fails with `reason`.
struct Failing {
    reason: String,
}

impl SeatRunner for Failing {
    fn run(&self, _request: SeatRunRequest) -> Result<ParsedReply, String> {
        Err(self.reason.clone())
    }
}

fn first_failure(view: &RoomView) -> Option<String> {
    view.transcript.iter().find_map(|e| match e {
        Entry::Failed { reason, .. } => Some(reason.clone()),
        _ => None,
    })
}

/// The notice of a turn failed by `reason`.
fn notice_for(reason: &str) -> String {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Arc::new(Failing { reason: reason.to_string() });
    let (rooms, changes) = watched_manager(&storage, runner, Arc::new(|| NOW));
    rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();
    first_failure(&wait_for(&changes, |v| first_failure(v).is_some())).unwrap()
}

#[test]
fn a_failed_turn_s_notice_keeps_what_the_cli_printed_on_its_error_stream_as_plain_text_cut_to_a_stated_length() {
    let stack = "    at load (model.js:12:5)\n".repeat(200);
    let reason = format!(
        "pig exited with exit code: 1. PiG printed nothing. On its error stream: \
         \u{1b}[31mError: Model \"no-such-model-xyz\" not found.\u{1b}[0m\r\n{stack}"
    );
    let notice = notice_for(&reason);
    assert!(notice.contains("Error: Model \"no-such-model-xyz\" not found."), "{notice}");
    assert!(notice.starts_with("pig exited with exit code: 1."), "{notice}");
    assert!(!notice.chars().any(char::is_control), "{notice:?}");
    assert!(notice.chars().count() <= MAX_FAILURE_NOTICE_CHARS, "{}", notice.chars().count());
    assert!(notice.ends_with('…'), "a cut notice says it was cut: {notice}");
}

#[test]
fn a_short_failure_s_notice_is_kept_word_for_word() {
    let reason = "pig exited with exit code: 1. PiG printed nothing.";
    assert_eq!(notice_for(reason), reason);
}
