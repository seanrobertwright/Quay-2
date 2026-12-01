//! Spend and the room budget together with failed turns and the working-tree check, through the
//! room manager: built over a scripted fake seat runner, a fake clock, a fake working-tree check
//! and a temporary folder, and driven with the commands the tab sends. No test starts a real CLI.
//!
//! Seat runs start in parallel, so no test assumes which seat's run starts first: a script answers
//! by what a run was asked and its place among the runs asked the same.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::slices::group_chat::adapters::{Cli, ParsedReply, Usage};
use crate::slices::group_chat::room::{
    Entry, GateResult, PauseReason, Phase, RoomStatus, RoomView, SeatInput, SetupInput, TurnState,
};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::test_support::TempDir;

use super::test_fakes::{FakeTree, NOW};
use super::test_support::claude_seats;
use super::RoomManager;

const SECOND: i64 = 1_000;

/// What a run was asked, read from Quay's prompt.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Asked {
    Proposal,
    Synthesis,
    Review,
    Deadlock,
    /// Quay's corrective re-prompt after a reply it couldn't read.
    Reprompt,
}

fn asked(prompt: &str) -> Asked {
    if prompt.starts_with("Quay couldn't read your last reply") {
        Asked::Reprompt
    } else if prompt.contains("this is your deadlock summary") {
        Asked::Deadlock
    } else if prompt.starts_with("You are the Synthesizer") {
        Asked::Synthesis
    } else if prompt.contains("'s Review: answer") {
        Asked::Review
    } else {
        Asked::Proposal
    }
}

/// What a scripted run does.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Act {
    /// Answers what it was asked, in a shape Quay can read.
    Answer,
    /// Answers a Review with no verdict line, which Quay can't read.
    NoVerdict,
    /// Fails and reports no usage.
    Fail,
    /// Fails and reports no usage, after its session spent what an answered run spends.
    FailAfterSpending,
    /// Answers once the test releases it.
    Hold,
    /// Fails and reports no usage, once the test releases it.
    HoldThenFail,
}

type Script = dyn Fn(Asked, usize) -> Act + Send + Sync;

/// What every run that spends costs a priced seat, in dollars, and every seat in tokens.
const RUN_USD: f64 = 1.0;
const RUN_INPUT_TOKENS: u64 = 10;
const RUN_OUTPUT_TOKENS: u64 = 2;

/// A seat runner that does what `script` says for each run, given what the run was asked and its
/// place among the runs asked the same, and that reports usage the way the real CLIs count it: a
/// Claude run's dollars and a Codex run's tokens as the session's running total.
struct Flaky {
    script: Box<Script>,
    runs: Mutex<Vec<Asked>>,
    /// The runs that spent in each session so far.
    sessions: Mutex<HashMap<String, u32>>,
    next_session: AtomicU32,
    released: AtomicBool,
}

impl Flaky {
    fn new(script: impl Fn(Asked, usize) -> Act + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Flaky {
            script: Box::new(script),
            runs: Mutex::new(Vec::new()),
            sessions: Mutex::new(HashMap::new()),
            next_session: AtomicU32::new(1),
            released: AtomicBool::new(false),
        })
    }

    /// How many runs asked `what` have started.
    fn count(&self, what: Asked) -> usize {
        self.runs.lock().unwrap().iter().filter(|a| **a == what).count()
    }

    fn total(&self) -> usize {
        self.runs.lock().unwrap().len()
    }

    /// Lets every held run answer.
    fn release(&self) {
        self.released.store(true, Ordering::SeqCst);
    }

    /// Fails if a run starts in the next moments, beyond the `count` that have.
    fn no_more_runs_after(&self, count: usize) {
        std::thread::sleep(Duration::from_millis(150));
        assert_eq!(self.total(), count, "a run started while it shouldn't: {:?}", self.runs.lock().unwrap());
    }
}

