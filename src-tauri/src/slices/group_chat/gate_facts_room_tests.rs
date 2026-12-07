//! The facts Quay writes at a room's gate from the room's own record, through the room manager: the
//! seats that sat out, the interjections and the token and dollar totals, and again when an extra
//! round returns the room to its gate. Built over a scripted fake seat runner, a fake clock, a
//! clean working tree and a temporary folder, and driven with the commands the tab sends. No test
//! starts a real CLI.
//!
//! Seat runs start in parallel, so no test assumes which seat's run starts first: the seat that sat
//! out is read from the room's own record, and the script fails runs by their place among the runs
//! asked the same.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;

use crate::slices::group_chat::gate_facts::{InterjectionFact, PhaseRound};
use crate::slices::group_chat::room::{Entry, Phase, RoomStatus, RoomView, SeatInput, SetupInput};
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{wait_for, watched_manager, Asked, Scripted, PROBLEM};
use super::RoomManager;

const SECOND: i64 = 1_000;

/// A draft under the six headings.
fn draft(round: u32) -> String {
    format!(
        "## Problem\n\np\n\n## Agreed approach\n\nDRAFT-ROUND-{round}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
         ## Open disagreements\n\nNone"
    )
}

/// Every seat answers well, except that the first Proposal run and its retry fail, and so do the
/// first Review run of round 2 and its retry: one seat sits out Proposals, and one sits out the
/// Review of an extra round.
fn script(asked: Asked, n: usize) -> String {
    match (asked, n) {
        (Asked::Proposal, 0 | 3) | (Asked::Review(2), 0 | 3) => String::new(),
        (Asked::Proposal, _) => format!("PROPOSAL-{n}"),
        (Asked::Synthesis(round), _) => draft(round),
        (Asked::Review(_), _) => "Fine.\nVERDICT: AGREE".to_string(),
        (Asked::Deadlock, _) => "## Competing options\n\nNone.".to_string(),
        (Asked::Debate, _) => unreachable!("this room runs no Debate"),
    }
}

/// Two Claude participants, which report dollars, and a Codex one, which doesn't.
fn mixed_seats() -> SetupInput {
    let seat = |cli: &str| SeatInput { cli: cli.into(), ..Default::default() };
    SetupInput {
        problem: PROBLEM.to_string(),
        participants: vec![seat("claude"), seat("claude"), seat("codex")],
        synthesizer: None,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
        debate: false,
    }
}

fn failures(view: &RoomView) -> usize {
    view.transcript.iter().filter(|e| matches!(e, Entry::Failed { .. })).count()
}

/// The seats that sat out, by the room's record, with the phase each sat out.
fn sit_outs(view: &RoomView) -> Vec<(String, PhaseRound)> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::SatOut { seat_id, phase, round, .. } => Some((seat_id.clone(), PhaseRound { phase: *phase, round: *round })),
            _ => None,
        })
        .collect()
}

/// The sat-out facts at the gate of `view`, as (seat, phase) pairs.
fn sat_out_facts(view: &RoomView) -> Vec<(String, PhaseRound)> {
    let facts = &view.state.gate.as_ref().expect("at the gate").facts;
    let seats = facts.sat_out.as_ref().expect("the facts hold the seats that sat out");
    seats.iter().flat_map(|seat| seat.phases.iter().map(|at| (seat.seat_id.clone(), *at))).collect()
}

fn at_gate(view: &RoomView) -> bool {
    view.state.status == RoomStatus::AtTheGate
}

/// A room of `mixed_seats` at its first gate: one seat sat out Proposals after the operator sent
/// "Mind the tests." while its retry waited.
fn first_gate() -> (TempDir, TempDir, RoomManager, Receiver<RoomView>, Arc<AtomicI64>, RoomView) {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    let reads = clock.clone();
    let (rooms, changes) = watched_manager(&storage, Scripted::new(script), Arc::new(move || reads.load(Ordering::SeqCst)));
    let id = rooms.start(project.to_str().unwrap(), &mixed_seats()).unwrap().state.id.to_string();
    wait_for(&changes, |v| failures(v) == 1);
    rooms.interject(&id, "Mind the tests.").unwrap();
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    let view = wait_for(&changes, at_gate);
    (project, storage, rooms, changes, clock, view)
}

