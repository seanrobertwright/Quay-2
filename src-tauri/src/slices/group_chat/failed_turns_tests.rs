//! Failed turns, through the room manager: the turn timeout, the corrective re-prompt, the retry,
//! sitting out, benching and the pauses for too few answers and a failed Synthesizer. Built over a
//! scripted fake seat runner, a fake clock, a fake working-tree check and a temporary folder, and
//! driven with the commands the tab sends. No test starts a real CLI.
//!
//! Seat runs start in parallel, so no test assumes which seat's run starts first: a script answers
//! by what a run was asked, its place among the runs asked the same, and the session it resumes.

use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::slices::group_chat::adapters::{ParsedReply, Usage};
use crate::slices::group_chat::room::{
    Entry, PauseReason, Phase, RoomStatus, RoomView, SeatInput, SetupInput, TreeChange, TurnState,
};
use crate::slices::group_chat::run_tie::{RunProcess, RunTie};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::test_support::TempDir;

use super::test_fakes::{self, NOW};
use super::test_support::{wait_for, watched_manager, watched_manager_over, PROBLEM};
use super::RoomManager;

const SECOND: i64 = 1_000;
const MINUTE: i64 = 60 * SECOND;

/// What a run was asked, read from Quay's prompt.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Asked {
    Proposal,
    Synthesis(u32),
    Review(u32),
    Deadlock,
    /// Quay's corrective re-prompt after a reply it couldn't read.
    Reprompt,
}

fn asked(prompt: &str) -> Asked {
    let round = || {
        let at = prompt.find("This is round ").expect("a round prompt names its round") + "This is round ".len();
        prompt[at..].chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap()
    };
    if prompt.starts_with("Quay couldn't read your last reply") {
        Asked::Reprompt
    } else if prompt.contains("this is your deadlock summary") {
        Asked::Deadlock
    } else if prompt.starts_with("You are the Synthesizer") {
        Asked::Synthesis(round())
    } else if prompt.contains("'s Review: answer") {
        Asked::Review(round())
    } else {
        Asked::Proposal
    }
}

/// One run as the script sees it.
#[derive(Clone, Debug)]
struct Call {
    asked: Asked,
    /// The run's place among the runs of its room asked the same, from 0.
    n: usize,
    /// The session the run answers in: its own new one, or the one it resumed.
    session: String,
    /// The run resumed its seat's session: the seat had answered before.
    resumed: bool,
}

/// What a scripted run does.
enum Act {
    Answer(String),
    Fail(&'static str),
    /// Runs until it is killed, as a CLI that never answers does.
    Hang,
    /// Starts a process the runner couldn't tie to Quay, and fails without killing it.
    Untied,
}

/// A fake run's process tree.
struct FakeTree {
    pid: u32,
    killed: AtomicBool,
}

impl RunProcess for FakeTree {
    fn pid(&self) -> u32 {
        self.pid
    }
    fn kill(&self) {
        self.killed.store(true, Ordering::SeqCst);
    }
    fn alive(&self) -> bool {
        !self.killed.load(Ordering::SeqCst)
    }
}

type Script = dyn Fn(&Call) -> Act + Send + Sync;

/// A seat runner that does what `script` says for each run, and hands each run's tie a fake tree.
struct Fake {
    script: Box<Script>,
    calls: Mutex<Vec<(Call, SeatRunRequest)>>,
    trees: Mutex<Vec<Arc<FakeTree>>>,
    next_pid: AtomicU32,
    /// Lets every hanging run return.
    released: AtomicBool,
}

impl Fake {
    fn new(script: impl Fn(&Call) -> Act + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Fake {
            script: Box::new(script),
            calls: Mutex::new(Vec::new()),
            trees: Mutex::new(Vec::new()),
            next_pid: AtomicU32::new(7100),
            released: AtomicBool::new(false),
        })
    }

    fn calls(&self) -> Vec<Call> {
        self.calls.lock().unwrap().iter().map(|(c, _)| c.clone()).collect()
    }

    fn requests(&self) -> Vec<SeatRunRequest> {
        self.calls.lock().unwrap().iter().map(|(_, r)| r.clone()).collect()
    }

    fn count(&self, what: Asked) -> usize {
        self.calls().iter().filter(|c| c.asked == what).count()
    }

    /// The runs in `session`, in the order they started.
    fn in_session(&self, session: &str) -> Vec<Asked> {
        self.calls().iter().filter(|c| c.session == session).map(|c| c.asked).collect()
    }

