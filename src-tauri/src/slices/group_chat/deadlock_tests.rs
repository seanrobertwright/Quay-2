//! The deadlock summary's prompt and the parse of the Synthesizer's reply to it: table tests of
//! pure functions.

use super::*;
use crate::slices::group_chat::replies::Verdict;
use crate::slices::group_chat::room::{synthesizer_seat, Cli};

fn seat(id: &str, name: &str) -> Seat {
    Seat {
        id: id.to_string(),
        name: name.to_string(),
        cli: Cli::Claude,
        session_id: None,
        spend: Default::default(),
        sit_outs_in_a_row: 0,
        benched: false,
        perspective: None,
        flags: Vec::new(),
    }
}

fn seats() -> Vec<Seat> {
    vec![seat("seat-1", "Security"), seat("seat-2", "Testing"), seat("seat-3", "Speed, then cost"), seat("seat-4", "Speed")]
}

#[test]
fn a_summary_reads_as_its_options_each_with_the_seats_that_back_it() {
    let reply = "Here is my summary.\n\n## Competing options\n\n\
                 ### Option 1: Cache the index\n\nKeep a warm cache.\nIt is fast.\n\nBacked by: Security, Testing\n\n\
                 ### Option 2 - Rebuild nightly\n\nRebuild once a day.\n\nbacked by: speed, then cost and Speed.\n";
    assert_eq!(
        parse_options(reply, &seats()).unwrap(),
        [
            DeadlockOption::new(1, "Cache the index", "Keep a warm cache.\nIt is fast.", &["seat-1", "seat-2"]),
            DeadlockOption::new(2, "Rebuild nightly", "Rebuild once a day.", &["seat-3", "seat-4"]),
        ]
    );
}

#[test]
fn an_option_with_no_title_is_named_by_its_number_and_options_are_numbered_in_order() {
    let reply = "## Competing options:\n#### **Option 7**\nDo less.\nBacked by: Testing\n## Notes\nIgnored.";
    assert_eq!(parse_options(reply, &seats()).unwrap(), [DeadlockOption::new(1, "Option 1", "Do less.", &["seat-2"])]);
}

#[test]
fn none_or_nothing_under_the_heading_is_no_option() {
    for reply in ["## Competing options\n\nNone.", "## Competing options\n", "# competing options\nnone"] {
        assert_eq!(parse_options(reply, &seats()).unwrap(), [], "{reply:?}");
    }
}

#[test]
fn a_reply_without_the_shape_is_refused_and_the_error_says_why() {
    let four: String = (1..=4).map(|n| format!("### Option {n}: O{n}\nx\nBacked by: Testing\n")).collect();
    let table: [(String, &str); 7] = [
        ("Option 1: Cache.\nBacked by: Testing".to_string(), "no Competing options heading"),
        ("## Competing options\n\nCache it, says Testing.".to_string(), "doesn't say None"),
        (format!("## Competing options\n{four}"), "lists 4 options; it may list at most 3"),
        ("## Competing options\n### Option 1: A\nDo it.".to_string(), "Option 1 doesn't end with a line that names the seats"),
        ("## Competing options\n### Option 1: A\nBacked by: Testing\nMore.".to_string(), "Option 1 doesn't end"),
        ("## Competing options\n### Option 1: A\nx\nBacked by: Testing, Synthesizer".to_string(), "\"Synthesizer\" is no participant seat"),
        ("## Competing options\n### Option 1: A\nx\nBacked by:  ".to_string(), "Option 1: it names no seat"),
    ];
    for (reply, says) in table {
        let err = parse_options(&reply, &seats()).unwrap_err();
        assert!(err.contains(says), "{reply:?}: {err:?} lacks {says:?}");
    }
}

#[test]
fn a_seat_named_twice_backs_an_option_once() {
    let reply = "## Competing options\n### Option 1: A\nx\nBacked by: Testing, testing";
    assert_eq!(parse_options(reply, &seats()).unwrap()[0].backers, ["seat-2"]);
}

#[test]
fn the_prompt_asks_for_options_only_names_the_seats_and_carries_the_final_review_word_for_word() {
    let answers = [
        Labelled { seat: "Security", text: "Fine.\nVERDICT: AGREE", verdict: Some(Verdict::Agree) },
        Labelled { seat: "Testing", text: "No tests.\nVERDICT: OBJECT", verdict: Some(Verdict::Object) },
    ];
    let prompt = deadlock_prompt(3, &answers, &seats()[..2], &synthesizer_seat(Cli::Claude));
    for part in [
        "You are the Synthesizer in a Group chat.",
        "its round cap of 3 rounds without consensus",
        "This deliberation is read-only.",
        "List at most 3.",
        "## Competing options",
        "### Option N: <a short title>",
        "Backed by:",
        "Use only these seat names: Security, Testing.",
        "write None under the heading",
        "to your draft in round 3's Review, word for word",
        "### Security (AGREE)\n\nFine.\nVERDICT: AGREE",
        "### Testing (OBJECT)\n\nNo tests.\nVERDICT: OBJECT",
    ] {
        assert!(prompt.contains(part), "the prompt lacks {part:?}:\n{prompt}");
    }
    assert!(deadlock_prompt(1, &answers, &seats(), &synthesizer_seat(Cli::Claude)).contains("round cap of 1 round without"));
}

#[test]
fn every_deadlock_summary_prompt_names_the_synthesizer_as_the_roster_does() {
    let synthesizer = synthesizer_seat(Cli::Claude);
    let line = "You are the Synthesizer in a Group chat. In this room your name is Synthesizer. The room shows what you \
                write under that name; use it whenever you name yourself.";
    for prompt in [
        deadlock_prompt(2, &[], &seats(), &synthesizer),
        extra_round_deadlock_prompt(3, &[], &seats(), &synthesizer),
        gate_now_prompt(1, &[], &seats(), &synthesizer),
    ] {
        assert!(prompt.starts_with(&line), "{prompt}");
    }
}
