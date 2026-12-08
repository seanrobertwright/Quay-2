//! Pause, Resume, Stop and interjections, through the room manager: built over a scripted fake seat
//! runner, a fake clock, a fake working-tree check and a temporary folder, and driven with the
//! commands the tab sends. No test starts a real CLI.

use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use crate::slices::group_chat::adapters::{ParsedReply, Usage};
use crate::slices::group_chat::room::{Entry, PauseReason, Phase, RoomStatus, RoomView, SeatInput, SetupInput, TurnState};
use crate::slices::group_chat::run_tie::{RunProcess, RunTie};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{wait_for, watched_manager};
use super::RoomManager;

const PROBLEM: &str = "Why is the build slow?";

/// A fake run's process tree. A stubborn one outlives being killed.
struct FakeTree {
    pid: u32,
    killed: AtomicBool,
    stubborn: bool,
}

impl RunProcess for FakeTree {
    fn pid(&self) -> u32 {
        self.pid
    }
    fn kill(&self) {
        self.killed.store(true, Ordering::SeqCst);
    }
    fn alive(&self) -> bool {
        self.stubborn || !self.killed.load(Ordering::SeqCst)
    }
}

/// A seat runner whose runs hold their answer until the test lets them through, unless they are
/// killed first, when they answer with a partial reply that must be thrown away. A run hands its
/// tie a fake process tree, which is stubborn while `stubborn` is set.
struct Gated {
    /// How many runs, in the order they started, may answer.
    open: Mutex<usize>,
    changed: Condvar,
    requests: Mutex<Vec<SeatRunRequest>>,
    next_pid: AtomicU32,
    stubborn: AtomicBool,
}

impl Gated {
    fn new() -> Arc<Self> {
        Arc::new(Gated {
            open: Mutex::new(0),
            changed: Condvar::new(),
            requests: Mutex::new(Vec::new()),
            next_pid: AtomicU32::new(4100),
            stubborn: AtomicBool::new(false),
        })
    }

    fn open_gate(&self) {
        self.let_through(usize::MAX);
    }

    /// Lets the first `count` runs answer.
    fn let_through(&self, count: usize) {
        *self.open.lock().unwrap() = count;
        self.changed.notify_all();
    }

    fn requests(&self) -> Vec<SeatRunRequest> {
        self.requests.lock().unwrap().clone()
    }