    /// Waits until `count` runs asked `what` have started.
    fn wait_for_runs(&self, what: Asked, count: usize) {
        for _ in 0..500 {
            if self.count(what) >= count {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("only {} of {count} {what:?} runs started", self.count(what));
    }

    fn live_trees(&self) -> usize {
        self.trees.lock().unwrap().iter().filter(|t| t.alive()).count()
    }

    fn release(&self) {
        self.released.store(true, Ordering::SeqCst);
    }
}

impl SeatRunner for Fake {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        self.run_tied(request, &RunTie::new())
    }

    fn run_tied(&self, request: SeatRunRequest, tie: &RunTie) -> Result<ParsedReply, String> {
        let what = asked(&request.prompt);
        let call = {
            let mut calls = self.calls.lock().unwrap();
            let n = calls.iter().filter(|(c, r)| c.asked == what && r.folder == request.folder).count();
            let session =
                request.resume.clone().unwrap_or_else(|| format!("{:08x}-0000-4000-8000-000000000000", calls.len() + 1));
            let call = Call { asked: what, n, session, resumed: request.resume.is_some() };
            calls.push((call.clone(), request));
            call
        };
        let tree = Arc::new(FakeTree { pid: self.next_pid.fetch_add(1, Ordering::SeqCst), killed: AtomicBool::new(false) });
        self.trees.lock().unwrap().push(tree.clone());
        tie.hold(tree.clone());
        let reply = |text: String| {
            tree.kill();
            Ok(ParsedReply {
                text,
                session_id: call.session.clone(),
                usage: Usage { input_tokens: 10, output_tokens: 2, cost_usd: Some(0.01) },
            })
        };
        match (self.script)(&call) {
            Act::Answer(text) => reply(text),
            Act::Fail(reason) => {
                tree.kill();
                Err(reason.to_string())
            }
            Act::Hang => {
                // Killing it doesn't make it return: only the end of the test does
                while !self.released.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Ok(ParsedReply {
                    text: "PARTIAL".to_string(),
                    session_id: call.session.clone(),
                    usage: Usage { input_tokens: 1, output_tokens: 1, cost_usd: None },
                })
            }
            Act::Untied => Err("The run couldn't be tied to Quay.".to_string()),
        }
    }
}

fn manager(storage: &Path, runner: Arc<Fake>, clock: Arc<AtomicI64>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager(storage, runner, Arc::new(move || clock.load(Ordering::SeqCst)))
}

fn seats(count: usize) -> SetupInput {
    SetupInput {
        problem: PROBLEM.to_string(),
        participants: (0..count).map(|_| SeatInput { cli: "claude".into(), ..Default::default() }).collect(),
        synthesizer: None,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
        debate: false,
    }
}

/// A draft under the six headings.
fn draft(round: u32) -> String {
    format!(
        "## Problem\n\np\n\n## Agreed approach\n\nDRAFT-ROUND-{round}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
         ## Open disagreements\n\nNone"
    )
}

/// What a well-behaved seat answers.
fn good(call: &Call) -> Act {
    Act::Answer(match call.asked {
        Asked::Proposal => format!("PROPOSAL-{}", call.n),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(_) | Asked::Reprompt => "Fine.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    })
}

fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

fn failed_entries(view: &RoomView) -> Vec<(Phase, String, Option<i64>)> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Failed { phase, reason, retry_at_ms, .. } => Some((*phase, reason.clone(), *retry_at_ms)),
            _ => None,
        })
        .collect()
}

/// Spec criterion 2, word for word: No seat runs more than 3 runs in one phase, and a retry starts
/// no sooner than 30 seconds after the failure.
#[test]
fn a_failed_run_is_retried_no_sooner_than_30_seconds_after_the_failure() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Fake::new(|call| match (call.asked, call.n) {
        (Asked::Proposal, 0) => Act::Fail("Claude exited with an error."),
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    rooms.start(project.to_str().unwrap(), &seats(2)).unwrap();

    let view = wait_for(&changes, |v| !failed_entries(v).is_empty());
    assert_eq!(failed_entries(&view), [(Phase::Proposals, "Claude exited with an error.".to_string(), Some(NOW + 30 * SECOND))]);
    assert!(view.state.turns.iter().any(|t| t.state == TurnState::Retrying), "{:?}", view.state.turns);
    sleep(150);
    clock.store(NOW + 30 * SECOND - 1, Ordering::SeqCst);
    sleep(150);
    assert_eq!(runner.count(Asked::Proposal), 2, "a retry started before 30 seconds had passed");

    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    runner.wait_for_runs(Asked::Proposal, 3);
    let view = wait_for(&changes, |v| v.state.phase == Phase::Synthesis);
    assert_eq!(view.state.status, RoomStatus::Running);
    // The retry ran the same prompt; the failed run left the seat no session to resume
    let requests = runner.requests();
    let proposals: Vec<&SeatRunRequest> = requests.iter().filter(|r| asked(&r.prompt) == Asked::Proposal).collect();
    assert_eq!(proposals[2].prompt, proposals[0].prompt);
    assert_eq!(proposals[2].resume, None);
}

fn sat_out(view: &RoomView) -> Vec<(Phase, u32, String, String)> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::SatOut { phase, round, seat_id, reason, .. } => Some((*phase, *round, seat_id.clone(), reason.clone())),
            _ => None,
        })
        .collect()
}

