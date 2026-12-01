//! Spend and the room budget, through the room manager: built over a scripted fake seat runner, a
//! fake clock, a fake working-tree check and a temporary folder, and driven with the commands the
//! tab sends. No test starts a real CLI.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::slices::group_chat::adapters::{Cli, ParsedReply, Usage};
use crate::slices::group_chat::room::{
    Entry, GateResult, PauseReason, Phase, RoomStatus, RoomView, SeatInput, SetupInput, TurnState,
};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{claude_seats, wait_for, watched_manager};
use super::RoomManager;

/// What every run costs a priced seat, in dollars.
const RUN_USD: f64 = 1.0;

/// A seat runner that reports usage the way the real CLIs count it: a Claude run's dollars as its
/// session's running total, a Codex run's tokens as its session's running total and no dollars.
/// Each run costs `RUN_USD` and 10 input and 2 output tokens. Runs hold their answer until the test
/// lets them through, in the order they started.
struct Billed {
    open: Mutex<usize>,
    changed: Condvar,
    requests: Mutex<Vec<SeatRunRequest>>,
    /// Each session's runs so far.
    sessions: Mutex<HashMap<String, u32>>,
    next_session: AtomicU32,
    /// Every Review answer objects while this is set.
    objecting: AtomicBool,
}

impl Billed {
    fn new() -> Arc<Self> {
        Arc::new(Billed {
            open: Mutex::new(usize::MAX),
            changed: Condvar::new(),
            requests: Mutex::new(Vec::new()),
            sessions: Mutex::new(HashMap::new()),
            next_session: AtomicU32::new(1),
            objecting: AtomicBool::new(false),
        })
    }

    /// Lets the first `count` runs answer.
    fn let_through(&self, count: usize) {
        *self.open.lock().unwrap() = count;
        self.changed.notify_all();
    }

    fn requests(&self) -> Vec<SeatRunRequest> {
        self.requests.lock().unwrap().clone()
    }

    fn wait_for_runs(&self, count: usize) {
        for _ in 0..500 {
            if self.requests().len() >= count {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("only {} of {count} runs started", self.requests().len());
    }

    fn no_more_runs_after(&self, count: usize) {
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(self.requests().len(), count, "a run started while it shouldn't");
    }

    fn answer(&self, prompt: &str) -> String {
        if prompt.contains("this is your deadlock summary") {
            "## Competing options\n\nNone".to_string()
        } else if prompt.contains("You are the Synthesizer") {
            "## Problem\n\np\n\n## Agreed approach\n\nDRAFT\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. Do it.\n\n\
             ## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n## Open disagreements\n\n- none"
                .to_string()
        } else if prompt.contains("'s Review: answer") && self.objecting.load(Ordering::SeqCst) {
            "No.\nVERDICT: OBJECT".to_string()
        } else if prompt.contains("'s Review: answer") {
            "Fine.\nVERDICT: AGREE".to_string()
        } else {
            "A PROPOSAL.".to_string()
        }
    }
}

impl SeatRunner for Billed {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let session = request.resume.clone().unwrap_or_else(|| {
            format!("{:08x}-0000-4000-8000-000000000000", self.next_session.fetch_add(1, Ordering::SeqCst))
        });
        let text = self.answer(&request.prompt);
        let cli = request.cli;
        let n = {
            let mut requests = self.requests.lock().unwrap();
            requests.push(request);
            requests.len() - 1
        };
        let mut open = self.open.lock().unwrap();
        while n >= *open {
            open = self.changed.wait_timeout(open, Duration::from_millis(10)).unwrap().0;
        }
        drop(open);
        let runs = {
            let mut sessions = self.sessions.lock().unwrap();
            let runs = sessions.entry(session.clone()).or_insert(0);
            *runs += 1;
            *runs
        };
        let usage = match cli {
            Cli::Claude => Usage { input_tokens: 10, output_tokens: 2, cost_usd: Some(RUN_USD * f64::from(runs)) },
            Cli::Codex => Usage { input_tokens: 10 * u64::from(runs), output_tokens: 2 * u64::from(runs), cost_usd: None },
            Cli::Pig | Cli::OpenCode => Usage { input_tokens: 10, output_tokens: 2, cost_usd: Some(RUN_USD) },
            Cli::Antigravity => Usage { input_tokens: 10, output_tokens: 2, cost_usd: None },
        };
        Ok(ParsedReply { text, session_id: session, usage })
    }
}

fn manager(storage: &std::path::Path, runner: Arc<Billed>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager(storage, runner, Arc::new(|| NOW))
}

/// Two Claude participants with `budget` as the tab sends it.
fn budgeted(budget: Value) -> SetupInput {
    SetupInput { budget: Some(budget), ..claude_seats(2) }
}

fn is_paused_at_budget(view: &RoomView) -> bool {
    view.state.status == RoomStatus::Paused && view.state.pause_reason == Some(PauseReason::Budget)
}

fn at_gate(view: &RoomView) -> bool {
    view.state.status == RoomStatus::AtTheGate
}

/// The dollars of each turn the stream shows, in the order they arrived.
fn turn_dollars(view: &RoomView) -> Vec<Option<f64>> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Reply { usage, .. } | Entry::Draft { usage, .. } | Entry::Deadlock { usage, .. } => Some(usage.cost_usd),
            _ => None,
        })
        .collect()
}

