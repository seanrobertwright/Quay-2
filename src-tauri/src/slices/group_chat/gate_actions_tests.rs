//! The gate's actions, through the room manager: Edit with Send to Review and Approve as edited,
//! Another round, Save plan and Discard, and the pick at a No-consensus gate. Built over a scripted
//! fake seat runner, a fake clock, a fake working-tree check and a temporary folder, and driven
//! with the commands the tab sends. No test starts a real CLI.

use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;
use std::time::Duration;

use crate::slices::group_chat::gate_plan::{PlanChoice, PlanSource};
use crate::slices::group_chat::room::{Entry, ExtraRoundAction, GateResult, Phase, RoomStatus, RoomView, SetupInput};
use crate::slices::group_chat::waiting::WaitingReason;
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{claude_seats, wait_for, watched_manager, Asked, Scripted, PROBLEM};
use super::RoomManager;

fn manager(storage: &Path, runner: Arc<Scripted>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager(storage, runner, Arc::new(|| NOW))
}

fn capped(count: usize, round_cap: u32) -> SetupInput {
    SetupInput { round_cap: Some(serde_json::json!(round_cap)), ..claude_seats(count) }
}

/// A draft under the six headings, marked with its round.
fn draft(round: u32) -> String {
    format!(
        "## Problem\n\nx\n\n## Agreed approach\n\nDRAFT-ROUND-{round}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
         ## Open disagreements\n\nNone"
    )
}

/// The plan the room keeps for a draft whose Agreed approach is `approach`.
fn kept(approach: &str) -> String {
    format!(
        "## Problem\n\n{PROBLEM}\n\n## Agreed approach\n\n{approach}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone"
    )
}

/// The gate plan of a Consensus gate for that draft: Quay fills Reservations with the reason each
/// of the two seats gave with its Agree in `agreeing()`'s Review.
fn agreed(approach: &str) -> String {
    kept(approach).replace("## Reservations

none", "## Reservations

### Claude 1

Yes.

### Claude 2

Yes.")
}

const SUMMARY: &str = "## Competing options\n\n### Option 1: Rebuild nightly\n\nRebuild once a day.\n\nBacked by: Claude 1";

/// A room whose every Review agrees.
fn agreeing() -> Arc<Scripted> {
    Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => SUMMARY.to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    })
}

/// A room in which the first Review answer of each round objects, so it never agrees.
fn split() -> Arc<Scripted> {
    Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(round) if n % 2 == 0 => format!("OBJECTION-ROUND-{round}\nVERDICT: OBJECT"),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => SUMMARY.to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    })
}

fn at_gate_after(id: &str, round: u32) -> impl Fn(&RoomView) -> bool + '_ {
    move |v| v.state.id.to_string() == id && v.state.status == RoomStatus::AtTheGate && v.state.round == round
}

/// What the runs of the room in `project` were asked after the first `skip`, sorted so the order
/// in which parallel runs started never matters.
fn asked_after(runner: &Scripted, project: &Path, skip: usize) -> Vec<Asked> {
    let mut asked: Vec<Asked> = runner.asked_in(project).into_iter().skip(skip).collect();
    asked.sort_by_key(|a| format!("{a:?}"));
    asked
}

/// The prompt of the run of the room in `project` that was asked `what`.
fn prompt_of(runner: &Scripted, project: &Path, what: Asked) -> String {
    runner
        .runs()
        .into_iter()
        .find(|(a, r, _)| *a == what && r.folder == project)
        .map(|(_, r, _)| r.prompt)
        .expect("the run was asked")
}