    /// Waits until `count` runs have started.
    fn wait_for_runs(&self, count: usize) {
        for _ in 0..500 {
            if self.requests().len() >= count {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("only {} of {count} runs started", self.requests().len());
    }
}

/// What a run answers, read from Quay's prompt.
fn answer(prompt: &str) -> String {
    if prompt.contains("this is your deadlock summary") {
        "## Competing options\n\nNone".to_string()
    } else if prompt.contains("You are the Synthesizer") {
        "## Problem\n\np\n\n## Agreed approach\n\nDRAFT\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. Do it.\n\n\
         ## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n## Open disagreements\n\n- none"
            .to_string()
    } else if prompt.contains("'s Review: answer") && prompt.contains("PLEASE OBJECT.") {
        "No.\nVERDICT: OBJECT".to_string()
    } else if prompt.contains("'s Review: answer") {
        "Fine.\nVERDICT: AGREE".to_string()
    } else {
        "A PROPOSAL.".to_string()
    }
}

impl SeatRunner for Gated {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        self.run_tied(request, &RunTie::new())
    }

    fn run_tied(&self, request: SeatRunRequest, tie: &RunTie) -> Result<ParsedReply, String> {
        let tree = Arc::new(FakeTree {
            pid: self.next_pid.fetch_add(1, Ordering::SeqCst),
            killed: AtomicBool::new(false),
            stubborn: self.stubborn.load(Ordering::SeqCst),
        });
        let held = tie.hold(tree.clone());
        let text = answer(&request.prompt);
        let n = {
            let mut requests = self.requests.lock().unwrap();
            requests.push(request);
            requests.len() - 1
        };
        let mut open = self.open.lock().unwrap();
        while held && n >= *open && !tree.killed.load(Ordering::SeqCst) {
            open = self.changed.wait_timeout(open, Duration::from_millis(10)).unwrap().0;
        }
        drop(open);
        let text = if tree.killed.load(Ordering::SeqCst) { "PARTIAL-REPLY".to_string() } else { text };
        Ok(ParsedReply {
            text,
            session_id: "11111111-1111-4111-8111-111111111111".to_string(),
            usage: Usage { input_tokens: 10, output_tokens: 2, cost_usd: Some(0.01) },
        })
    }
}

fn manager(storage: &std::path::Path, runner: Arc<Gated>, clock: Arc<AtomicI64>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager(storage, runner, Arc::new(move || clock.load(Ordering::SeqCst)))
}

fn two_seats() -> SetupInput {
    SetupInput {
        problem: PROBLEM.to_string(),
        participants: vec![SeatInput { cli: "claude".into(), ..Default::default() }, SeatInput { cli: "claude".into(), ..Default::default() }],
        synthesizer: None,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
        debate: false,
    }
}

fn replies(view: &RoomView) -> Vec<String> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Reply { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect()
}

fn no_more_runs_after(runner: &Gated, count: usize) {
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(runner.requests().len(), count, "a run started while it shouldn't");
}

#[test]
fn pause_keeps_running_turns_replies_and_starts_no_new_turn_until_resume() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    let id = rooms.start(project.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    runner.wait_for_runs(2);

    let paused = rooms.pause(&id).unwrap();
    assert_eq!(paused.state.status, RoomStatus::Paused);
    assert_eq!(paused.state.pause_reason, Some(PauseReason::Operator));
    runner.open_gate();
    let view = wait_for(&changes, |v| v.state.turns.iter().all(|t| t.state == TurnState::Answered));

    assert_eq!(view.state.status, RoomStatus::Paused);
    assert_eq!(replies(&view), ["A PROPOSAL.", "A PROPOSAL."], "the running turns' replies are kept");
    no_more_runs_after(&runner, 2);
    assert_eq!(rooms.room(&id).unwrap().state.phase, Phase::Proposals);

    let resumed = rooms.resume(&id).unwrap();
    assert_eq!(resumed.state.status, RoomStatus::Running);
    assert_eq!(resumed.state.pause_reason, None);
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert!(runner.requests()[2].prompt.contains("You are the Synthesizer"));
}

fn seats(count: usize) -> SetupInput {
    SetupInput { participants: (0..count).map(|_| SeatInput { cli: "claude".into(), ..Default::default() }).collect(), ..two_seats() }
}

#[test]
fn turns_queued_for_a_slot_when_the_room_pauses_are_held_until_resume() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    // Seven seats: five runs take the pool's slots and two wait for one
    let id = rooms.start(project.to_str().unwrap(), &seats(7)).unwrap().state.id.to_string();
    runner.wait_for_runs(5);

    rooms.pause(&id).unwrap();
    runner.open_gate();
    let view = wait_for(&changes, |v| v.state.turns.iter().filter(|t| t.state == TurnState::Answered).count() == 5);
    assert_eq!(view.state.turns.iter().filter(|t| t.state == TurnState::Queued).count(), 2);
    no_more_runs_after(&runner, 5);

    rooms.resume(&id).unwrap();
    wait_for(&changes, |v| v.state.phase == Phase::Proposals && v.state.turns.iter().all(|t| t.state == TurnState::Answered));
    assert!(runner.requests()[5..7].iter().all(|r| !r.prompt.contains("You are the Synthesizer")), "the held turns are Proposals");
}

fn stopped(view: &RoomView) -> bool {
    view.state.status == RoomStatus::Stopped
}

#[test]
fn stop_kills_running_turns_discards_their_partial_replies_and_ends_the_room_as_stopped() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    let id = rooms.start(project.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    runner.wait_for_runs(2);

    let asked = rooms.stop(&id).unwrap();
    assert!(asked.state.stopping);
    assert_ne!(asked.state.status, RoomStatus::Stopped, "Stopped shows only once every tree has gone");
    let view = wait_for(&changes, stopped);

    assert!(replies(&view).is_empty(), "a killed turn's partial reply was kept: {:?}", replies(&view));
    assert!(view.state.strays.is_empty());
    assert!(!view.state.stopping);
    runner.open_gate();
    no_more_runs_after(&runner, 2);
    let saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(storage.join(&id).join("state.json")).unwrap()).unwrap();
    assert_eq!(saved["status"], "stopped");
    assert!(replies(&rooms.room(&id).unwrap()).is_empty());
}