impl SeatRunner for Flaky {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let what = asked(&request.prompt);
        let n = {
            let mut runs = self.runs.lock().unwrap();
            let n = runs.iter().filter(|a| **a == what).count();
            runs.push(what);
            n
        };
        let act = (self.script)(what, n);
        if matches!(act, Act::Hold | Act::HoldThenFail) {
            while !self.released.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        if matches!(act, Act::Fail | Act::HoldThenFail) {
            return Err("The run failed.".to_string());
        }
        let session = request.resume.clone().unwrap_or_else(|| {
            format!("{:08x}-0000-4000-8000-000000000000", self.next_session.fetch_add(1, Ordering::SeqCst))
        });
        let spent = {
            let mut sessions = self.sessions.lock().unwrap();
            let spent = sessions.entry(session.clone()).or_insert(0);
            *spent += 1;
            *spent
        };
        if act == Act::FailAfterSpending {
            return Err("The run failed.".to_string());
        }
        let usage = match request.cli {
            Cli::Claude => Usage {
                input_tokens: RUN_INPUT_TOKENS,
                output_tokens: RUN_OUTPUT_TOKENS,
                cost_usd: Some(RUN_USD * f64::from(spent)),
            },
            Cli::Codex => Usage {
                input_tokens: RUN_INPUT_TOKENS * u64::from(spent),
                output_tokens: RUN_OUTPUT_TOKENS * u64::from(spent),
                cost_usd: None,
            },
            Cli::Pig | Cli::OpenCode => {
                Usage { input_tokens: RUN_INPUT_TOKENS, output_tokens: RUN_OUTPUT_TOKENS, cost_usd: Some(RUN_USD) }
            }
            Cli::Antigravity => Usage { input_tokens: RUN_INPUT_TOKENS, output_tokens: RUN_OUTPUT_TOKENS, cost_usd: None },
        };
        let text = match (act, what) {
            (Act::NoVerdict, _) => "It looks fine to me.".to_string(),
            (_, Asked::Proposal) => "A PROPOSAL.".to_string(),
            (_, Asked::Synthesis) => "## Problem\n\np\n\n## Agreed approach\n\nDRAFT\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. Do it.\n\n\
                                      ## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n## Open disagreements\n\n- none"
                .to_string(),
            (_, Asked::Review | Asked::Reprompt) => "Fine.\nVERDICT: AGREE".to_string(),
            (_, Asked::Deadlock) => "## Competing options\n\nNone".to_string(),
        };
        Ok(ParsedReply { text, session_id: session, usage })
    }
}

/// A room manager over `storage` that runs seats with `runner`, reads `clock` and checks `tree`.
fn manager(storage: &TempDir, runner: Arc<Flaky>, clock: &Arc<AtomicI64>, tree: &Arc<FakeTree>) -> RoomManager {
    let clock = clock.clone();
    RoomManager::new(storage.to_path_buf(), runner, Arc::new(move || clock.load(Ordering::SeqCst)), tree.clone())
}

/// `count` seats on `cli`, with `budget` as the tab sends it.
fn seats(cli: &str, count: usize, budget: Value) -> SetupInput {
    SetupInput {
        participants: (0..count).map(|_| SeatInput { cli: cli.into(), ..Default::default() }).collect(),
        budget: Some(budget),
        ..claude_seats(count)
    }
}

/// The room `id` once `done` holds for it.
fn wait_until(rooms: &RoomManager, id: &str, done: impl Fn(&RoomView) -> bool) -> RoomView {
    for _ in 0..2_000 {
        let view = rooms.room(id).unwrap();
        if done(&view) {
            return view;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    let view = rooms.room(id).unwrap();
    panic!("the room never got there: {:?} {:?} {:?}", view.state.status, view.state.pause_reason, view.state.turns);
}

fn paused_for(view: &RoomView, reason: PauseReason) -> bool {
    view.state.status == RoomStatus::Paused && view.state.pause_reason == Some(reason)
}

fn at_gate(view: &RoomView) -> bool {
    view.state.status == RoomStatus::AtTheGate
}

fn turns_in(view: &RoomView, state: TurnState) -> usize {
    view.state.turns.iter().filter(|t| t.state == state).count()
}

fn count(view: &RoomView, is: impl Fn(&Entry) -> bool) -> usize {
    view.transcript.iter().filter(|e| is(e)).count()
}

fn reached(view: &RoomView) -> usize {
    count(view, |e| matches!(e, Entry::BudgetReached { .. }))
}

/// What the stream shows each reply used, in the order the replies arrived.
fn usages(view: &RoomView) -> Vec<&Usage> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Reply { usage, .. } | Entry::Draft { usage, .. } | Entry::Deadlock { usage, .. } => Some(usage),
            _ => None,
        })
        .collect()
}