#[test]
fn a_seat_whose_retry_fails_too_sits_out_with_a_notice_and_gets_the_next_phase_prompt_as_usual() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // The first proposal run fails, and so does the retry, the fourth proposal run
    let runner = Fake::new(|call| match (call.asked, call.n) {
        (Asked::Proposal, 0) => Act::Fail("Claude exited with an error."),
        (Asked::Proposal, 3) => Act::Fail("Claude returned an empty reply."),
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    rooms.start(project.to_str().unwrap(), &seats(3)).unwrap();
    wait_for(&changes, |v| !failed_entries(v).is_empty());
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);

    let view = wait_for(&changes, |v| !sat_out(v).is_empty());
    let out = sat_out(&view);
    assert_eq!(out.len(), 1);
    let (phase, round, seat, reason) = out[0].clone();
    assert_eq!((phase, round, reason.as_str()), (Phase::Proposals, 0, "Claude returned an empty reply."));
    assert_eq!(view.state.turns.iter().find(|t| t.seat_id == seat).unwrap().state, TurnState::SatOut);
    // Its second failure gets no retry
    assert_eq!(failed_entries(&view).iter().map(|f| f.2.is_some()).collect::<Vec<_>>(), [true, false]);

    // The two answers take the room on, and the seat that sat out gets Review's prompt as usual
    runner.wait_for_runs(Asked::Review(1), 3);
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(runner.count(Asked::Proposal), 4);
    assert!(view.state.seats.iter().all(|s| !s.benched));
}

/// Spec criterion 6, word for word: A reply that doesn't end in a verdict line gets one re-prompt.
/// A second bad ending makes the seat sit out.
#[test]
fn a_reply_with_no_verdict_line_gets_one_reprompt_in_its_session_and_a_second_bad_ending_sits_it_out() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Fake::new(|call| match (call.asked, call.n) {
        (Asked::Review(1), 0) => Act::Answer("I think so.".to_string()),
        (Asked::Reprompt, _) => Act::Answer("Still thinking.\nVERDICT: MAYBE".to_string()),
        _ => good(call),
    });
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    rooms.start(project.to_str().unwrap(), &seats(3)).unwrap();

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(runner.count(Asked::Reprompt), 1);
    let calls = runner.calls();
    let unreadable = calls.iter().find(|c| c.asked == Asked::Review(1) && c.n == 0).unwrap();
    assert_eq!(runner.in_session(&unreadable.session)[1..], [Asked::Review(1), Asked::Reprompt], "the re-prompt resumes the seat's session");
    let reprompts: Vec<(&String, &String)> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Reprompt { phase: Phase::Review, round: 1, seat_id, text, .. } => Some((seat_id, text)),
            _ => None,
        })
        .collect();
    assert_eq!(reprompts.len(), 1);
    let sent = runner.requests().into_iter().find(|r| asked(&r.prompt) == Asked::Reprompt).unwrap();
    assert_eq!(&sent.prompt, reprompts[0].1, "the stream shows the re-prompt word for word");
    let out = sat_out(&view);
    assert_eq!(out.len(), 1);
    assert_eq!((out[0].0, out[0].1, &out[0].2), (Phase::Review, 1, reprompts[0].0));
    assert!(out[0].3.contains("verdict line"), "{}", out[0].3);
    // Two of three answered AGREE: the quorum holds and the seat that sat out doesn't block consensus
    assert_eq!(view.state.gate.unwrap().facts.result, crate::slices::group_chat::room::GateResult::Consensus);
}

