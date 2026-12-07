//! The defects the live checks of pause, stop and the phase cards found, and those found merging
//! the tickets beside them, through the room manager: built over a scripted fake seat runner, a
//! fake clock, a fake working-tree check and a temporary folder, and driven with the commands the
//! tab sends. No test starts a real CLI.
//!
//! Seat runs start in parallel, so no test assumes which seat's run starts first: a script answers
//! by what a run was asked and its place among the runs asked the same, and a test finds a seat by
//! what it answered.

use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::slices::group_chat::adapters::{ParsedReply, Usage};
use crate::slices::group_chat::room::{Entry, PauseReason, Phase, RoomStatus, RoomView, SeatInput, SetupInput, TurnState};
use crate::slices::group_chat::run_tie::{RunProcess, RunTie};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::slices::group_chat::tree_check::hooks_tests::repo;
use crate::slices::group_chat::tree_check::GitTreeCheck;
use crate::slices::group_chat::waiting::waiting_of;
use crate::test_support::TempDir;

use super::test_fakes::{FakeTree, NOW};
use super::RoomManager;

const MINUTE: i64 = 60_000;

/// What a run was asked, read from Quay's prompt.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Asked {
    Proposal,
    Synthesis,
    Review,
    Deadlock,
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

const PROPOSAL: &str = "A PROPOSAL.";
const DRAFT: &str = "## Problem\n\np\n\n## Agreed approach\n\nDRAFT\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. Do it.\n\n\
                     ## Risks and open questions\n\nk\n\n## Reservations\n\nWhat the Synthesizer wrote.\n\n## Open disagreements\n\n- none";
const AGREE: &str = "VERDICT: AGREE";
const DEADLOCK: &str = "## Competing options\n\nNone";

/// What a scripted run does.
#[derive(Clone, Copy)]
enum Act {
    /// Answers `text` at once, spending `usd`.
    Answer(&'static str, f64),
    /// Answers `text`, spending `usd`, once the test releases held runs.
    Hold(&'static str, f64),
    /// Fails and reports no usage.
    Fail,
    /// Fails, and its output still reports that it spent `usd`.
    FailSpent(f64),
    /// Runs until it is killed; its process tree then stays alive until the test lets it die.
    Hang,
}

/// The ordinary answer to each prompt, each spending 10 cents.
fn answer(what: Asked) -> Act {
    match what {
        Asked::Proposal => Act::Answer(PROPOSAL, 0.1),
        Asked::Synthesis => Act::Answer(DRAFT, 0.1),
        Asked::Review | Asked::Reprompt => Act::Answer(AGREE, 0.1),
        Asked::Deadlock => Act::Answer(DEADLOCK, 0.1),
    }
}

/// A fake run's process tree: alive until killed, and after that while the test keeps it lingering.
struct FakeProcess {
    pid: u32,
    killed: AtomicBool,
    lingering: Arc<AtomicBool>,
}

impl RunProcess for FakeProcess {
    fn pid(&self) -> u32 {
        self.pid
    }
    fn kill(&self) {
        self.killed.store(true, Ordering::SeqCst);
    }
    fn alive(&self) -> bool {
        !self.killed.load(Ordering::SeqCst) || self.lingering.load(Ordering::SeqCst)
    }
}

type Script = dyn Fn(Asked, usize) -> Act + Send + Sync;

/// A seat runner that does what `script` says for each run, given what it was asked and its place
/// among the runs asked the same. It reports usage per run, as PiG does, so the seats are PiG's.
struct Live {
    script: Box<Script>,
    runs: Mutex<Vec<Asked>>,
    released: AtomicBool,
    /// A killed run's tree stays alive while this is set.
    lingering: Arc<AtomicBool>,
    next_pid: AtomicU32,
}

impl Live {
    fn new(script: impl Fn(Asked, usize) -> Act + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Live {
            script: Box::new(script),
            runs: Mutex::new(Vec::new()),
            released: AtomicBool::new(false),
            lingering: Arc::new(AtomicBool::new(false)),
            next_pid: AtomicU32::new(5100),
        })
    }

    fn count(&self, what: Asked) -> usize {
        self.runs.lock().unwrap().iter().filter(|a| **a == what).count()
    }

    fn release(&self) {
        self.released.store(true, Ordering::SeqCst);
    }

    fn act(&self, request: SeatRunRequest, tie: &RunTie) -> (Result<ParsedReply, String>, Option<Usage>) {
        let what = asked(&request.prompt);
        // The run hands its tree over before it counts as started, so a test that saw it start can
        // move the clock to its timeout
        let pid = self.next_pid.fetch_add(1, Ordering::SeqCst);
        let process = Arc::new(FakeProcess { pid, killed: AtomicBool::new(false), lingering: self.lingering.clone() });
        tie.hold(process.clone());
        let n = {
            let mut runs = self.runs.lock().unwrap();
            let n = runs.iter().filter(|a| **a == what).count();
            runs.push(what);
            n
        };
        let usage = |usd: f64| Usage { input_tokens: 10, output_tokens: 2, cost_usd: Some(usd) };
        let (text, usd) = match (self.script)(what, n) {
            Act::Answer(text, usd) => (text, usd),
            Act::Hold(text, usd) => {
                while !self.released.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(5));
                }
                (text, usd)
            }
            Act::Fail => return (Err("The run failed.".to_string()), None),
            Act::FailSpent(usd) => return (Err("The run failed after spending.".to_string()), Some(usage(usd))),
            Act::Hang => {
                while !process.killed.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(5));
                }
                return (Err("Killed.".to_string()), None);
            }
        };
        let session = request.resume.clone().unwrap_or_else(|| "22222222-2222-4222-8222-222222222222".to_string());
        (Ok(ParsedReply { text: text.to_string(), session_id: session, usage: usage(usd) }), None)
    }
}