fn notices(view: &RoomView) -> usize {
    view.transcript.iter().filter(|e| matches!(e, Entry::BudgetNotice { .. })).count()
}

fn reached(view: &RoomView) -> usize {
    view.transcript.iter().filter(|e| matches!(e, Entry::BudgetReached { .. })).count()
}

#[test]
fn each_turn_counts_its_own_share_of_a_claude_running_total_per_seat_and_per_room() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    let (rooms, changes) = manager(&storage, runner.clone());
    let id = rooms.start(project.to_str().unwrap(), &budgeted(Value::Null)).unwrap().state.id.to_string();
    let view = wait_for(&changes, at_gate);

    // Two proposals, a draft and two Review answers, each a $1 run
    assert_eq!(turn_dollars(&view), vec![Some(1.0); 5]);
    for seat in &view.state.seats {
        assert_eq!(seat.spend.cost_usd, Some(2.0), "{}", seat.name);
        assert_eq!((seat.spend.input_tokens, seat.spend.output_tokens), (20, 4));
        assert_eq!(seat.spend.reported.as_ref().unwrap().cost_usd, Some(2.0), "the running total is kept with the seat");
    }
    assert_eq!(view.state.synthesizer.spend.cost_usd, Some(1.0));
    assert_eq!(view.state.spent_usd(), 5.0);
    let saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(storage.join(&id).join("state.json")).unwrap()).unwrap();
    assert_eq!(saved["seats"][0]["spend"]["reported"]["costUsd"], 2.0);
    assert_eq!(saved["budgetUsd"], Value::Null, "No budget");
}

#[test]
fn the_budget_is_parsed_in_the_backend_when_the_room_starts() {
    let runner = Billed::new();
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes) = manager(&storage, runner);
    let start = |setup: &SetupInput| {
        let project = TempDir::new("gc-project");
        rooms.start(project.to_str().unwrap(), setup).map(|v| v.state.budget_usd)
    };
    assert_eq!(start(&claude_seats(2)), Ok(Some(10.0)), "the default is $10");
    assert_eq!(start(&budgeted(Value::Null)), Ok(None), "cleared means No budget");
    assert_eq!(start(&budgeted(json!(10_000))), Ok(Some(10_000.0)));
    for bad in [json!(0), json!(-1), json!(10_000.5), json!("ten")] {
        let err = start(&budgeted(bad.clone())).unwrap_err();
        assert!(err.contains("budget"), "{bad}: {err}");
    }
}

#[test]
fn spend_at_80_percent_of_the_budget_posts_one_notice_and_nothing_stops() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    runner.objecting.store(true, Ordering::SeqCst);
    let (rooms, changes) = manager(&storage, runner.clone());
    // Nine $1 turns to the gate: two rounds that can't agree, then the deadlock summary
    let setup = SetupInput { round_cap: Some(json!(2)), ..budgeted(json!(8.5)) };
    rooms.start(project.to_str().unwrap(), &setup).unwrap();
    let view = wait_for(&changes, at_gate);

    assert_eq!(notices(&view), 1);
    let posted = view.transcript.iter().find_map(|e| match e {
        Entry::BudgetNotice { spent_usd, budget_usd, .. } => Some((*spent_usd, *budget_usd)),
        _ => None,
    });
    assert_eq!(posted, Some((7.0, 8.5)), "posted when the spend first reached $6.80");
    assert_eq!(runner.requests().len(), 9);
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::NoConsensus);
}

