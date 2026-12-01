//! A seat's spend from each CLI's captured output: the first run of a session, then its resumed
//! run, through the adapter's parse and the seat's totals.

use super::*;
use crate::slices::group_chat::adapters::Cli;

/// The turns `cli`'s captured first and resumed runs come to, and the seat's totals after both.
fn two_turns(cli: Cli, first: &str, resumed: &str) -> (Usage, Usage, SeatSpend) {
    let parse = cli.adapter().parse;
    let mut spend = SeatSpend::for_cli(cli);
    let first = parse(first.as_bytes()).unwrap();
    let resumed = parse(resumed.as_bytes()).unwrap();
    let one = spend.add_run(cli, &first.session_id, &first.usage);
    let two = spend.add_run(cli, &resumed.session_id, &resumed.usage);
    (one, two, spend)
}

fn close(a: Option<f64>, b: f64) -> bool {
    a.is_some_and(|a| (a - b).abs() < 1e-9)
}

#[test]
fn a_claude_turn_costs_the_difference_from_the_seat_s_previous_running_total_and_its_tokens_are_its_own() {
    let (one, two, seat) = two_turns(
        Cli::Claude,
        include_str!("fixtures/claude/first.json"),
        include_str!("fixtures/claude/resumed.json"),
    );
    assert!(close(one.cost_usd, 0.2436672));
    assert!(close(two.cost_usd, 0.4592336 - 0.2436672), "{:?}", two.cost_usd);
    assert_eq!((two.input_tokens, two.output_tokens), (2 + 26336 + 23152, 12));
    assert!(close(seat.cost_usd, 0.4592336));
    assert_eq!(seat.input_tokens, (2 + 29998 + 17376) + (2 + 26336 + 23152));
    assert_eq!(seat.output_tokens, 22);
    let saved = seat.reported.expect("the running total is saved with the seat");
    assert!(close(saved.cost_usd, 0.4592336));
}

#[test]
fn a_codex_turn_s_tokens_are_the_difference_from_the_seat_s_previous_total_and_it_is_unpriced() {
    let (one, two, seat) = two_turns(
        Cli::Codex,
        include_str!("fixtures/codex/first.jsonl"),
        include_str!("fixtures/codex/resumed.jsonl"),
    );
    assert_eq!((one.input_tokens, one.output_tokens), (27952, 8));
    assert_eq!((two.input_tokens, two.output_tokens), (55936 - 27952, 34 - 8));
    assert_eq!((seat.input_tokens, seat.output_tokens), (55936, 34));
    assert_eq!((one.cost_usd, two.cost_usd, seat.cost_usd), (None, None, None));
}

#[test]
fn a_pig_turn_s_tokens_and_dollars_are_its_own() {
    let (one, two, seat) =
        two_turns(Cli::Pig, include_str!("fixtures/pig/first.jsonl"), include_str!("fixtures/pig/resumed.jsonl"));
    assert!(close(one.cost_usd, 0.1384225));
    assert!(close(two.cost_usd, 0.01147175));
    assert_eq!(two.input_tokens, 2 + 22086 + 35);
    assert!(close(seat.cost_usd, 0.1384225 + 0.01147175));
}

#[test]
fn an_antigravity_turn_s_tokens_are_its_own_and_it_is_unpriced() {
    let (one, two, seat) = two_turns(
        Cli::Antigravity,
        include_str!("fixtures/antigravity/first.json"),
        include_str!("fixtures/antigravity/resumed.json"),
    );
    assert_eq!((one.input_tokens, one.output_tokens), (28718, 37 + 29));
    assert_eq!((two.input_tokens, two.output_tokens), (60094, 212 + 127));
    assert_eq!((seat.input_tokens, seat.output_tokens), (28718 + 60094, 37 + 29 + 212 + 127));
    assert_eq!((one.cost_usd, two.cost_usd, seat.cost_usd), (None, None, None));
}

#[test]
fn a_seat_on_a_cli_that_reports_dollars_is_priced_from_the_start_and_one_that_does_not_is_unpriced() {
    assert_eq!(SeatSpend::for_cli(Cli::Claude).cost_usd, Some(0.0));
    assert_eq!(SeatSpend::for_cli(Cli::Pig).cost_usd, Some(0.0));
    assert_eq!(SeatSpend::for_cli(Cli::Codex).cost_usd, None);
    assert_eq!(SeatSpend::for_cli(Cli::Antigravity).cost_usd, None);
}

#[test]
fn a_running_total_counts_again_from_nothing_in_a_new_session_or_when_it_goes_backwards() {
    let session_a = "11111111-1111-4111-8111-111111111111";
    let session_b = "22222222-2222-4222-8222-222222222222";
    let run = |input, cost| Usage { input_tokens: input, output_tokens: 1, cost_usd: Some(cost) };
    let mut seat = SeatSpend::for_cli(Cli::Claude);
    seat.add_run(Cli::Claude, session_a, &run(100, 0.50));
    // A new session, as when a resume failed and the seat started afresh
    let fresh = seat.add_run(Cli::Claude, session_b, &run(100, 0.20));
    assert!(close(fresh.cost_usd, 0.20));
    // A total that went down began again
    let again = seat.add_run(Cli::Claude, session_b, &run(100, 0.05));
    assert!(close(again.cost_usd, 0.05));
    assert!(close(seat.cost_usd, 0.75));
}

#[test]
fn a_room_s_spend_counts_only_its_priced_seats_dollars() {
    let mut priced = SeatSpend::for_cli(Cli::Claude);
    priced.add_run(Cli::Claude, "11111111-1111-4111-8111-111111111111", &Usage { input_tokens: 5, output_tokens: 1, cost_usd: Some(1.25) });
    let mut unpriced = SeatSpend::for_cli(Cli::Codex);
    unpriced.add_run(Cli::Codex, "22222222-2222-4222-8222-222222222222", &Usage { input_tokens: 900, output_tokens: 9, cost_usd: None });
    assert!((room_dollars([&priced, &unpriced]) - 1.25).abs() < 1e-9);
}