impl SeatRunner for Live {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        self.act(request, &RunTie::new()).0
    }
    fn run_tied(&self, request: SeatRunRequest, tie: &RunTie) -> Result<ParsedReply, String> {
        self.act(request, tie).0
    }
    fn run_tied_with_spend(&self, request: SeatRunRequest, tie: &RunTie) -> (Result<ParsedReply, String>, Option<Usage>) {
        self.act(request, tie)
    }
}

/// `count` PiG seats with the given round cap, budget and turn timeout, as the tab sends them.
fn pig_seats(count: usize, round_cap: Value, budget: Value, turn_timeout_minutes: Value) -> SetupInput {
    SetupInput {
        problem: "Why is the build slow?".to_string(),
        participants: (0..count).map(|_| SeatInput { cli: "pig".into(), ..Default::default() }).collect(),
        synthesizer: None,
        round_cap: Some(round_cap),
        budget: Some(budget),
        turn_timeout_minutes: Some(turn_timeout_minutes),
        debate: false,
    }
}

struct Room {
    rooms: RoomManager,
    id: String,
    clock: Arc<AtomicI64>,
    tree: Arc<FakeTree>,
    storage: TempDir,
    _project: TempDir,
}

fn start(runner: &Arc<Live>, setup: SetupInput) -> Room {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    let tree = Arc::new(FakeTree::default());
    let read = clock.clone();
    let rooms = RoomManager::new(storage.to_path_buf(), runner.clone(), Arc::new(move || read.load(Ordering::SeqCst)), tree.clone());
    let id = rooms.start(project.to_str().unwrap(), &setup).unwrap().state.id.to_string();
    Room { rooms, id, clock, tree, storage, _project: project }
}

impl Room {
    fn view(&self) -> RoomView {
        self.rooms.room(&self.id).unwrap()
    }

    fn wait_until(&self, done: impl Fn(&RoomView) -> bool) -> RoomView {
        wait_for(&self.rooms, &self.id, done)
    }

    fn set_clock(&self, at: i64) {
        self.clock.store(at, Ordering::SeqCst);
    }
}