#[test]
fn at_the_gate_the_facts_hold_the_seat_that_sat_out_the_interjection_and_the_spend_meters_totals() {
    let (_project, _storage, _rooms, _changes, _clock, view) = first_gate();
    let facts = &view.state.gate.as_ref().unwrap().facts;

    let record = sit_outs(&view);
    assert_eq!(record.len(), 1, "one seat sat out Proposals");
    assert_eq!(record[0].1, PhaseRound { phase: Phase::Proposals, round: 0 });
    assert_eq!(sat_out_facts(&view), record);

    assert_eq!(
        facts.interjections.as_deref(),
        Some(&[InterjectionFact { joined: PhaseRound { phase: Phase::Synthesis, round: 1 }, text: "Mind the tests.".to_string() }][..])
    );

    // The spend meter's totals: every seat's tokens, the priced seats' dollars
    let state = &view.state;
    let seats: Vec<_> = state.seats.iter().chain([&state.synthesizer]).collect();
    let spend = facts.spend.as_ref().expect("the facts hold the totals");
    assert_eq!(spend.input_tokens, seats.iter().map(|s| s.spend.input_tokens).sum::<u64>());
    assert_eq!(spend.output_tokens, seats.iter().map(|s| s.spend.output_tokens).sum::<u64>());
    assert!(spend.input_tokens > 0 && spend.output_tokens > 0);
    assert_eq!(spend.cost_usd, state.spent_usd());
    assert!(spend.cost_usd > 0.0, "the Claude seats are priced");
    let codex = &state.seats[2];
    assert_eq!(spend.unpriced.iter().map(|s| s.seat_id.as_str()).collect::<Vec<_>>(), [codex.id.as_str()]);
    assert_eq!((spend.unpriced[0].input_tokens, spend.unpriced[0].output_tokens), (codex.spend.input_tokens, codex.spend.output_tokens));
}

#[test]
fn a_room_back_at_its_gate_after_another_round_counts_that_rounds_sit_out_interjection_and_spend() {
    let (_project, _storage, rooms, changes, clock, first) = first_gate();
    let id = first.state.id.to_string();
    let first_spend = first.state.gate.as_ref().unwrap().facts.spend.clone().unwrap();

    rooms.another_round(&id, "Tighten it.").unwrap();
    wait_for(&changes, |v| failures(v) == 3);
    clock.store(NOW + 60 * SECOND, Ordering::SeqCst);
    let view = wait_for(&changes, |v| at_gate(v) && v.state.round == 2);
    let facts = &view.state.gate.as_ref().unwrap().facts;

    let record = sit_outs(&view);
    assert_eq!(record.len(), 2);
    assert_eq!(record[1].1, PhaseRound { phase: Phase::Review, round: 2 });
    let mut facts_sat_out = sat_out_facts(&view);
    facts_sat_out.sort_by_key(|(_, at)| at.round);
    assert_eq!(facts_sat_out, record);

    let texts: Vec<(Phase, u32, &str)> =
        facts.interjections.as_ref().unwrap().iter().map(|i| (i.joined.phase, i.joined.round, i.text.as_str())).collect();
    assert_eq!(texts, [(Phase::Synthesis, 1, "Mind the tests."), (Phase::Synthesis, 2, "Tighten it.")]);

    let spend = facts.spend.as_ref().unwrap();
    assert!(spend.input_tokens > first_spend.input_tokens, "the extra round's turns count");
    assert_eq!(spend.cost_usd, view.state.spent_usd());
}