#[test]
fn another_round_turns_the_answer_into_an_interjection_and_runs_one_synthesis_and_review_then_returns_to_the_gate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = agreeing();
    let (rooms, changes) = manager(&storage, runner.clone());
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate_after(&id, 1));
    let before = runner.asked_in(&project).len();

    let pressed = rooms.another_round(&id, "  Mind the tests.  ").unwrap();
    assert_eq!(pressed.state.status, RoomStatus::Running);
    assert!(pressed.state.gate.is_none(), "the room left its gate");
    let view = wait_for(&changes, at_gate_after(&id, 2));

    assert_eq!(asked_after(&runner, &project, before), [Asked::Review(2), Asked::Review(2), Asked::Synthesis(2)]);
    let prompt = prompt_of(&runner, &project, Asked::Synthesis(2));
    assert!(prompt.starts_with("A message from the operator, word for word:\n\nMind the tests."), "{prompt}");
    assert!(view.transcript.iter().any(|e| matches!(
        e,
        Entry::Interjection { phase: Phase::Synthesis, round: 2, text, .. } if text == "Mind the tests."
    )));
    assert!(view.transcript.iter().any(|e| matches!(e, Entry::ExtraRound { round: 2, action: ExtraRoundAction::AnotherRound, from_gate: GateResult::Consensus, .. })));
    let gate = view.state.gate.clone().unwrap();
    assert_eq!(gate.facts.result, GateResult::Consensus);
    assert_eq!(gate.facts.rounds_run, 2);
    assert_eq!(gate.plan, agreed("DRAFT-ROUND-2"));
    assert_eq!(view.state.extra_rounds, 1);
    // The room waits at its gate again, and no turn runs
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(runner.asked_in(&project).len(), before + 3);
}

#[test]
fn another_round_grants_one_round_per_press_with_no_limit_and_each_ends_in_a_fresh_deadlock_summary_within_p_plus_2_turns() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = split();
    let (rooms, changes) = manager(&storage, runner.clone());
    let p = 3;
    let id = rooms.start(project.to_str().unwrap(), &capped(p, 1)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate_after(&id, 1));

    // Past the round cap of 1, press after press
    for round in 2..=4u32 {
        let before = runner.asked_in(&project).len();
        rooms.choose_plan(&id, PlanChoice::LeadingDraft).unwrap();
        rooms.another_round(&id, &format!("Try again, round {round}.")).unwrap();
        let view = wait_for(&changes, at_gate_after(&id, round));
        let asked = asked_after(&runner, &project, before);
        assert_eq!(asked.len(), p + 2, "round {round}: a Synthesis, {p} Reviews and a fresh deadlock summary");
        assert_eq!(asked.iter().filter(|a| **a == Asked::Review(round)).count(), p);
        assert!(asked.contains(&Asked::Synthesis(round)) && asked.contains(&Asked::Deadlock));
        let gate = view.state.gate.clone().unwrap();
        assert_eq!(gate.facts.result, GateResult::NoConsensus);
        assert_eq!(gate.facts.plan, None, "a fresh No-consensus gate waits for a fresh pick");
        assert_eq!(gate.deadlock.unwrap().leading_draft, kept(&format!("DRAFT-ROUND-{round}")));
        assert_eq!(view.state.extra_rounds, round - 1);
    }
    let summaries = runner
        .runs()
        .into_iter()
        .filter(|(a, r, _)| *a == Asked::Deadlock && r.folder == *project)
        .map(|(_, r, _)| r.prompt)
        .collect::<Vec<_>>();
    assert!(summaries[0].contains("round cap"), "{}", summaries[0]);
    assert!(summaries[1].contains("extra round the operator asked for"), "{}", summaries[1]);
}

#[test]
fn an_extra_round_below_the_round_cap_still_returns_to_the_gate_after_its_one_review() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Round 1 agrees, well under the round cap of 3; the extra round's Review doesn't
    let runner = Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(1) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Review(_) if n == 0 => "No.\nVERDICT: OBJECT".to_string(),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => SUMMARY.to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    });
    let (rooms, changes) = manager(&storage, runner.clone());
    let p = 2;
    let id = rooms.start(project.to_str().unwrap(), &capped(p, 3)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate_after(&id, 1));
    let before = runner.asked_in(&project).len();

    rooms.another_round(&id, "Reconsider the cache.").unwrap();
    let view = wait_for(&changes, at_gate_after(&id, 2));

    assert_eq!(asked_after(&runner, &project, before), [Asked::Deadlock, Asked::Review(2), Asked::Review(2), Asked::Synthesis(2)]);
    assert_eq!(view.state.gate.unwrap().facts.result, GateResult::NoConsensus);
    let summary = prompt_of(&runner, &project, Asked::Deadlock);
    assert!(summary.contains("extra round the operator asked for"), "{summary}");
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(runner.asked_in(&project).len(), before + p + 2);
}