/// Structural invariant 6: at most 3 runs per seat per phase. The re-prompt and the retry share
/// one budget, so a retry whose reply is unreadable gets no second re-prompt, and a re-prompt that
/// fails after a retry gets no second retry. Each order ends with the seat sitting out after 3 runs.
#[test]
fn the_reprompt_and_the_retry_share_one_budget_of_three_runs() {
    type Order = fn(&Call) -> Act;
    // An unreadable reply, a re-prompt that fails, then a retry that is unreadable too
    let reprompt_first: Order = |call| match (call.asked, call.n) {
        (Asked::Review(1), 0) | (Asked::Review(1), 3) => Act::Answer("No verdict here.".to_string()),
        (Asked::Reprompt, 0) => Act::Fail("Claude exited with an error."),
        (Asked::Reprompt, _) => Act::Answer("A second re-prompt was sent.\nVERDICT: AGREE".to_string()),
        _ => good(call),
    };
    // A failed run, a retry that is unreadable, then a re-prompt that fails
    let retry_first: Order = |call| match (call.asked, call.n) {
        (Asked::Review(1), 0) => Act::Fail("Claude exited with an error."),
        (Asked::Review(1), 3) => Act::Answer("No verdict here.".to_string()),
        (Asked::Reprompt, 0) => Act::Fail("Claude returned an empty reply."),
        (Asked::Review(1), _) if call.n > 3 => Act::Answer("A second retry was sent.\nVERDICT: AGREE".to_string()),
        _ => good(call),
    };
    for (order, last_reason) in [(reprompt_first, "The reply didn't end with a verdict line."), (retry_first, "Claude returned an empty reply.")] {
        let project = TempDir::new("gc-project");
        let storage = TempDir::new("gc-storage");
        let runner = Fake::new(order);
        let clock = Arc::new(AtomicI64::new(NOW));
        let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
        rooms.start(project.to_str().unwrap(), &seats(3)).unwrap();
        wait_for(&changes, |v| v.state.phase == Phase::Review && !failed_entries(v).is_empty());
        clock.store(NOW + 31 * SECOND, Ordering::SeqCst);

        let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
        sleep(150);
        let first = runner.calls().into_iter().find(|c| c.asked == Asked::Review(1) && c.n == 0).unwrap();
        let runs = runner.in_session(&first.session);
        assert_eq!(runs[1..].len(), 3, "{runs:?}");
        assert_eq!(runner.count(Asked::Reprompt), 1);
        assert_eq!(runner.count(Asked::Review(1)), 4);
        let out = sat_out(&view);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].3, last_reason);
        let turn = view.state.turns.iter().find(|t| t.seat_id == out[0].2).unwrap();
        assert_eq!((turn.state, turn.runs), (TurnState::SatOut, 3));
    }
}

fn turn_states(view: &RoomView) -> Vec<TurnState> {
    let mut states: Vec<TurnState> = view.state.turns.iter().map(|t| t.state).collect();
    states.sort_by_key(|s| format!("{s:?}"));
    states
}

