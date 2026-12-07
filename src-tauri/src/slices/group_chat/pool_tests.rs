//! The worker pool, through the room manager: at most 5 runs are in progress across every room, a
//! turn with no slot waits as queued, and rooms that have turns waiting take the free slots in
//! turn. The manager is built over a seat runner whose runs wait until the test lets them answer,
//! a fake clock, a fake working-tree check and a temporary folder. No test starts a real CLI.

use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use super::*;
use crate::slices::group_chat::adapters::{ParsedReply, Usage};
use crate::slices::group_chat::room::{Entry, Phase, SeatInput, SetupInput, TurnState};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use super::test_fakes::{CleanTree, NOW};
use crate::test_support::TempDir;

const WAIT: Duration = Duration::from_secs(10);

#[derive(Default)]
struct Gate {
    /// Every run asked for, in the order the runs started.
    started: Vec<SeatRunRequest>,
    /// Whether the test has let the run of the same number answer.
    released: Vec<bool>,
    in_progress: usize,
    /// The most runs that were in progress at once.
    most: usize,
}

/// A seat runner whose runs each wait, in progress, until the test lets them answer.
#[derive(Default)]
struct GatedRunner {
    gate: Mutex<Gate>,
    changed: Condvar,
}

impl GatedRunner {
    /// Waits until `count` runs have started, and returns the requests of every run started.
    fn wait_started(&self, count: usize) -> Vec<SeatRunRequest> {
        let gate = self.gate.lock().unwrap();
        let (gate, waited) = self.changed.wait_timeout_while(gate, WAIT, |g| g.started.len() < count).unwrap();
        assert!(!waited.timed_out(), "only {} of {count} runs started", gate.started.len());
        gate.started.clone()
    }

    /// Lets run number `n` answer.
    fn release(&self, n: usize) {
        self.gate.lock().unwrap().released[n] = true;
        self.changed.notify_all();
    }

    fn started(&self) -> usize {
        self.gate.lock().unwrap().started.len()
    }

    fn most(&self) -> usize {
        self.gate.lock().unwrap().most
    }
}

impl SeatRunner for GatedRunner {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let mut gate = self.gate.lock().unwrap();
        let n = gate.started.len();
        gate.started.push(request);
        gate.released.push(false);
        gate.in_progress += 1;
        gate.most = gate.most.max(gate.in_progress);
        self.changed.notify_all();
        let (mut gate, waited) = self.changed.wait_timeout_while(gate, WAIT, |g| !g.released[n]).unwrap();
        gate.in_progress -= 1;
        drop(gate);
        if waited.timed_out() {
            return Err(format!("run {n} was never let answer"));
        }
        Ok(ParsedReply {
            text: format!("Reply {n}."),
            session_id: format!("00000000-0000-4000-8000-{n:012}"),
            usage: Usage { input_tokens: 100, output_tokens: 20, cost_usd: Some(0.01) },
        })
    }
}

/// A manager over `storage` whose clock reads `clock`.
fn manager(storage: &Path, runner: Arc<GatedRunner>, clock: Arc<AtomicI64>) -> RoomManager {
    RoomManager::new(storage.to_path_buf(), runner, Arc::new(move || clock.load(Ordering::SeqCst)), Arc::new(CleanTree))
}

fn claude_seats(problem: &str, count: usize) -> SetupInput {
    SetupInput {
        problem: problem.to_string(),
        participants: (0..count).map(|_| SeatInput { cli: "claude".into(), ..Default::default() }).collect(),
        synthesizer: None,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
        debate: false,
    }
}

/// The room's Proposals answered. Once the last is in, the room moves on to Synthesis, so the
/// count is read from the transcript rather than the turns.
fn proposals_answered(view: &RoomView) -> usize {
    view.transcript.iter().filter(|e| matches!(e, Entry::Reply { phase: Phase::Proposals, .. })).count()
}

fn count(view: &RoomView, state: TurnState) -> usize {
    view.state.turns.iter().filter(|t| t.state == state).count()
}