/// A room of two seats on `cli` with no budget, run to its gate. In its Review, one seat's answer
/// has no verdict line and its re-prompt answers; the other seat's run fails after spending in its
/// session, and its retry answers.
fn room_with_a_reprompt_and_a_retry(cli: &str) -> RoomView {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Flaky::new(|asked, n| match (asked, n) {
        (Asked::Review, 0) => Act::NoVerdict,
        (Asked::Review, 1) => Act::FailAfterSpending,
        _ => Act::Answer,
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let rooms = manager(&storage, runner.clone(), &clock, &Arc::new(FakeTree::default()));
    let id = rooms.start(project.to_str().unwrap(), &seats(cli, 2, Value::Null)).unwrap().state.id.to_string();
    wait_until(&rooms, &id, |v| turns_in(v, TurnState::Retrying) == 1 && turns_in(v, TurnState::Answered) == 1);
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    let view = wait_until(&rooms, &id, at_gate);
    assert_eq!((runner.count(Asked::Review), runner.count(Asked::Reprompt)), (3, 1));
    view
}

/// Every run that reports usage counts toward its seat and the room, a re-prompt and a retry
/// included, and a running total's difference is taken across all of a seat's runs: the retry's
/// share holds what its failed run spent, and no run is counted twice.
#[test]
fn spend_from_a_reprompt_and_a_retry_counts_once_against_a_claude_seats_running_total() {
    let view = room_with_a_reprompt_and_a_retry("claude");

    // Each seat's session spent three $1 runs: its proposal, and two runs in the Review
    for seat in &view.state.seats {
        assert_eq!(seat.spend.cost_usd, Some(3.0), "{}", seat.name);
        assert_eq!(seat.spend.reported.as_ref().unwrap().cost_usd, Some(3.0), "the seat's spend is its session's total");
    }
    assert_eq!(view.state.synthesizer.spend.cost_usd, Some(1.0));
    assert_eq!(view.state.spent_usd(), 7.0);
    // The stream shows each reply's own share: the unreadable answer's and its re-prompt's $1 each,
    // and the retry's $2, which holds what the failed run spent
    let mut shown: Vec<f64> = usages(&view).iter().filter_map(|u| u.cost_usd).collect();
    assert_eq!(shown.iter().sum::<f64>(), 7.0);
    shown.sort_by(f64::total_cmp);
    assert_eq!(shown, [1.0, 1.0, 1.0, 1.0, 1.0, 2.0]);
}

#[test]
fn tokens_from_a_reprompt_and_a_retry_count_once_against_a_codex_seats_running_total() {
    let view = room_with_a_reprompt_and_a_retry("codex");

    for seat in &view.state.seats {
        assert_eq!((seat.spend.input_tokens, seat.spend.output_tokens), (30, 6), "{}", seat.name);
        assert_eq!(seat.spend.reported.as_ref().unwrap().input_tokens, 30, "the seat's tokens are its session's total");
        assert_eq!(seat.spend.cost_usd, None, "unpriced");
    }
    assert_eq!(usages(&view).iter().map(|u| u.input_tokens).sum::<u64>(), 70);
    assert_eq!(view.state.spent_usd(), 0.0);
}

/// A room paused at its budget starts no retry and no re-prompt, however long the pause lasts, and
/// the turn that was running finishes. Once the budget is raised, both run.
#[test]
fn a_room_paused_at_its_budget_starts_no_retry_and_no_reprompt_until_the_budget_is_raised() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Three proposals and the draft spend $4. In the Review one run fails, one answer has no
    // verdict line and reaches the $5 budget, and one is still running
    let runner = Flaky::new(|asked, n| match (asked, n) {
        (Asked::Review, 0) => Act::Fail,
        (Asked::Review, 1) => Act::NoVerdict,
        (Asked::Review, 2) => Act::Hold,
        _ => Act::Answer,
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let rooms = manager(&storage, runner.clone(), &clock, &Arc::new(FakeTree::default()));
    let id = rooms.start(project.to_str().unwrap(), &seats("claude", 3, json!(5))).unwrap().state.id.to_string();

    let paused = wait_until(&rooms, &id, |v| paused_for(v, PauseReason::Budget) && turns_in(v, TurnState::Retrying) == 1);
    assert_eq!(paused.state.phase, Phase::Review);
    assert_eq!(turns_in(&paused, TurnState::Queued), 1, "the re-prompt is held: {:?}", paused.state.turns);
    assert_eq!(turns_in(&paused, TurnState::Running), 1);
    assert_eq!(reached(&paused), 1);
    clock.store(NOW + 60 * SECOND, Ordering::SeqCst);
    runner.no_more_runs_after(7);

    // The running turn finishes and its spend counts; still no retry and no re-prompt
    runner.release();
    let view = wait_until(&rooms, &id, |v| turns_in(v, TurnState::Answered) == 1);
    assert!(paused_for(&view, PauseReason::Budget));
    assert_eq!(view.state.spent_usd(), 6.0);
    runner.no_more_runs_after(7);
    assert!(rooms.resume(&id).unwrap_err().contains("budget"));

    rooms.set_budget(&id, Some(20.0)).unwrap();
    let view = wait_until(&rooms, &id, at_gate);
    assert_eq!((runner.count(Asked::Review), runner.count(Asked::Reprompt)), (4, 1));
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::Consensus);
    assert_eq!(view.state.spent_usd(), 8.0, "the retry's and the re-prompt's spend count");
    assert_eq!(reached(&view), 1);
}

/// A pause has exactly one reason. When a phase ends with a changed tree, the budget reached and
/// too few answers at once, the room pauses for the tree change first, then for the budget, then
/// for too few answers, each as the operator clears the one before.
#[test]
fn a_phase_with_a_tree_change_the_budget_reached_and_too_few_answers_pauses_for_each_in_that_order() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(FakeTree::default());
    // One proposal run fails and so does its retry, the third proposal run. The other seat's run is
    // the last one in: its $1 reaches the budget
    let runner = Flaky::new(|asked, n| match (asked, n) {
        (Asked::Proposal, 0 | 2) => Act::Fail,
        (Asked::Proposal, 1) => Act::Hold,
        _ => Act::Answer,
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let rooms = manager(&storage, runner.clone(), &clock, &tree);
    let id = rooms.start(project.to_str().unwrap(), &seats("claude", 2, json!(1))).unwrap().state.id.to_string();
    wait_until(&rooms, &id, |v| turns_in(v, TurnState::Retrying) == 1);
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    wait_until(&rooms, &id, |v| turns_in(v, TurnState::SatOut) == 1);
    tree.write("src/lib.rs");
    runner.release();

    let view = wait_until(&rooms, &id, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    assert_eq!(view.state.spent_usd(), 1.0);
    assert_eq!(count(&view, |e| matches!(e, Entry::TreeChange { .. })), 1);
    assert_eq!(reached(&view), 0, "the pause has one reason");
    assert_eq!(count(&view, |e| matches!(e, Entry::Paused { .. })), 0, "the pause has one reason");

    // Resume takes the tree as it is; the spend is still at the budget, so the room pauses for that
    let view = rooms.resume(&id).unwrap();
    assert!(paused_for(&view, PauseReason::Budget), "{:?}", view.state.pause_reason);
    assert_eq!(view.state.tree_change, None);
    assert_eq!(reached(&view), 1);
    assert_eq!(count(&view, |e| matches!(e, Entry::Paused { .. })), 0);
    assert!(rooms.resume(&id).unwrap_err().contains("budget"));

    // Raising the budget carries the room on; the phase still has one answer, so it pauses for that
    let view = rooms.set_budget(&id, Some(20.0)).unwrap();
    assert!(paused_for(&view, PauseReason::TooFewAnswers), "{:?}", view.state.pause_reason);
    assert_eq!(count(&view, |e| matches!(e, Entry::Paused { reason: PauseReason::TooFewAnswers, .. })), 1);
    runner.no_more_runs_after(3);

    // Resume runs the failed turn again, and nothing pauses the room a second time
    rooms.resume(&id).unwrap();
    let view = wait_until(&rooms, &id, at_gate);
    assert_eq!(runner.count(Asked::Proposal), 4);
    assert_eq!(count(&view, |e| matches!(e, Entry::TreeChange { .. })), 1);
    assert_eq!(reached(&view), 1);
}

/// A closing turn runs while the budget is reached, and it fails as any Synthesizer turn does: one
/// retry 30 seconds later, then a pause that Resume runs it again from, budget or no budget.
#[test]
fn a_closing_turn_over_budget_is_retried_and_pauses_when_it_fails_twice_and_resume_runs_it_again() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Two proposals and the draft reach the $3 budget; the closing turn fails twice, then answers
    let runner = Flaky::new(|asked, n| match (asked, n) {
        (Asked::Deadlock, 0 | 1) => Act::Fail,
        _ => Act::Answer,
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let rooms = manager(&storage, runner.clone(), &clock, &Arc::new(FakeTree::default()));
    let id = rooms.start(project.to_str().unwrap(), &seats("claude", 2, json!(3))).unwrap().state.id.to_string();
    wait_until(&rooms, &id, |v| paused_for(v, PauseReason::Budget));

    rooms.go_to_gate_now(&id).unwrap();
    let view = wait_until(&rooms, &id, |v| turns_in(v, TurnState::Retrying) == 1);
    assert_eq!((view.state.phase, view.state.status), (Phase::Deadlock, RoomStatus::Running));
    runner.no_more_runs_after(4);
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);

    let view = wait_until(&rooms, &id, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::SynthesizerFailed));
    assert_eq!(runner.count(Asked::Deadlock), 2);
    assert_eq!(count(&view, |e| matches!(e, Entry::Paused { phase: Phase::Deadlock, .. })), 1);
    assert_eq!(reached(&view), 1);

    rooms.resume(&id).unwrap();
    let view = wait_until(&rooms, &id, at_gate);
    assert_eq!(runner.count(Asked::Deadlock), 3);
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::NoConsensus);
    assert_eq!(view.state.going_to_gate, None);
    assert_eq!(view.state.spent_usd(), 4.0, "the closing turn's spend counts");
}

/// Go to the gate now drops a turn that waits for its retry, as it drops one that waits for a
/// slot, and the phase it ends is checked for a tree change like any other.
#[test]
fn go_to_the_gate_now_drops_a_turn_waiting_for_its_retry_and_the_phase_it_ends_is_checked_for_a_tree_change() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(FakeTree::default());
    // One proposal run fails and waits for its retry; the other two answers reach the $1.50 budget
    let runner = Flaky::new(|asked, n| match (asked, n) {
        (Asked::Proposal, 0) => Act::Fail,
        _ => Act::Answer,
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let rooms = manager(&storage, runner.clone(), &clock, &tree);
    let id = rooms.start(project.to_str().unwrap(), &seats("claude", 3, json!(1.5))).unwrap().state.id.to_string();
    wait_until(&rooms, &id, |v| paused_for(v, PauseReason::Budget) && turns_in(v, TurnState::Retrying) == 1);
    tree.write("src/lib.rs");

    let view = rooms.go_to_gate_now(&id).unwrap();
    assert!(paused_for(&view, PauseReason::TreeChange), "{:?}", view.state.pause_reason);
    let change = view.state.tree_change.clone().expect("the pause says what changed");
    assert_eq!((change.phase, change.seat_ids.len()), (Phase::Proposals, 2), "the seats whose turns are in");
    clock.store(NOW + 60 * SECOND, Ordering::SeqCst);
    runner.no_more_runs_after(3);

    // Resume takes the tree as it is, and the room goes on to its closing turn over budget
    rooms.resume(&id).unwrap();
    let view = wait_until(&rooms, &id, at_gate);
    assert_eq!(runner.count(Asked::Proposal), 3, "the retry never ran");
    assert_eq!((runner.count(Asked::Synthesis), runner.total()), (1, 4));
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::NoConsensus);
    assert_eq!(view.state.spent_usd(), 3.0);
}

/// Go to the gate now waits only for the runs that were running: one of them that fails gets no
/// retry, its seat sits out, and the closing turn starts once the running turns are in.
#[test]
fn go_to_the_gate_now_gives_a_running_turn_that_fails_no_retry() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // The first proposal in reaches the $0.50 budget while the other two runs are still running;
    // one of those fails and the other answers
    let runner = Flaky::new(|asked, n| match (asked, n) {
        (Asked::Proposal, 1) => Act::HoldThenFail,
        (Asked::Proposal, 2) => Act::Hold,
        _ => Act::Answer,
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let rooms = manager(&storage, runner.clone(), &clock, &Arc::new(FakeTree::default()));
    let id = rooms.start(project.to_str().unwrap(), &seats("claude", 3, json!(0.5))).unwrap().state.id.to_string();
    wait_until(&rooms, &id, |v| paused_for(v, PauseReason::Budget));

    let going = rooms.go_to_gate_now(&id).unwrap();
    assert_eq!((going.state.status, turns_in(&going, TurnState::Running)), (RoomStatus::Running, 2));
    runner.release();
    let view = wait_until(&rooms, &id, at_gate);

    assert_eq!((runner.count(Asked::Proposal), runner.count(Asked::Synthesis), runner.total()), (3, 1, 4));
    assert_eq!(count(&view, |e| matches!(e, Entry::Failed { retry_at_ms: None, .. })), 1);
    assert_eq!(count(&view, |e| matches!(e, Entry::Failed { retry_at_ms: Some(_), .. })), 0, "no retry was promised");
    assert_eq!(count(&view, |e| matches!(e, Entry::SatOut { .. })), 1);
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::NoConsensus);
    assert_eq!(view.state.spent_usd(), 3.0);
}
