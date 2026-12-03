//! The facts Quay computes from a room's own record at its gate: the seats that sat out, the
//! interjections and the token and dollar totals, as table tests.

use super::*;
use crate::slices::group_chat::room::{Cli, Entry, Phase, Seat};

fn seat(id: &str, cli: Cli) -> Seat {
    Seat::new(id.to_string(), format!("Seat {id}"), cli)
}

fn sat(phase: Phase, round: u32, seat_id: &str) -> Entry {
    Entry::SatOut { at_ms: 1, phase, round, seat_id: seat_id.to_string(), reason: "timed out".to_string() }
}

fn at(phase: Phase, round: u32) -> PhaseRound {
    PhaseRound { phase, round }
}

#[test]
fn each_seat_that_sat_out_is_listed_in_seat_order_with_the_phases_it_sat_out_and_benched_seats_are_left_out() {
    let mut seats = vec![seat("a", Cli::Claude), seat("b", Cli::Claude), seat("c", Cli::Claude)];
    let none: Vec<Entry> = Vec::new();
    assert_eq!(sat_out(&seats, &none), Vec::<SatOutSeat>::new());

    let transcript = vec![
        sat(Phase::Proposals, 0, "b"),
        sat(Phase::Proposals, 0, "a"),
        sat(Phase::Review, 2, "b"),
        Entry::Interjection { at_ms: 2, phase: Phase::Review, round: 1, text: "x".to_string() },
    ];
    assert_eq!(
        sat_out(&seats, &transcript),
        vec![
            SatOutSeat { seat_id: "a".into(), phases: vec![at(Phase::Proposals, 0)] },
            SatOutSeat { seat_id: "b".into(), phases: vec![at(Phase::Proposals, 0), at(Phase::Review, 2)] },
        ]
    );

    // A benched seat has its own line in the facts
    seats[1].benched = true;
    assert_eq!(sat_out(&seats, &transcript), vec![SatOutSeat { seat_id: "a".into(), phases: vec![at(Phase::Proposals, 0)] }]);
}

#[test]
fn the_interjections_are_each_text_word_for_word_with_the_phase_it_joined_in_the_order_sent() {
    assert_eq!(interjections(&[]), Vec::<InterjectionFact>::new());
    let said = |phase, round, text: &str| Entry::Interjection { at_ms: 5, phase, round, text: text.to_string() };
    let transcript = vec![
        said(Phase::Synthesis, 1, "Mind the <b>Windows</b> paths."),
        sat(Phase::Review, 1, "a"),
        said(Phase::Review, 1, "Keep it small."),
        said(Phase::Synthesis, 2, "Mind the tests."),
    ];
    let fact = |phase, round, text: &str| InterjectionFact { joined: at(phase, round), text: text.to_string() };
    assert_eq!(
        interjections(&transcript),
        vec![
            fact(Phase::Synthesis, 1, "Mind the <b>Windows</b> paths."),
            fact(Phase::Review, 1, "Keep it small."),
            fact(Phase::Synthesis, 2, "Mind the tests."),
        ]
    );
}

#[test]
fn an_interjection_keeps_its_phase_and_round_beside_its_text_on_the_wire() {
    let fact = InterjectionFact { joined: at(Phase::Review, 2), text: "Keep it small.".to_string() };
    let wire = serde_json::to_value(&fact).unwrap();
    assert_eq!(wire, serde_json::json!({ "phase": "review", "round": 2, "text": "Keep it small." }));
    assert_eq!(serde_json::from_value::<InterjectionFact>(wire).unwrap(), fact);
}

/// `seat` having spent `input` and `output` tokens and, when its CLI reports them, `dollars`.
fn spent(mut seat: Seat, input: u64, output: u64, dollars: Option<f64>) -> Seat {
    seat.spend.input_tokens = input;
    seat.spend.output_tokens = output;
    seat.spend.cost_usd = dollars;
    seat
}