#[test]
fn a_nine_seat_room_runs_five_turns_at_once_and_the_rest_wait_queued() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Arc::new(GatedRunner::default());
    let rooms = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));

    let started = rooms.start(project.to_str().unwrap(), &claude_seats("Nine voices.", 9)).unwrap();
    let id = started.state.id.to_string();
    runner.wait_started(5);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(runner.started(), 5, "a sixth run started with every slot taken");

    let view = rooms.room(&id).unwrap();
    assert_eq!((count(&view, TurnState::Running), count(&view, TurnState::Queued)), (5, 4));

    // Each answer frees a slot for one queued turn
    for n in 0..9 {
        runner.wait_started(n + 1);
        runner.release(n);
    }
    let view = (0..100)
        .map(|_| {
            std::thread::sleep(Duration::from_millis(20));
            rooms.room(&id).unwrap()
        })
        .find(|v| proposals_answered(v) == 9)
        .expect("every turn answered");
    assert_eq!(proposals_answered(&view), 9);
    assert_eq!(runner.most(), 5);
}

/// Polls room `id` until `done` holds for it.
fn room_when(rooms: &RoomManager, id: &str, done: impl Fn(&RoomView) -> bool) -> RoomView {
    for _ in 0..500 {
        let view = rooms.room(id).unwrap();
        if done(&view) {
            return view;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("room {id} never got there: {:?}", rooms.room(id).unwrap().state.turns);
}

#[test]
fn two_rooms_never_run_more_than_five_at_once_and_take_the_free_slots_in_turn() {
    let busy = TempDir::new("gc-busy");
    let other = TempDir::new("gc-other");
    let storage = TempDir::new("gc-storage");
    let runner = Arc::new(GatedRunner::default());
    let rooms = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));

    let a = rooms.start(busy.to_str().unwrap(), &claude_seats("The busy room.", 9)).unwrap().state.id.to_string();
    runner.wait_started(5);
    let b = rooms.start(other.to_str().unwrap(), &claude_seats("The other room.", 2)).unwrap();
    let b_id = b.state.id.to_string();
    // Every slot is taken, so the second room's turns wait
    assert_eq!(count(&b, TurnState::Queued), 2);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(runner.started(), 5);

    // The busy room has 4 turns queued before the other room's, yet each freed slot goes to the
    // room served longest ago: the other room, then the busy room, then the other room again
    let folders = |from: usize, to: usize| -> Vec<std::path::PathBuf> {
        runner.wait_started(to)[from..to].iter().map(|r| r.folder.clone()).collect()
    };
    runner.release(0);
    assert_eq!(folders(5, 6), [other.path().to_path_buf()]);
    runner.release(1);
    assert_eq!(folders(6, 7), [busy.path().to_path_buf()]);
    runner.release(2);
    assert_eq!(folders(7, 8), [other.path().to_path_buf()]);

    // 11 Proposals turns, and each room's Synthesizer once its Proposals are in, then each
    // Synthesizer's one re-prompt, since these replies are no draft. Which room's run starts first
    // is not fixed, so every run is let answer as it starts
    for n in 3..15 {
        runner.wait_started(n + 1);
        runner.release(n);
    }
    room_when(&rooms, &a, |v| proposals_answered(v) == 9);
    room_when(&rooms, &b_id, |v| proposals_answered(v) == 2);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(runner.started(), 15);
    assert_eq!(runner.most(), 5, "more than 5 runs were in progress at once");
}

#[test]
fn time_a_turn_spends_queued_for_a_slot_never_counts_as_its_time() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Arc::new(GatedRunner::default());
    let clock = Arc::new(AtomicI64::new(NOW));
    let rooms = manager(&storage, runner.clone(), clock.clone());

    let id = rooms.start(project.to_str().unwrap(), &claude_seats("Wait your turn.", 6)).unwrap().state.id.to_string();
    runner.wait_started(5);
    let view = rooms.room(&id).unwrap();
    let queued = view.state.turns.iter().find(|t| t.state == TurnState::Queued).expect("a queued turn").clone();
    assert_eq!(queued.started_at_ms, None, "a queued turn has not started");
    assert!(view.state.turns.iter().filter(|t| t.state == TurnState::Running).all(|t| t.started_at_ms == Some(NOW)));

    // Nine minutes later, inside the turn timeout, a slot frees; the queued turn's time starts only now
    let later = NOW + 9 * 60 * 1000;
    clock.store(later, Ordering::SeqCst);
    runner.release(0);
    runner.wait_started(6);
    let view = rooms.room(&id).unwrap();
    let turn = view.state.turns.iter().find(|t| t.seat_id == queued.seat_id).unwrap();
    assert_eq!((turn.state, turn.started_at_ms), (TurnState::Running, Some(later)));

    for n in 1..6 {
        runner.release(n);
    }
    room_when(&rooms, &id, |v| proposals_answered(v) == 6);
}