#[test]
fn only_live_rooms_are_listed_by_folder_and_a_stopped_one_is_not() {
    let live = TempDir::new("gc-live");
    let ended = TempDir::new("gc-ended");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    rooms.start(live.to_str().unwrap(), &two_seats()).unwrap();
    let id = rooms.start(ended.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    runner.wait_for_runs(4);

    rooms.stop(&id).unwrap();
    wait_for(&changes, stopped);

    assert_eq!(rooms.live_room_folders(), vec![live.to_str().unwrap().to_string()]);
    runner.open_gate();
}

#[test]
fn a_tree_still_alive_5_seconds_after_stop_is_named_with_its_seat_and_process_id() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    runner.stubborn.store(true, Ordering::SeqCst);
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    let id = rooms.start(project.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    runner.wait_for_runs(2);

    rooms.stop(&id).unwrap();
    clock.store(NOW + 4_999, Ordering::SeqCst);
    std::thread::sleep(Duration::from_millis(150));
    let waiting = rooms.room(&id).unwrap();
    assert!(waiting.state.stopping && waiting.state.status == RoomStatus::Running, "the room waits for its trees");

    clock.store(NOW + 5_000, Ordering::SeqCst);
    let view = wait_for(&changes, stopped);
    let mut strays: Vec<(String, u32)> = view.state.strays.iter().map(|s| (s.seat_id.clone(), s.pid)).collect();
    strays.sort();
    // The two runs start in parallel, so which seat's run took which of the fake's process ids varies
    let seats: Vec<&str> = strays.iter().map(|(seat, _)| seat.as_str()).collect();
    assert_eq!(seats, ["seat-1", "seat-2"]);
    let mut pids: Vec<u32> = strays.iter().map(|(_, pid)| *pid).collect();
    pids.sort();
    assert_eq!(pids, [4100, 4101]);
    assert_eq!(view.state.status_since_ms, NOW + 5_000);
}

#[test]
fn stop_applies_to_a_paused_room_and_not_at_the_gate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    let paused = rooms.start(project.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    runner.wait_for_runs(2);
    rooms.pause(&paused).unwrap();
    rooms.stop(&paused).unwrap();
    wait_for(&changes, |v| v.state.id.to_string() == paused && stopped(v));

    let other = TempDir::new("gc-project-2");
    runner.open_gate();
    let at_gate = rooms.start(other.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.id.to_string() == at_gate && v.state.status == RoomStatus::AtTheGate);
    let err = rooms.stop(&at_gate).unwrap_err();
    assert!(err.contains("gate"), "{err}");
    assert_eq!(rooms.room(&at_gate).unwrap().state.status, RoomStatus::AtTheGate);
}

#[test]
fn a_room_ends_once_a_final_status_cant_be_left() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    let stopped_id = rooms.start(project.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    runner.wait_for_runs(2);
    rooms.stop(&stopped_id).unwrap();
    wait_for(&changes, stopped);

    let other = TempDir::new("gc-project-2");
    runner.open_gate();
    let discarded = rooms.start(other.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.id.to_string() == discarded && v.state.status == RoomStatus::AtTheGate);
    rooms.discard(&discarded).unwrap();

    for (id, status) in [(&stopped_id, RoomStatus::Stopped), (&discarded, RoomStatus::Discarded)] {
        assert!(rooms.pause(id).is_err());
        assert!(rooms.resume(id).is_err());
        assert!(rooms.stop(id).is_err());
        assert!(rooms.discard(id).is_err());
        assert!(rooms.interject(id, "One more thing.").is_err());
        assert_eq!(rooms.room(id).unwrap().state.status, status);
    }
}

/// The prompts of every run so far that `pick` holds for.
fn prompts(runner: &Gated, pick: impl Fn(&str) -> bool) -> Vec<String> {
    runner.requests().into_iter().map(|r| r.prompt).filter(|p| pick(p)).collect()
}

fn is_synthesis(prompt: &str) -> bool {
    prompt.contains("You are the Synthesizer")
}

fn is_review(prompt: &str) -> bool {
    prompt.contains("'s Review: answer")
}

fn interjections(view: &RoomView) -> Vec<(Phase, u32, String)> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Interjection { phase, round, text, .. } => Some((*phase, *round, text.clone())),
            _ => None,
        })
        .collect()
}

const MARKED: &str = "A message from the operator, word for word:

MIND THE TESTS.

---

";