#[test]
fn spend_at_100_percent_starts_no_new_turn_and_running_turns_finish() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    runner.let_through(0);
    let (rooms, changes) = manager(&storage, runner.clone());
    // Six seats: five runs take the pool's slots and one waits for a slot
    let setup = SetupInput { participants: (0..6).map(|_| SeatInput { cli: "claude".into(), ..Default::default() }).collect(), ..budgeted(json!(0.5)) };
    rooms.start(project.to_str().unwrap(), &setup).unwrap();
    runner.wait_for_runs(5);

    // The first answer reaches the budget; which seat's run it is varies
    runner.let_through(1);
    let paused = wait_for(&changes, is_paused_at_budget);
    assert_eq!(reached(&paused), 1);
    runner.let_through(usize::MAX);
    let view = wait_for(&changes, |v| v.state.turns.iter().filter(|t| t.state == TurnState::Answered).count() == 5);

    assert!(is_paused_at_budget(&view));
    assert_eq!(view.state.turns.iter().filter(|t| t.state == TurnState::Queued).count(), 1, "held, never started");
    runner.no_more_runs_after(5);
    assert_eq!(view.state.spent_usd(), 5.0, "the running turns finished and their spend counts");
}

#[test]
fn raising_the_budget_by_50_percent_carries_the_room_on_and_resume_alone_does_not() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    let (rooms, changes) = manager(&storage, runner.clone());
    let id = rooms.start(project.to_str().unwrap(), &budgeted(json!(3))).unwrap().state.id.to_string();
    // Two proposals and the draft reach $3, and the Review would be the next turn
    let paused = wait_for(&changes, is_paused_at_budget);
    assert_eq!(paused.state.phase, Phase::Synthesis);
    runner.no_more_runs_after(3);

    let err = rooms.resume(&id).unwrap_err();
    assert!(err.contains("budget"), "{err}");
    let raised = rooms.raise_budget(&id).unwrap();
    assert_eq!(raised.state.budget_usd, Some(4.5));
    let view = wait_for(&changes, at_gate);
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::Consensus);
    assert_eq!(runner.requests().len(), 5);
}

#[test]
fn go_to_the_gate_now_runs_the_deadlock_summary_of_the_latest_draft_while_the_budget_is_reached() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    let (rooms, changes) = manager(&storage, runner.clone());
    let id = rooms.start(project.to_str().unwrap(), &budgeted(json!(3))).unwrap().state.id.to_string();
    wait_for(&changes, is_paused_at_budget);

    rooms.go_to_gate_now(&id).unwrap();
    let view = wait_for(&changes, at_gate);

    let requests = runner.requests();
    assert_eq!(requests.len(), 4, "one closing turn, no Review");
    assert!(requests[3].prompt.contains("this is your deadlock summary"));
    assert!(requests[3].prompt.contains("go to the gate now"));
    let gate = view.state.gate.as_ref().unwrap();
    assert_eq!(gate.facts.result, GateResult::NoConsensus);
    assert_eq!(gate.deadlock.as_ref().unwrap().leading_draft, view.state.draft.as_ref().unwrap().plan);
    // The closing turn's spend is counted and shown
    assert_eq!(turn_dollars(&view).last(), Some(&Some(1.0)));
    assert_eq!(view.state.synthesizer.spend.cost_usd, Some(2.0));
    assert_eq!(view.state.spent_usd(), 4.0);
    assert!(view.transcript.iter().any(|e| matches!(e, Entry::GoingToGate { .. })));
    assert_eq!(view.state.going_to_gate, None);
}

#[test]
fn go_to_the_gate_now_with_no_draft_has_the_synthesizer_write_a_first_draft_from_the_proposals() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    let (rooms, changes) = manager(&storage, runner.clone());
    // The two proposals reach $1.50 and the Synthesis would be the next turn
    let id = rooms.start(project.to_str().unwrap(), &budgeted(json!(1.5))).unwrap().state.id.to_string();
    let paused = wait_for(&changes, is_paused_at_budget);
    assert_eq!(paused.state.phase, Phase::Proposals);

    rooms.go_to_gate_now(&id).unwrap();
    let view = wait_for(&changes, at_gate);

    let requests = runner.requests();
    assert_eq!(requests.len(), 3);
    assert!(requests[2].prompt.contains("A PROPOSAL."), "the Synthesizer gets the proposals");
    let gate = view.state.gate.as_ref().unwrap();
    assert_eq!(gate.facts.result, GateResult::NoConsensus);
    assert_eq!(gate.facts.rounds_run, 0);
    assert!(gate.plan.contains("DRAFT"));
    assert!(gate.deadlock.as_ref().unwrap().options.is_empty());
}