/// The turn timeout defaults to 10 minutes, and its clock starts when the run's process starts, so
/// time a run spent queued for a pool slot never counts. At the timeout Quay kills the run and ends
/// the turn without waiting for the run to exit, and the retry gets a fresh timeout.
#[test]
fn a_run_that_reaches_the_turn_timeout_is_killed_and_failed_without_waiting_for_it_to_exit() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Six seats and five pool slots: the sixth first run waits for a slot. Every first run hangs
    let runner = Fake::new(|call| match (call.asked, call.n) {
        (Asked::Proposal, n) if n < 6 => Act::Hang,
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    rooms.start(project.to_str().unwrap(), &seats(6)).unwrap();
    runner.wait_for_runs(Asked::Proposal, 5);

    clock.store(NOW + 10 * MINUTE - 1, Ordering::SeqCst);
    sleep(150);
    assert_eq!(runner.live_trees(), 5);
    assert!(failed_entries(&rooms.rooms()[0]).is_empty());

    clock.store(NOW + 10 * MINUTE, Ordering::SeqCst);
    let view = wait_for(&changes, |v| failed_entries(v).len() == 5);
    let reasons: Vec<String> = failed_entries(&view).into_iter().map(|f| f.1).collect();
    assert!(reasons.iter().all(|r| r == "The run reached the turn timeout of 10 minutes, so Quay ended it."), "{reasons:?}");
    assert!(failed_entries(&view).iter().all(|f| f.2 == Some(NOW + 10 * MINUTE + 30 * SECOND)));
    // The five trees are killed though their runs never return; the queued sixth run starts now
    runner.wait_for_runs(Asked::Proposal, 6);
    sleep(100);
    assert_eq!(runner.live_trees(), 1);

    // The retries answer; the sixth run's clock started when it did, so it runs on
    clock.store(NOW + 10 * MINUTE + 30 * SECOND, Ordering::SeqCst);
    runner.wait_for_runs(Asked::Proposal, 11);
    clock.store(NOW + 20 * MINUTE - 1, Ordering::SeqCst);
    let view = wait_for(&changes, |v| v.state.turns.iter().filter(|t| t.state == TurnState::Answered).count() == 5);
    assert_eq!(turn_states(&view), [TurnState::Answered; 5].into_iter().chain([TurnState::Running]).collect::<Vec<_>>());
    sleep(100);
    assert_eq!(rooms.rooms()[0].state.phase, Phase::Proposals);

    clock.store(NOW + 20 * MINUTE, Ordering::SeqCst);
    let view = wait_for(&changes, |v| failed_entries(v).len() == 6);
    assert!(view.state.turns.iter().any(|t| t.state == TurnState::Retrying));
    runner.release();
}

#[test]
fn the_turn_timeout_is_set_per_room_from_2_to_30_minutes_and_parsed_in_the_backend() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Fake::new(|call| match (call.asked, call.n) {
        (Asked::Proposal, 0) => Act::Hang,
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    for bad in [serde_json::json!(1), serde_json::json!(31), serde_json::json!("10"), serde_json::json!(2.5), serde_json::json!(-5)] {
        let setup = SetupInput { turn_timeout_minutes: Some(bad), ..seats(2) };
        let err = rooms.start(project.to_str().unwrap(), &setup).unwrap_err();
        assert!(err.contains("turn timeout is a whole number of minutes from 2 to 30"), "{err}");
    }
    assert!(rooms.rooms().is_empty());

    let setup = SetupInput { turn_timeout_minutes: Some(serde_json::json!(2)), ..seats(2) };
    let started = rooms.start(project.to_str().unwrap(), &setup).unwrap();
    assert_eq!(started.state.setup.turn_timeout_minutes, 2);
    runner.wait_for_runs(Asked::Proposal, 2);
    clock.store(NOW + 2 * MINUTE, Ordering::SeqCst);
    let view = wait_for(&changes, |v| !failed_entries(v).is_empty());
    assert_eq!(failed_entries(&view)[0].1, "The run reached the turn timeout of 2 minutes, so Quay ended it.");
    runner.release();
}

/// Spec criterion 18, word for word: A run that can't be tied to Quay is a failed turn and leaves
/// no process.
#[test]
fn a_run_that_cant_be_tied_to_quay_is_a_failed_turn_and_leaves_no_process() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Fake::new(|call| match call.asked {
        Asked::Proposal => Act::Untied,
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    rooms.start(project.to_str().unwrap(), &seats(2)).unwrap();

    let view = wait_for(&changes, |v| failed_entries(v).len() == 2);
    assert!(failed_entries(&view).iter().all(|f| f.1 == "The run couldn't be tied to Quay." && f.2.is_some()));
    sleep(100);
    assert_eq!(runner.live_trees(), 0, "an untied run was left running");
}

/// Spec criterion 7, word for word: A seat that sits out two phases in a row gets no further turn
/// and still counts in the quorum.
#[test]
fn a_seat_that_sits_out_two_phases_in_a_row_is_benched_and_still_counts_in_the_quorum() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Four seats; two of them fail every run of Proposals and of Review 1. Those two never
    // answered, so they have no session to resume
    let runner = Fake::new(|call| match (call.asked, call.n) {
        (Asked::Proposal, 0 | 1 | 4 | 5) => Act::Fail("Claude exited with an error."),
        (Asked::Review(1), _) if !call.resumed => Act::Fail("Claude exited with an error."),
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    let setup = SetupInput { round_cap: Some(serde_json::json!(2)), ..seats(4) };
    rooms.start(project.to_str().unwrap(), &setup).unwrap();
    wait_for(&changes, |v| failed_entries(v).len() == 2);
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    wait_for(&changes, |v| v.state.phase == Phase::Review);
    wait_for(&changes, |v| failed_entries(v).len() == 6);
    clock.store(NOW + 60 * SECOND, Ordering::SeqCst);

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    let benched: Vec<String> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Benched { phase: Phase::Review, round: 1, seat_id, .. } => Some(seat_id.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(benched.len(), 2);
    let mut flagged: Vec<String> = view.state.seats.iter().filter(|s| s.benched).map(|s| s.id.clone()).collect();
    flagged.sort();
    let mut expected = benched.clone();
    expected.sort();
    assert_eq!(flagged, expected);
    // Review 1: two of four seats agreed, below the quorum of two-thirds, so the room went on
    // to round 2, where the benched seats got no turn
    assert_eq!(runner.count(Asked::Review(2)), 2);
    assert_eq!(runner.count(Asked::Synthesis(2)), 1);
    let gate = view.state.gate.unwrap();
    assert_eq!(gate.facts.result, crate::slices::group_chat::room::GateResult::NoConsensus);
    let mut listed = gate.facts.benched.clone();
    listed.sort();
    assert_eq!(listed, expected, "the facts list the benched seats");
    assert_eq!(runner.count(Asked::Proposal), 6);
}

fn paused_entries(view: &RoomView) -> Vec<(Phase, PauseReason)> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Paused { phase, reason, .. } => Some((*phase, *reason)),
            _ => None,
        })
        .collect()
}

/// The room pauses when fewer than 2 participants answered a phase. Resume runs that phase's
/// failed turns again, each with a fresh run budget.
#[test]
fn a_phase_that_fewer_than_two_participants_answered_pauses_the_room_and_resume_runs_its_failed_turns_again() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Fake::new(|call| match (call.asked, call.n) {
        (Asked::Proposal, 0 | 2) => Act::Fail("Claude exited with an error."),
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    let id = rooms.start(project.to_str().unwrap(), &seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| !failed_entries(v).is_empty());
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TooFewAnswers));
    assert_eq!(paused_entries(&view), [(Phase::Proposals, PauseReason::TooFewAnswers)]);
    assert_eq!(view.state.phase, Phase::Proposals);
    sleep(150);
    assert_eq!(runner.count(Asked::Proposal), 3);
    assert_eq!(runner.count(Asked::Synthesis(1)), 0, "a phase with one answer went on");

    // Resume runs the turn that sat out again, its whole budget fresh: it may fail, retry and answer
    let resumed = rooms.resume(&id).unwrap();
    assert_eq!(resumed.state.status, RoomStatus::Running);
    runner.wait_for_runs(Asked::Proposal, 4);
    let requests = runner.requests();
    assert_eq!(requests[3].prompt, requests[0].prompt);
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(runner.count(Asked::Proposal), 4);
    assert!(view.state.seats.iter().all(|s| !s.benched && s.sit_outs_in_a_row == 0));
}

#[test]
fn a_room_paused_for_too_few_answers_can_be_stopped() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Fake::new(|call| match call.asked {
        Asked::Proposal => Act::Fail("Claude exited with an error."),
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    let id = rooms.start(project.to_str().unwrap(), &seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| failed_entries(v).len() == 2);
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    wait_for(&changes, |v| v.state.pause_reason == Some(PauseReason::TooFewAnswers));

    rooms.stop(&id).unwrap();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Stopped);
    assert_eq!(view.state.pause_reason, None);
}

/// The room pauses when the Synthesizer's turn fails twice. Resume runs it again, with a fresh
/// run budget.
#[test]
fn a_synthesizer_turn_that_fails_twice_pauses_the_room_and_resume_runs_it_again() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Fake::new(|call| match (call.asked, call.n) {
        (Asked::Synthesis(1), 0 | 1) => Act::Fail("Claude returned an empty reply."),
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    let id = rooms.start(project.to_str().unwrap(), &seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.phase == Phase::Synthesis && !failed_entries(v).is_empty());
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::SynthesizerFailed));
    assert_eq!(paused_entries(&view), [(Phase::Synthesis, PauseReason::SynthesizerFailed)]);
    assert_eq!(view.state.turns.iter().map(|t| t.state).collect::<Vec<_>>(), [TurnState::Failed]);
    assert!(sat_out(&view).is_empty(), "the Synthesizer doesn't sit out");
    sleep(150);
    assert_eq!(runner.count(Asked::Synthesis(1)), 2);

    rooms.resume(&id).unwrap();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(runner.count(Asked::Synthesis(1)), 3);
    assert_eq!(view.state.pause_reason, None);
}