#[test]
fn an_interjection_appears_in_every_prompt_of_the_next_phase_and_in_none_of_the_running_one() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    let id = rooms.start(project.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    // The proposals answer; the Synthesis holds
    runner.let_through(2);
    runner.wait_for_runs(3);

    let sent = rooms.interject(&id, "  MIND THE TESTS.
").unwrap();
    assert_eq!(interjections(&sent), [(Phase::Review, 1, "MIND THE TESTS.".to_string())], "shown at once, labelled");
    runner.open_gate();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);

    let reviews = prompts(&runner, is_review);
    assert_eq!(reviews.len(), 2);
    assert!(reviews.iter().all(|p| p.starts_with(MARKED)), "every Review prompt starts with it");
    assert!(prompts(&runner, |p| !is_review(p)).iter().all(|p| !p.contains("MIND THE TESTS")), "not in the running phase");
    // The stream shows the Review prompt as it was sent
    let shown = view.transcript.iter().find_map(|e| match e {
        Entry::Prompt { phase: Phase::Review, text, .. } => Some(text.clone()),
        _ => None,
    });
    assert!(shown.unwrap().starts_with(MARKED));
    assert!(view.state.pending_interjections.is_empty());
}

#[test]
fn an_interjection_reaches_the_synthesizer_and_one_sent_while_paused_joins_the_next_phase() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    let id = rooms.start(project.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    runner.wait_for_runs(2);
    rooms.pause(&id).unwrap();
    runner.open_gate();
    wait_for(&changes, |v| v.state.turns.iter().all(|t| t.state == TurnState::Answered));

    let sent = rooms.interject(&id, "MIND THE TESTS.").unwrap();
    assert_eq!(interjections(&sent), [(Phase::Synthesis, 1, "MIND THE TESTS.".to_string())]);
    no_more_runs_after(&runner, 2);
    rooms.resume(&id).unwrap();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);

    let synthesis = prompts(&runner, is_synthesis);
    assert_eq!(synthesis.len(), 1);
    assert!(synthesis[0].starts_with(MARKED), "the Synthesizer's prompt starts with it");
    assert!(prompts(&runner, |p| !is_synthesis(p)).iter().all(|p| !p.contains("MIND THE TESTS")));
}

#[test]
fn an_interjection_is_refused_at_the_gate_and_when_blank() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    let id = rooms.start(project.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    assert!(rooms.interject(&id, "   ").is_err());
    runner.open_gate();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    let err = rooms.interject(&id, "Late.").unwrap_err();
    assert!(err.contains("at the gate"), "{err}");
    assert!(interjections(&rooms.room(&id).unwrap()).is_empty());
}

#[test]
fn an_interjection_sent_during_a_review_that_reaches_consensus_reaches_no_prompt() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    let id = rooms.start(project.to_str().unwrap(), &two_seats()).unwrap().state.id.to_string();
    // The proposals and the Synthesis answer; the Reviews hold
    runner.let_through(3);
    runner.wait_for_runs(5);

    let sent = rooms.interject(&id, "MIND THE TESTS.").unwrap();
    assert_eq!(interjections(&sent), [(Phase::Synthesis, 2, "MIND THE TESTS.".to_string())]);
    runner.open_gate();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);

    assert_eq!(view.state.gate.as_ref().unwrap().facts.rounds_run, 1, "the tab reads this to say no seat got it");
    assert!(runner.requests().iter().all(|r| !r.prompt.contains("MIND THE TESTS")));
    assert_eq!(runner.requests().len(), 5, "no run starts at the gate");
}

#[test]
fn an_interjection_sent_during_the_capped_review_joins_the_deadlock_summary_and_none_is_taken_during_it() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new();
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    let setup = SetupInput { round_cap: Some(serde_json::json!(1)), ..two_seats() };
    let id = rooms.start(project.to_str().unwrap(), &setup).unwrap().state.id.to_string();
    // The proposals answer; the Synthesis holds. Both Review answers of round 1 will object.
    runner.let_through(2);
    runner.wait_for_runs(3);
    rooms.interject(&id, "PLEASE OBJECT.").unwrap();
    // The Synthesis answers; the Reviews of the room's last round hold
    runner.let_through(3);
    runner.wait_for_runs(5);

    let sent = rooms.interject(&id, "MIND THE TESTS.").unwrap();
    assert_eq!(interjections(&sent)[1], (Phase::Deadlock, 1, "MIND THE TESTS.".to_string()));
    // The Reviews answer; the deadlock summary holds
    runner.let_through(5);
    runner.wait_for_runs(6);
    let err = rooms.interject(&id, "Late.").unwrap_err();
    assert!(err.contains("deadlock summary"), "{err}");
    runner.open_gate();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);

    let summary = &runner.requests()[5].prompt;
    assert!(summary.contains("this is your deadlock summary") && summary.starts_with(MARKED), "{summary}");
    assert_eq!(interjections(&view).len(), 2, "the refused one isn't shown");
}