#[test]
fn lowering_the_budget_below_the_spend_pauses_the_room_at_once_and_clearing_it_carries_on() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    runner.let_through(2);
    let (rooms, changes) = manager(&storage, runner.clone());
    let id = rooms.start(project.to_str().unwrap(), &budgeted(Value::Null)).unwrap().state.id.to_string();
    // The proposals answer; the Synthesis holds
    runner.wait_for_runs(3);

    let lowered = rooms.set_budget(&id, Some(1.0)).unwrap();
    assert!(is_paused_at_budget(&lowered), "paused at once");
    runner.let_through(usize::MAX);
    wait_for(&changes, |v| v.state.phase == Phase::Synthesis && v.state.turns[0].state == TurnState::Answered);
    runner.no_more_runs_after(3);

    let cleared = rooms.set_budget(&id, None).unwrap();
    assert_eq!(cleared.state.budget_usd, None);
    let view = wait_for(&changes, at_gate);
    let set: Vec<Option<f64>> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::BudgetSet { budget_usd, .. } => Some(*budget_usd),
            _ => None,
        })
        .collect();
    assert_eq!(set, [Some(1.0), None]);
}

#[test]
fn an_unpriced_seat_shows_its_tokens_and_never_counts_against_the_budget() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    let (rooms, changes) = manager(&storage, runner.clone());
    let codex = SetupInput {
        participants: vec![SeatInput { cli: "codex".into(), ..Default::default() }, SeatInput { cli: "codex".into(), ..Default::default() }],
        ..budgeted(json!(0.01))
    };
    rooms.start(project.to_str().unwrap(), &codex).unwrap();
    let view = wait_for(&changes, at_gate);

    for seat in view.state.seats.iter().chain([&view.state.synthesizer]) {
        assert_eq!(seat.spend.cost_usd, None, "unpriced");
    }
    // Codex reports its session's running total: each turn's tokens are the turn's own
    assert_eq!((view.state.seats[0].spend.input_tokens, view.state.seats[0].spend.output_tokens), (20, 4));
    assert_eq!(turn_dollars(&view), vec![None; 5]);
    assert_eq!(view.state.spent_usd(), 0.0);
    assert_eq!((notices(&view), reached(&view)), (0, 0));
}

#[test]
fn go_to_the_gate_now_waits_for_the_running_turns_and_their_answers_count() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    runner.let_through(0);
    let (rooms, changes) = manager(&storage, runner.clone());
    let setup = SetupInput { participants: (0..3).map(|_| SeatInput { cli: "claude".into(), ..Default::default() }).collect(), ..budgeted(json!(0.5)) };
    let id = rooms.start(project.to_str().unwrap(), &setup).unwrap().state.id.to_string();
    runner.wait_for_runs(3);
    runner.let_through(1);
    wait_for(&changes, is_paused_at_budget);

    let going = rooms.go_to_gate_now(&id).unwrap();
    assert_eq!(going.state.status, RoomStatus::Running);
    assert!(rooms.interject(&id, "Late.").is_err(), "no phase follows for a message to join");
    runner.no_more_runs_after(3);
    runner.let_through(usize::MAX);
    let view = wait_for(&changes, at_gate);

    let requests = runner.requests();
    assert_eq!(requests.len(), 4);
    assert_eq!(requests[3].prompt.matches("A PROPOSAL.").count(), 3, "every proposal reaches the closing turn");
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::NoConsensus);
    assert_eq!(view.state.spent_usd(), 4.0);
}

/// A one-round room with a $4 budget: two proposals and the draft spend $3, and the first Review
/// answer in reaches $4 while the other is still running.
fn reached_mid_last_review(runner: &Billed) -> SetupInput {
    runner.let_through(4);
    SetupInput { round_cap: Some(json!(1)), ..budgeted(json!(4)) }
}

#[test]
fn a_budget_reached_partway_through_the_last_review_still_runs_the_deadlock_summary() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    runner.objecting.store(true, Ordering::SeqCst);
    let (rooms, changes) = manager(&storage, runner.clone());
    rooms.start(project.to_str().unwrap(), &reached_mid_last_review(&runner)).unwrap();
    wait_for(&changes, is_paused_at_budget);

    runner.let_through(usize::MAX);
    let view = wait_for(&changes, at_gate);

    let requests = runner.requests();
    assert_eq!(requests.len(), 6, "the closing turn ran with no operator action");
    assert!(requests[5].prompt.contains("this is your deadlock summary"));
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::NoConsensus);
    assert_eq!(view.state.spent_usd(), 6.0, "the closing turn's spend counts");
}

#[test]
fn a_budget_reached_partway_through_a_review_that_agrees_still_reaches_the_consensus_gate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Billed::new();
    let (rooms, changes) = manager(&storage, runner.clone());
    rooms.start(project.to_str().unwrap(), &reached_mid_last_review(&runner)).unwrap();
    wait_for(&changes, is_paused_at_budget);

    runner.let_through(usize::MAX);
    let view = wait_for(&changes, at_gate);

    assert_eq!(runner.requests().len(), 5);
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::Consensus);
}