#[test]
fn a_room_at_a_no_consensus_gate_is_discarded_with_no_pick() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = split();
    let (rooms, changes) = manager(&storage, runner.clone());
    let id = rooms.start(project.to_str().unwrap(), &capped(2, 1)).unwrap().state.id.to_string();
    let at_gate = wait_for(&changes, at_gate_after(&id, 1));
    let gate = at_gate.state.gate.unwrap();
    assert_eq!(gate.facts.result, GateResult::NoConsensus);
    assert_eq!(gate.facts.plan, None, "nothing is picked");

    let discarded = rooms.discard(&id).unwrap();
    assert_eq!(discarded.state.status, RoomStatus::Discarded);
    assert_eq!(rooms.room(&id).unwrap().state.status, RoomStatus::Discarded);
}

#[test]
fn at_a_no_consensus_gate_the_actions_but_discard_are_off_until_the_operator_picks_and_then_apply_to_the_pick() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = split();
    let (rooms, changes) = manager(&storage, runner.clone());
    let id = rooms.start(project.to_str().unwrap(), &capped(2, 1)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate_after(&id, 1));

    let pick_first = "Pick the leading draft or one of the competing options first.";
    assert_eq!(rooms.another_round(&id, "More.").unwrap_err(), pick_first);
    assert_eq!(rooms.save_plan_edit(&id, &kept("Mine.")).unwrap_err(), pick_first);
    assert_eq!(rooms.send_to_review(&id).unwrap_err(), pick_first);
    assert_eq!(rooms.check_save_plan(&id).unwrap_err(), pick_first);
    assert!(rooms.choose_plan(&id, PlanChoice::Option { number: 4 }).unwrap_err().contains("no option 4"));

    let picked = rooms.choose_plan(&id, PlanChoice::Option { number: 1 }).unwrap();
    let gate = picked.state.gate.clone().unwrap();
    assert_eq!(gate.facts.plan, Some(PlanSource::Option { number: 1 }));
    assert_eq!(gate.plan, kept("DRAFT-ROUND-1"), "the leading draft is untouched");
    // The room as reported carries the plan the actions apply to, so the tab only draws it
    let reported = serde_json::to_value(&picked).unwrap();
    assert_eq!(reported["chosenPlan"], kept("**Option 1: Rebuild nightly**\n\nRebuild once a day.").as_str());
    let unpicked = serde_json::to_value(rooms.choose_plan(&id, PlanChoice::LeadingDraft).unwrap()).unwrap();
    assert_eq!(unpicked["chosenPlan"], kept("DRAFT-ROUND-1").as_str());
    rooms.choose_plan(&id, PlanChoice::Option { number: 1 }).unwrap();
    // Saved with the room
    let saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(storage.join(&id).join("state.json")).unwrap()).unwrap();
    assert_eq!(saved["gate"]["facts"]["plan"], serde_json::json!({ "kind": "option", "number": 1 }));

    // Another round on an option tells the Synthesizer which one the operator picked
    let before = runner.asked_in(&project).len();
    rooms.another_round(&id, "Go with it.").unwrap();
    wait_for(&changes, at_gate_after(&id, 2));
    assert!(runner.asked_in(&project).len() > before);
    let prompt = prompt_of(&runner, &project, Asked::Synthesis(2));
    assert!(prompt.contains("the operator picked option 1, \"Rebuild nightly\""), "{prompt}");
    assert!(prompt.contains("Rebuild once a day."), "{prompt}");
}