/// A draft still unreadable after its re-prompt counts as one failed Synthesizer turn: it gets its
/// retry 30 seconds later, and the room doesn't pause, because the turn failed only once.
#[test]
fn a_synthesizer_draft_unreadable_after_its_reprompt_is_one_failure_and_gets_its_retry() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Fake::new(|call| match (call.asked, call.n) {
        (Asked::Synthesis(1), 0) => Act::Answer("Here is my plan, without headings.".to_string()),
        (Asked::Reprompt, _) => Act::Answer("Still no headings.".to_string()),
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    rooms.start(project.to_str().unwrap(), &seats(2)).unwrap();
    let view = wait_for(&changes, |v| v.state.turns.iter().any(|t| t.state == TurnState::Retrying));
    assert_eq!(view.state.status, RoomStatus::Running);
    assert!(paused_entries(&view).is_empty(), "one failed Synthesizer turn paused the room");
    assert_eq!(runner.count(Asked::Reprompt), 1);
    sleep(150);
    assert_eq!(runner.count(Asked::Synthesis(1)), 1, "the retry started before 30 seconds");

    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(runner.count(Asked::Synthesis(1)), 2);
    assert!(paused_entries(&view).is_empty());
}

// Failed turns and the working-tree check together. The check runs once a phase is over, which is
// when its last turn has answered, sat out or failed for good, and never while a retry waits.

/// A manager as `manager` makes, whose working tree is `tree`, which a script changes by hand.
fn manager_over(
    storage: &Path,
    runner: Arc<Fake>,
    clock: Arc<AtomicI64>,
    tree: Arc<test_fakes::FakeTree>,
) -> (RoomManager, Receiver<RoomView>) {
    watched_manager_over(storage, runner, Arc::new(move || clock.load(Ordering::SeqCst)), tree)
}

fn tree_changes(view: &RoomView) -> Vec<&TreeChange> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::TreeChange { change, .. } => Some(change),
            _ => None,
        })
        .collect()
}