#[test]
fn the_spend_totals_are_every_seats_tokens_and_the_priced_seats_dollars_and_name_the_unpriced_seats_tokens() {
    let unpriced = |seat_id: &str, input_tokens, output_tokens| UnpricedSeat { seat_id: seat_id.to_string(), input_tokens, output_tokens };
    let cases: Vec<(Vec<Seat>, SpendTotals)> = vec![
        (
            vec![seat("a", Cli::Claude), seat("synthesizer", Cli::Claude)],
            SpendTotals { input_tokens: 0, output_tokens: 0, cost_usd: 0.0, unpriced: Vec::new() },
        ),
        (
            vec![
                spent(seat("a", Cli::Claude), 1_000, 200, Some(1.25)),
                spent(seat("b", Cli::Codex), 3_000, 400, None),
                spent(seat("c", Cli::Antigravity), 50, 5, None),
                spent(seat("synthesizer", Cli::Claude), 500, 100, Some(0.5)),
            ],
            SpendTotals {
                input_tokens: 4_550,
                output_tokens: 705,
                cost_usd: 1.75,
                unpriced: vec![unpriced("b", 3_000, 400), unpriced("c", 50, 5)],
            },
        ),
        (
            vec![spent(seat("a", Cli::Codex), 7, 3, None), spent(seat("synthesizer", Cli::Codex), 2, 1, None)],
            SpendTotals { input_tokens: 9, output_tokens: 4, cost_usd: 0.0, unpriced: vec![unpriced("a", 7, 3), unpriced("synthesizer", 2, 1)] },
        ),
    ];
    for (seats, expected) in cases {
        assert_eq!(spend_totals(&seats), expected);
    }
}

#[test]
fn a_gate_saved_before_quay_wrote_these_facts_still_reads_and_keeps_the_facts_it_has() {
    use crate::slices::group_chat::room::{Gate, GateResult};
    let saved = r#"{
        "plan": "The plan.",
        "facts": { "result": "consensus", "roundsRun": 2, "finalVerdicts": [{ "seatId": "a", "verdict": "agree" }], "benched": ["b"], "cutOffTurns": 1 }
    }"#;
    let gate: Gate = serde_json::from_str(saved).expect("an older gate reads");
    assert_eq!((gate.facts.result, gate.facts.rounds_run, gate.facts.cut_off_turns), (GateResult::Consensus, 2, 1));
    assert_eq!(gate.facts.benched, ["b"]);
    assert_eq!((gate.facts.sat_out, gate.facts.interjections, gate.facts.spend), (None, None, None));
}

#[test]
fn a_priced_seat_s_runs_that_used_tokens_and_reported_no_dollars_are_named_unpriced_with_only_their_tokens() {
    use crate::slices::group_chat::adapters::Usage;
    let session = "44444444-4444-4444-8444-444444444444";
    let usage = |input_tokens, output_tokens, cost| Usage { input_tokens, output_tokens, cost_usd: Some(cost) };
    let mut free = seat("a", Cli::OpenCode);
    free.spend.add_run(Cli::OpenCode, session, &usage(800, 40, 0.0));
    let mut mixed = seat("b", Cli::Pig);
    mixed.spend.add_run(Cli::Pig, session, &usage(1_000, 100, 0.60));
    mixed.spend.add_run(Cli::Pig, session, &usage(300, 30, 0.0));
    let mut claude = seat("synthesizer", Cli::Claude);
    claude.spend.add_run(Cli::Claude, session, &usage(50, 5, 0.25));
    claude.spend.add_run(Cli::Claude, session, &usage(70, 7, 0.25));
    let unpriced = |seat_id: &str, input_tokens, output_tokens| UnpricedSeat { seat_id: seat_id.to_string(), input_tokens, output_tokens };
    assert_eq!(
        spend_totals(&[free, mixed, claude]),
        SpendTotals {
            input_tokens: 800 + 1_300 + 120,
            output_tokens: 40 + 130 + 12,
            cost_usd: 0.85,
            unpriced: vec![unpriced("a", 800, 40), unpriced("b", 300, 30), unpriced("synthesizer", 70, 7)],
        }
    );
}