#[test]
fn send_to_review_puts_the_edit_straight_into_a_review_as_the_draft_and_runs_at_most_p_plus_1_turns() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = split();
    let (rooms, changes) = manager(&storage, runner.clone());
    let p = 2;
    let id = rooms.start(project.to_str().unwrap(), &capped(p, 1)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate_after(&id, 1));
    rooms.choose_plan(&id, PlanChoice::LeadingDraft).unwrap();
    let edit = draft(1).replace("DRAFT-ROUND-1", "OPERATOR-EDIT");
    rooms.save_plan_edit(&id, &edit).unwrap();
    let before = runner.asked_in(&project).len();

    rooms.send_to_review(&id).unwrap();
    let view = wait_for(&changes, at_gate_after(&id, 2));

    let asked = asked_after(&runner, &project, before);
    assert!(asked.len() <= p + 1, "{asked:?} {:?} {before}", runner.asked_in(&project));
    assert!(!asked.iter().any(|a| matches!(a, Asked::Synthesis(_))), "no Synthesis runs");
    assert_eq!(asked.iter().filter(|a| **a == Asked::Review(2)).count(), p);
    let review = prompt_of(&runner, &project, Asked::Review(2));
    assert!(review.contains("OPERATOR-EDIT"), "{review}");
    // The stream shows the edited draft as round 2's draft, written by the operator
    assert!(view.transcript.iter().any(|e| matches!(
        e,
        Entry::Draft { round: 2, seat_id, plan, .. } if seat_id == "operator" && *plan == kept("OPERATOR-EDIT")
    )));
    assert_eq!(view.state.plan_edit, None, "the edit was sent");
    assert!(view.transcript.iter().any(|e| matches!(e, Entry::ExtraRound { round: 2, action: ExtraRoundAction::SendToReview, from_gate: GateResult::NoConsensus, .. })));
    assert_eq!(view.state.extra_rounds, 1);
    assert_eq!(view.state.gate.unwrap().deadlock.unwrap().leading_draft, kept("OPERATOR-EDIT"));
}

#[test]
fn send_to_review_refuses_an_edit_without_the_six_headings_and_changes_nothing() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = manager(&storage, agreeing());
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate_after(&id, 1));
    assert!(rooms.send_to_review(&id).unwrap_err().contains("Edit the plan first"));
    rooms.save_plan_edit(&id, "Just do it.").unwrap();
    let err = rooms.send_to_review(&id).unwrap_err();
    assert!(err.contains("no Problem heading"), "{err}");
    let room = rooms.room(&id).unwrap();
    assert_eq!(room.state.status, RoomStatus::AtTheGate);
    assert_eq!(room.state.plan_edit.as_deref(), Some("Just do it."));
}

#[test]
fn the_plan_edit_is_saved_with_the_room_and_kept_when_quay_stops_while_the_agreed_plan_is_untouched() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let id = {
        let (rooms, changes) = manager(&storage, agreeing());
        let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
        wait_for(&changes, at_gate_after(&id, 1));
        let edited = rooms.save_plan_edit(&id, "Half an edit").unwrap();
        assert_eq!(edited.state.plan_edit.as_deref(), Some("Half an edit"));
        assert_eq!(edited.state.gate.unwrap().plan, agreed("DRAFT-ROUND-1"));
        id
    };
    // A manager made again over the same folder, as when Quay starts again
    let (rooms, _changes) = manager(&storage, agreeing());
    let back = rooms.room(&id).unwrap();
    assert_eq!(back.state.status, RoomStatus::AtTheGate);
    assert_eq!(back.state.plan_edit.as_deref(), Some("Half an edit"));
    assert_eq!(back.state.gate.unwrap().plan, agreed("DRAFT-ROUND-1"));

    // Throw it away
    let thrown = rooms.throw_away_plan_edit(&id).unwrap();
    assert_eq!(thrown.state.plan_edit, None);
    assert_eq!(thrown.state.gate.unwrap().plan, agreed("DRAFT-ROUND-1"));
}

#[test]
fn approve_as_edited_makes_the_edit_the_plan_records_it_in_the_facts_and_runs_no_review() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = agreeing();
    let (rooms, changes) = manager(&storage, runner.clone());
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate_after(&id, 1));
    let before = runner.asked_in(&project).len();
    rooms.save_plan_edit(&id, &draft(1).replace("DRAFT-ROUND-1", "MINE")).unwrap();

    let approved = rooms.approve_edit(&id).unwrap();

    assert_eq!(approved.state.status, RoomStatus::AtTheGate);
    assert_eq!(approved.state.plan_edit, None);
    let gate = approved.state.gate.unwrap();
    assert_eq!(gate.plan, kept("MINE"));
    assert_eq!(gate.facts.plan, Some(PlanSource::EditedByOperator));
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(runner.asked_in(&project).len(), before, "the seats don't review it");
}