/// Room `id` once `done` holds of it, looking every 10 ms, a thousand times at most.
fn wait_for(rooms: &RoomManager, id: &str, done: impl Fn(&RoomView) -> bool) -> RoomView {
    for _ in 0..1000 {
        let view = rooms.room(id).unwrap();
        if done(&view) {
            return view;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let view = rooms.room(id).unwrap();
    panic!("the room never got there: {:?} {:?} {:?}", view.state.status, view.state.pause_reason, view.state.turns);
}

fn turns_in(view: &RoomView, state: TurnState) -> usize {
    view.state.turns.iter().filter(|t| t.state == state).count()
}

fn at_gate(view: &RoomView) -> bool {
    view.state.status == RoomStatus::AtTheGate
}

/// Stop ends the room's open turns as stopped at once, so none is ever saved or shown as running.
#[test]
fn after_stop_no_turn_of_the_room_is_saved_as_running() {
    let runner = Live::new(|what, _| if what == Asked::Proposal { Act::Hang } else { answer(what) });
    let room = start(&runner, pig_seats(2, Value::Null, Value::Null, Value::Null));
    room.wait_until(|v| turns_in(v, TurnState::Running) == 2);

    let asked = room.rooms.stop(&room.id).unwrap();
    assert_eq!(turns_in(&asked, TurnState::Running), 0, "{:?}", asked.state.turns);
    let view = room.wait_until(|v| v.state.status == RoomStatus::Stopped);
    assert_eq!(turns_in(&view, TurnState::Stopped), 2, "{:?}", view.state.turns);
    let saved: Value = serde_json::from_slice(&std::fs::read(room.storage.join(&room.id).join("state.json")).unwrap()).unwrap();
    let states: Vec<&str> = saved["turns"].as_array().unwrap().iter().map(|t| t["state"].as_str().unwrap()).collect();
    assert_eq!(states, ["stopped", "stopped"]);
}

/// The draft before its Reservations heading: the five other sections, word for word.
fn before_reservations(plan: &str) -> &str {
    &plan[..plan.rfind("## Reservations").expect("a Reservations section")]
}

/// At a Consensus gate, Quay writes Reservations from the final Review's Agree reasons, word for
/// word under each seat's name, and the other five sections stay the agreed draft word for word.
#[test]
fn at_a_consensus_gate_reservations_hold_each_final_agree_s_reason_under_its_seat_s_name() {
    const REASON: &str = "Keep the cache small.\n\nWatch its memory.\n\nVERDICT: AGREE";
    let runner = Live::new(|what, n| match (what, n) {
        (Asked::Review, 0) => Act::Answer(REASON, 0.1),
        _ => answer(what),
    });
    let room = start(&runner, pig_seats(2, Value::Null, Value::Null, Value::Null));
    let view = room.wait_until(at_gate);

    let gave_reason = view
        .transcript
        .iter()
        .find_map(|e| match e {
            Entry::Reply { phase: Phase::Review, seat_id, text, .. } if text == REASON => Some(seat_id.clone()),
            _ => None,
        })
        .unwrap();
    let name = view.state.seat(&gave_reason).unwrap().name.clone();
    let plan = &view.state.gate.as_ref().unwrap().plan;
    let draft = &view.state.draft.as_ref().unwrap().plan;
    assert!(draft.ends_with("## Reservations\n\nWhat the Synthesizer wrote."), "{draft}");
    assert_eq!(before_reservations(plan), before_reservations(draft));
    assert_eq!(&plan[before_reservations(plan).len()..], format!("## Reservations\n\n### {name}\n\nKeep the cache small.\n\nWatch its memory."));
}

/// A room at its gate with no reasons given says so in Reservations: a seat that gave only its
/// verdict line adds nothing.
#[test]
fn a_room_at_its_gate_with_no_reasons_given_says_so_in_reservations() {
    let runner = Live::new(|what, _| answer(what));
    let room = start(&runner, pig_seats(2, Value::Null, Value::Null, Value::Null));
    let view = room.wait_until(at_gate);
    let plan = &view.state.gate.as_ref().unwrap().plan;
    assert_eq!(&plan[before_reservations(plan).len()..], "## Reservations\n\nNo seat gave a reason with its Agree in the final Review.");
}

/// A room the operator paused whose phase then ends with a changed tree pauses for the tree change
/// instead, and waits on the operator.
#[test]
fn an_operator_paused_room_whose_phase_ends_with_a_tree_change_pauses_for_the_change_and_waits() {
    let runner = Live::new(|what, _| if what == Asked::Proposal { Act::Hold(PROPOSAL, 0.1) } else { answer(what) });
    let room = start(&runner, pig_seats(2, Value::Null, Value::Null, Value::Null));
    room.wait_until(|v| turns_in(v, TurnState::Running) == 2);
    let paused = room.rooms.pause(&room.id).unwrap();
    assert_eq!(paused.state.pause_reason, Some(PauseReason::Operator));
    assert!(waiting_of(&paused.state).is_none(), "a room paused by the operator waits on nothing else");

    room.tree.write("src/lib.rs");
    runner.release();
    let view = room.wait_until(|v| v.state.pause_reason == Some(PauseReason::TreeChange));
    assert_eq!(view.state.tree_change.as_ref().unwrap().phase, Phase::Proposals);
    assert!(waiting_of(&view.state).is_some(), "the room waits on the operator");
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(runner.count(Asked::Synthesis), 0);
}

/// A hook file changed while a phase runs pauses the room for a tree change that names it, through
/// the real working-tree check on a throwaway repository.
#[test]
fn a_hook_changed_between_two_checks_pauses_the_room() {
    let project = repo();
    let storage = TempDir::new("gc-storage");
    let runner = Live::new(|what, _| if what == Asked::Proposal { Act::Hold(PROPOSAL, 0.1) } else { answer(what) });
    let rooms = RoomManager::new(storage.to_path_buf(), runner.clone(), Arc::new(|| NOW), Arc::new(GitTreeCheck));
    let setup = pig_seats(2, Value::Null, Value::Null, Value::Null);
    let id = rooms.start(project.to_str().unwrap(), &setup).unwrap().state.id.to_string();
    wait_for(&rooms, &id, |v| turns_in(v, TurnState::Running) == 2);

    std::fs::write(project.join(".git/hooks/pre-commit"), "#!/bin/sh\necho hi\n").unwrap();
    runner.release();
    let view = wait_for(&rooms, &id, |v| v.state.pause_reason == Some(PauseReason::TreeChange));
    let change = view.state.tree_change.as_ref().unwrap();
    assert_eq!((change.phase, change.files.clone()), (Phase::Proposals, vec!["(git hooks)/pre-commit".to_string()]));
    assert_eq!(runner.count(Asked::Synthesis), 0);
}

/// A run killed at its turn timeout ends its turn only once its process tree has gone, or the stop
/// patience has passed, so the working-tree check after the phase never runs while it may still
/// write.
#[test]
fn the_tree_check_after_a_timed_out_run_waits_for_its_tree_to_go() {
    let runner = Live::new(|what, n| match (what, n) {
        (Asked::Proposal, 2 | 3) => Act::Hang,
        _ => answer(what),
    });
    runner.lingering.store(true, Ordering::SeqCst);
    let room = start(&runner, pig_seats(3, Value::Null, Value::Null, json!(2)));
    room.wait_until(|v| turns_in(v, TurnState::Answered) == 2 && turns_in(v, TurnState::Running) == 1);
    room.wait_until(|_| runner.count(Asked::Proposal) == 3);

    // The timeout kills the run, whose tree lingers: the turn waits for it, up to the stop patience
    room.set_clock(NOW + 2 * MINUTE);
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(turns_in(&room.view(), TurnState::Running), 1, "the turn ended while its tree was alive");
    room.set_clock(NOW + 2 * MINUTE + super::controls::STOP_PATIENCE_MS);
    let view = room.wait_until(|v| turns_in(v, TurnState::Retrying) == 1);
    let retry_at = view.state.turns.iter().find_map(|t| t.retry_at_ms).unwrap();

    // The retry times out too; a seat writes while its tree lingers, then the tree goes
    room.set_clock(retry_at);
    room.wait_until(|v| turns_in(v, TurnState::Running) == 1);
    room.wait_until(|_| runner.count(Asked::Proposal) == 4);
    room.set_clock(retry_at + 2 * MINUTE);
    std::thread::sleep(Duration::from_millis(150));
    room.tree.write("src/late.rs");
    assert_eq!(turns_in(&room.view(), TurnState::Running), 1, "the turn ended while its tree was alive");
    runner.lingering.store(false, Ordering::SeqCst);

    let view = room.wait_until(|v| v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    let change = view.state.tree_change.as_ref().unwrap();
    assert_eq!((change.phase, change.files.clone()), (Phase::Proposals, vec!["src/late.rs".to_string()]));
}

/// A re-prompt that comes due while the room is paused by the operator waits for Resume.
#[test]
fn a_room_paused_by_the_operator_starts_no_reprompt_until_resume() {
    let runner = Live::new(|what, n| match (what, n) {
        (Asked::Review, 0) => Act::Hold("It looks fine to me.", 0.1),
        (Asked::Review, _) => Act::Hold(AGREE, 0.1),
        _ => answer(what),
    });
    let room = start(&runner, pig_seats(2, Value::Null, Value::Null, Value::Null));
    room.wait_until(|v| v.state.phase == Phase::Review && turns_in(v, TurnState::Running) == 2);
    room.rooms.pause(&room.id).unwrap();
    runner.release();
    room.wait_until(|v| v.transcript.iter().any(|e| matches!(e, Entry::Reprompt { .. })));
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(runner.count(Asked::Reprompt), 0, "the re-prompt started while the room was paused");
    assert_eq!(room.view().state.status, RoomStatus::Paused);

    room.rooms.resume(&room.id).unwrap();
    room.wait_until(at_gate);
    assert_eq!(runner.count(Asked::Reprompt), 1);
}

/// A capped Review that ends with too few answers and the budget reached pauses for too few
/// answers first, and for the budget once Resume asks it to run again.
#[test]
fn a_capped_review_with_too_few_answers_and_the_budget_reached_pauses_for_too_few_answers_first() {
    let runner = Live::new(|what, n| match (what, n) {
        (Asked::Review, 0 | 2) => Act::Fail,
        (Asked::Review, 1) => Act::Hold(AGREE, 1.0),
        _ => answer(what),
    });
    let room = start(&runner, pig_seats(2, json!(1), json!(1), Value::Null));
    let view = room.wait_until(|v| v.state.phase == Phase::Review && turns_in(v, TurnState::Retrying) == 1);
    let retry_at = view.state.turns.iter().find_map(|t| t.retry_at_ms).unwrap();
    room.set_clock(retry_at);
    room.wait_until(|v| turns_in(v, TurnState::SatOut) == 1);
    runner.release();

    let view = room.wait_until(|v| v.state.status == RoomStatus::Paused);
    assert!(view.state.spent_usd() >= 1.0, "the budget is reached");
    assert_eq!(view.state.pause_reason, Some(PauseReason::TooFewAnswers));
    let view = room.rooms.resume(&room.id).unwrap();
    assert_eq!(view.state.pause_reason, Some(PauseReason::Budget));
}

/// A run that fails outright after spending is counted when its CLI still reported its usage.
#[test]
fn a_failed_run_that_reported_its_usage_is_counted() {
    let runner = Live::new(|what, n| match (what, n) {
        (Asked::Proposal, 0) => Act::FailSpent(0.5),
        _ => answer(what),
    });
    let room = start(&runner, pig_seats(2, Value::Null, Value::Null, Value::Null));
    let view = room.wait_until(|v| turns_in(v, TurnState::Retrying) == 1 && turns_in(v, TurnState::Answered) == 1);
    assert!((view.state.spent_usd() - 0.6).abs() < 1e-9, "spent {}", view.state.spent_usd());
}