#[test]
fn the_tree_is_checked_after_a_phase_in_which_a_seat_sat_out_and_the_pause_names_that_seat_too() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(test_fakes::FakeTree::default());
    let writer = tree.clone();
    // The first proposal run fails, and its retry, the fourth proposal run, writes a file and fails
    let runner = Fake::new(move |call| match (call.asked, call.n) {
        (Asked::Proposal, 0) => Act::Fail("Claude exited with an error."),
        (Asked::Proposal, 3) => {
            writer.write("src/lib.rs");
            Act::Fail("Claude returned an empty reply.")
        }
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager_over(&storage, runner.clone(), clock.clone(), tree);
    let id = rooms.start(project.to_str().unwrap(), &seats(3)).unwrap().state.id.to_string();
    wait_for(&changes, |v| !failed_entries(v).is_empty());
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    assert_eq!(sat_out(&view).len(), 1);
    let change = view.state.tree_change.clone().expect("the pause says what changed");
    assert_eq!((change.phase, change.round), (Phase::Proposals, 0));
    assert_eq!(change.seat_ids, ["seat-1", "seat-2", "seat-3"], "the seat that sat out ran a turn in the phase");
    assert_eq!(change.files, ["src/lib.rs"]);
    sleep(150);
    assert_eq!(runner.count(Asked::Synthesis(1)), 0, "a room paused for a tree change went on");

    // Resume takes the tree as it is, and the two answers take the room on
    rooms.resume(&id).unwrap();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(tree_changes(&view).len(), 1);
    assert_eq!(runner.count(Asked::Proposal), 4);
}

#[test]
fn the_tree_is_not_checked_while_a_retry_waits_and_a_room_paused_for_a_tree_change_starts_no_run() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(test_fakes::FakeTree::default());
    let writer = tree.clone();
    // The first proposal run writes a file and fails; its retry answers
    let runner = Fake::new(move |call| match (call.asked, call.n) {
        (Asked::Proposal, 0) => {
            writer.write("src/lib.rs");
            Act::Fail("Claude exited with an error.")
        }
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager_over(&storage, runner.clone(), clock.clone(), tree);
    rooms.start(project.to_str().unwrap(), &seats(2)).unwrap();

    // One turn answered and the other waits for its retry: the phase isn't over
    wait_for(&changes, |v| turn_states(v) == [TurnState::Answered, TurnState::Retrying]);
    sleep(150);
    let view = rooms.rooms().remove(0);
    assert_eq!(view.state.status, RoomStatus::Running, "the room paused while a retry waited");
    assert_eq!(view.state.tree_change, None);
    assert!(tree_changes(&view).is_empty());

    // The retry ends the phase, and only then is the tree checked
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    assert_eq!(turn_states(&view), [TurnState::Answered, TurnState::Answered], "no turn waits for a retry");
    let change = view.state.tree_change.clone().expect("the pause says what changed");
    assert_eq!(change.seat_ids, ["seat-1", "seat-2"]);
    assert_eq!(change.files, ["src/lib.rs"]);

    // However long the pause lasts, no retry and no new phase starts
    clock.store(NOW + 20 * MINUTE, Ordering::SeqCst);
    sleep(150);
    assert_eq!(runner.count(Asked::Proposal), 3);
    assert_eq!(runner.count(Asked::Synthesis(1)), 0);
    assert_eq!(rooms.rooms()[0].state.pause_reason, Some(PauseReason::TreeChange));
}

/// A pause has exactly one reason. When a phase ends with a changed tree and with too few answers,
/// the tree change is the reason first; Resume past it finds too few answers, and pauses for that.
#[test]
fn a_phase_with_a_tree_change_and_too_few_answers_pauses_for_the_tree_change_then_on_resume_for_too_few_answers() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(test_fakes::FakeTree::default());
    let writer = tree.clone();
    // One seat's first run fails, and its retry, the third proposal run, writes a file and fails
    let runner = Fake::new(move |call| match (call.asked, call.n) {
        (Asked::Proposal, 0) => Act::Fail("Claude exited with an error."),
        (Asked::Proposal, 2) => {
            writer.write("src/lib.rs");
            Act::Fail("Claude returned an empty reply.")
        }
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager_over(&storage, runner.clone(), clock.clone(), tree);
    let id = rooms.start(project.to_str().unwrap(), &seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| !failed_entries(v).is_empty());
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    assert!(view.state.tree_change.is_some());
    assert!(paused_entries(&view).is_empty(), "the pause has one reason: {:?}", paused_entries(&view));

    // Resume takes the tree as it is; the phase still has one answer, so the room pauses for that
    let resumed = rooms.resume(&id).unwrap();
    assert_eq!(resumed.state.status, RoomStatus::Paused);
    assert_eq!(resumed.state.pause_reason, Some(PauseReason::TooFewAnswers));
    assert_eq!(resumed.state.tree_change, None);
    assert_eq!(paused_entries(&resumed), [(Phase::Proposals, PauseReason::TooFewAnswers)]);
    assert_eq!(resumed.state.phase, Phase::Proposals);
    sleep(150);
    assert_eq!(runner.count(Asked::Proposal), 3, "a failed turn ran again before Resume");
    assert_eq!(runner.count(Asked::Synthesis(1)), 0);

    // The second Resume runs the failed turn again, and the change resumed past pauses nothing more
    rooms.resume(&id).unwrap();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(runner.count(Asked::Proposal), 4);
    assert_eq!(tree_changes(&view).len(), 1);
    assert_eq!(paused_entries(&view).len(), 1);
}

#[test]
fn the_tree_is_checked_after_a_phase_that_benched_seats_and_a_later_pause_names_only_the_seats_that_ran() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(test_fakes::FakeTree::default());
    let writer = tree.clone();
    // Four seats; two of them fail every run of Proposals and of Review 1, and are benched there.
    // Those two never answered, so they have no session to resume. A file is written in Review 1,
    // and another in Review 2
    let runner = Fake::new(move |call| match (call.asked, call.n) {
        (Asked::Proposal, 0 | 1 | 4 | 5) => Act::Fail("Claude exited with an error."),
        (Asked::Review(1), _) if !call.resumed => {
            writer.write("review-1.txt");
            Act::Fail("Claude exited with an error.")
        }
        (Asked::Review(2), _) => {
            writer.write("review-2.txt");
            good(call)
        }
        _ => good(call),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager_over(&storage, runner.clone(), clock.clone(), tree);
    let setup = SetupInput { round_cap: Some(serde_json::json!(2)), ..seats(4) };
    let id = rooms.start(project.to_str().unwrap(), &setup).unwrap().state.id.to_string();
    wait_for(&changes, |v| failed_entries(v).len() == 2);
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    wait_for(&changes, |v| v.state.phase == Phase::Review);
    wait_for(&changes, |v| failed_entries(v).len() == 6);
    clock.store(NOW + 60 * SECOND, Ordering::SeqCst);

    // Review 1 benched two seats, and its tree is checked all the same
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    let benched: Vec<String> = view.state.seats.iter().filter(|s| s.benched).map(|s| s.id.clone()).collect();
    assert_eq!(benched.len(), 2);
    let change = view.state.tree_change.clone().expect("the pause says what changed");
    assert_eq!((change.phase, change.round), (Phase::Review, 1));
    assert_eq!(change.seat_ids, ["seat-1", "seat-2", "seat-3", "seat-4"], "every seat ran a turn in Review 1");
    assert_eq!(change.files, ["review-1.txt"]);

    // In Review 2 the benched seats get no turn, so a change there names only the other two
    rooms.resume(&id).unwrap();
    let view = wait_for(&changes, |v| v.state.tree_change.as_ref().is_some_and(|c| c.round == 2));
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    let change = view.state.tree_change.clone().unwrap();
    assert_eq!(change.phase, Phase::Review);
    let ran: Vec<String> = view.state.seats.iter().filter(|s| !s.benched).map(|s| s.id.clone()).collect();
    assert_eq!(change.seat_ids, ran);
    assert_eq!(change.files, ["review-2.txt"]);
    assert_eq!(runner.count(Asked::Review(2)), 2);
    assert_eq!(tree_changes(&view).len(), 2);
}