#[test]
fn while_the_budget_is_reached_another_round_and_send_to_review_are_refused_with_the_reason() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = manager(&storage, agreeing());
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate_after(&id, 1));
    let under = serde_json::to_value(rooms.room(&id).unwrap()).unwrap();
    assert_eq!(under["budgetReached"], false, "the tab turns the actions off by what the room reports");
    rooms.set_budget(&id, Some(0.01)).unwrap();
    rooms.save_plan_edit(&id, &draft(1)).unwrap();
    let reached = serde_json::to_value(rooms.room(&id).unwrap()).unwrap();
    assert_eq!(reached["budgetReached"], true);

    let reason = "The room has reached its budget: raise or clear the budget first.";
    assert_eq!(rooms.another_round(&id, "More.").unwrap_err(), reason);
    assert_eq!(rooms.send_to_review(&id).unwrap_err(), reason);
    assert_eq!(rooms.room(&id).unwrap().state.status, RoomStatus::AtTheGate);

    rooms.set_budget(&id, None).unwrap();
    rooms.another_round(&id, "More.").unwrap();
    wait_for(&changes, at_gate_after(&id, 2));
}

#[test]
fn save_plan_writes_the_plan_to_the_file_the_operator_confirmed_and_ends_the_room_as_plan_saved() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = split();
    let (rooms, changes) = manager(&storage, runner.clone());
    let id = rooms.start(project.to_str().unwrap(), &capped(2, 1)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate_after(&id, 1));
    rooms.choose_plan(&id, PlanChoice::Option { number: 1 }).unwrap();
    rooms.check_save_plan(&id).unwrap();
    let path = project.join("plan.md");

    let saved = rooms.save_plan_to(&id, &path).unwrap();

    assert_eq!(saved.state.status, RoomStatus::PlanSaved);
    assert!(saved.state.status.is_final());
    assert_eq!(saved.waiting(), None);
    let written = std::fs::read_to_string(&path).unwrap();
    assert!(written.contains("**Option 1: Rebuild nightly**\n\nRebuild once a day."), "{written}");
    assert!(written.contains("Chosen at a No-consensus gate: option 1"), "{written}");
    assert!(written.contains("- **Status:** Plan saved\n"),"the saved plan says how the room ended: {written}");
    assert!(!written.contains("At the gate"), "{written}");
    assert_eq!(saved.state.exported_paths, ["plan.md"], "the tree check leaves Quay's own file out");
    // A room ends once
    assert!(rooms.discard(&id).is_err());
    assert!(rooms.another_round(&id, "More.").is_err());
    assert!(rooms.resume(&id).is_err());
    let state: serde_json::Value =
        serde_json::from_slice(&std::fs::read(storage.join(&id).join("state.json")).unwrap()).unwrap();
    assert_eq!(state["status"], "planSaved");
}

#[test]
fn the_gate_actions_are_refused_away_from_the_gate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes) = manager(&storage, agreeing());
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    assert_eq!(rooms.pause(&id).unwrap().state.status, RoomStatus::Paused);
    for err in [
        rooms.another_round(&id, "More.").unwrap_err(),
        rooms.save_plan_edit(&id, "x").unwrap_err(),
        rooms.send_to_review(&id).unwrap_err(),
        rooms.approve_edit(&id).unwrap_err(),
        rooms.check_save_plan(&id).unwrap_err(),
        rooms.choose_plan(&id, PlanChoice::LeadingDraft).unwrap_err(),
    ] {
        assert!(err.contains("only at the gate"), "{err}");
    }
    assert!(rooms.another_round("../x", "More.").unwrap_err().contains("is not a Group chat room id"));
}

#[test]
fn the_room_waits_at_the_gate_with_no_timeout() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    let read = clock.clone();
    let runner = agreeing();
    let (rooms, changes) = watched_manager(&storage, runner.clone(), Arc::new(move || read.load(Ordering::SeqCst)));
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, at_gate_after(&id, 1));
    let runs = runner.asked_in(&project).len();
    // A week later
    clock.store(NOW + 7 * 24 * 3_600_000, Ordering::SeqCst);
    rooms.save_plan_edit(&id, "x").unwrap();
    std::thread::sleep(Duration::from_millis(100));
    let room = rooms.room(&id).unwrap();
    assert_eq!(room.state.status, RoomStatus::AtTheGate);
    assert_eq!(room.waiting().map(|w| w.reason), Some(WaitingReason::ConsensusGate));
    assert_eq!(runner.asked_in(&project).len(), runs);
}
