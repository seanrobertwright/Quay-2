//! Restart and crash, through the room manager: a manager rebuilt over the same storage folder
//! brings every room back, as the old one left it on disk. Built over a scripted fake seat runner, a
//! fake clock, a fake working-tree check and a temporary folder, and driven with the commands the
//! tab sends. No test starts a real CLI.
//!
//! Quay stopping is a manager whose runs never return: the test builds a second manager over the
//! same storage folder while the first one's runs still hang, as a crash or a close leaves them.
//! Seat runs start in parallel, so no test assumes which seat's run starts first.

use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::slices::group_chat::adapters::{ParsedReply, Usage};
use crate::slices::group_chat::room::{Entry, PauseReason, Phase, RoomStatus, RoomView, TurnState};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::slices::group_chat::store::STATE_FILE;
use crate::test_support::TempDir;

use super::test_fakes::{FakeTree, NOW};
use super::test_support::{claude_seats, wait_for, watched_manager_over};
use super::RoomManager;

const SECOND: i64 = 1_000;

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

/// One run as the script sees it.
#[derive(Clone, Debug)]
struct Call {
    asked: Asked,
    folder: std::path::PathBuf,
    /// The run's place among the runs of its folder asked the same, from 0.
    n: usize,
    /// The session the run resumed, when it resumed one.
    resume: Option<String>,
}

/// What a scripted run does.
enum Act {
    Answer(String),
    Fail(&'static str),
    /// Never returns, as a run cut off by Quay stopping never reports.
    Hang,
}

type Script = dyn Fn(&Call) -> Act + Send + Sync;

struct Fake {
    script: Box<Script>,
    calls: Mutex<Vec<Call>>,
}

impl Fake {
    fn new(script: impl Fn(&Call) -> Act + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Fake { script: Box::new(script), calls: Mutex::new(Vec::new()) })
    }

    fn calls(&self) -> Vec<Call> {
        self.calls.lock().unwrap().clone()
    }

    fn count(&self, folder: &Path, what: Asked) -> usize {
        self.calls().iter().filter(|c| c.folder == folder && c.asked == what).count()
    }

    fn wait_for_runs(&self, folder: &Path, what: Asked, count: usize) {
        for _ in 0..500 {
            if self.count(folder, what) >= count {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("only {} of {count} {what:?} runs started", self.count(folder, what));
    }
}

impl SeatRunner for Fake {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let what = asked(&request.prompt);
        let (call, session) = {
            let mut calls = self.calls.lock().unwrap();
            let n = calls.iter().filter(|c| c.asked == what && c.folder == request.folder).count();
            let session =
                request.resume.clone().unwrap_or_else(|| format!("{:08x}-0000-4000-8000-00000000abcd", calls.len() + 1));
            let call = Call { asked: what, folder: request.folder.clone(), n, resume: request.resume.clone() };
            calls.push(call.clone());
            (call, session)
        };
        match (self.script)(&call) {
            Act::Answer(text) => Ok(ParsedReply {
                text,
                session_id: session,
                usage: Usage { input_tokens: 10, output_tokens: 2, cost_usd: Some(0.01) },
            }),
            Act::Fail(reason) => Err(reason.to_string()),
            Act::Hang => loop {
                std::thread::park();
            },
        }
    }
}

const DRAFT: &str = "## Problem\n\np\n\n## Agreed approach\n\nDRAFT\n\n## Rationale\n\nr\n\n## Work breakdown\n\n\
                     1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
                     ## Open disagreements\n\n- none";

/// What a well-behaved seat answers.
fn good(call: &Call) -> Act {
    Act::Answer(match call.asked {
        Asked::Proposal => format!("PROPOSAL-{}", call.n),
        Asked::Synthesis => DRAFT.to_string(),
        Asked::Review | Asked::Reprompt => "Fine.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    })
}

/// A manager over `storage` on `clock`, whose working tree is `tree`.
fn manager(storage: &Path, runner: Arc<Fake>, clock: Arc<AtomicI64>, tree: Arc<FakeTree>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager_over(storage, runner, Arc::new(move || clock.load(Ordering::SeqCst)), tree)
}

fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

fn replies(view: &RoomView, phase: Phase) -> Vec<String> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Reply { phase: p, text, .. } if *p == phase => Some(text.clone()),
            _ => None,
        })
        .collect()
}

/// A room in `project` whose first proposal answers and whose second hangs, as Quay stopping
/// leaves it: one reply in, one turn cut off. Returns the room's id once it is so.
fn crash_mid_proposals(storage: &Path, project: &Path, clock: Arc<AtomicI64>) -> String {
    let runner = Fake::new(|call| match call.asked {
        Asked::Proposal if call.n > 0 => Act::Hang,
        _ => good(call),
    });
    let (rooms, changes) = manager(storage, runner, clock, Arc::new(FakeTree::default()));
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| {
        let states: Vec<TurnState> = v.state.turns.iter().map(|t| t.state).collect();
        states.contains(&TurnState::Answered) && states.contains(&TurnState::Running)
    });
    // The old manager and its hanging run are left as they are: Quay is gone
    std::mem::forget(rooms);
    id
}

/// Spec criterion 14, word for word: A manager rebuilt over the same folder brings a Running room
/// back Paused as Interrupted, and a room at the gate back at the gate. Re-running a cut-off turn
/// doesn't count against the 3-run limit.
#[test]
fn a_rebuilt_manager_brings_a_running_room_back_interrupted_and_a_gate_room_back_at_the_gate() {
    let storage = TempDir::new("gc-storage");
    let running = TempDir::new("gc-project");
    let gated = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));

    let (first, changes) = manager(&storage, Fake::new(good), clock.clone(), Arc::new(FakeTree::default()));
    let gate_id = first.start(gated.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    let running_id = crash_mid_proposals(&storage, &running, clock.clone());

    clock.store(NOW + 60 * SECOND, Ordering::SeqCst);
    let runner = Fake::new(good);
    let (rooms, _) = manager(&storage, runner.clone(), clock.clone(), Arc::new(FakeTree::default()));

    let back = rooms.room(&running_id).expect("the running room comes back");
    assert_eq!(back.state.status, RoomStatus::Paused);
    assert_eq!(back.state.pause_reason, Some(PauseReason::Interrupted));
    assert_eq!(back.state.status_since_ms, NOW + 60 * SECOND, "the room entered its status when it came back");
    assert_eq!(replies(&back, Phase::Proposals), ["PROPOSAL-0"], "the reply that had arrived is kept");
    let cut_off = &back.state.cut_off_seat_ids;
    assert_eq!(cut_off.len(), 1, "the room names the turn Quay stopping cut off");
    let answered: Vec<&str> = back.state.turns.iter().filter(|t| t.state == TurnState::Answered).map(|t| t.seat_id.as_str()).collect();
    assert!(!answered.contains(&cut_off[0].as_str()), "the answered turn wasn't cut off");
    let gate = rooms.room(&gate_id).expect("the gate room comes back");
    assert_eq!(gate.state.status, RoomStatus::AtTheGate);
    assert!(gate.state.gate.is_some());
    sleep(150);
    assert!(runner.calls().is_empty(), "nothing restarts by itself");
}

#[test]
fn resume_reruns_only_the_cut_off_turns_and_the_facts_count_them() {
    let storage = TempDir::new("gc-storage");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let id = crash_mid_proposals(&storage, &project, clock.clone());

    let runner = Fake::new(good);
    let (rooms, changes) = manager(&storage, runner.clone(), clock, Arc::new(FakeTree::default()));
    rooms.resume(&id).unwrap();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);

    assert_eq!(runner.count(&project, Asked::Proposal), 1, "only the cut-off proposal runs again");
    assert_eq!(replies(&view, Phase::Proposals).len(), 2);
    assert_eq!(view.state.gate.unwrap().facts.cut_off_turns, 1);
    assert!(view.state.cut_off_seat_ids.is_empty(), "a cut-off turn that ran again is no longer named");
}

/// A Review turn cut off on its first run, whose re-run is unreadable and whose re-prompt fails,
/// still gets its retry: the cut-off run doesn't count against the 3-run limit.
#[test]
fn rerunning_a_cut_off_turn_does_not_count_against_the_three_run_limit() {
    let storage = TempDir::new("gc-storage");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let crashing = Fake::new(|call| match call.asked {
        Asked::Review if call.n > 0 => Act::Hang,
        _ => good(call),
    });
    let (first, changes) = manager(&storage, crashing.clone(), clock.clone(), Arc::new(FakeTree::default()));
    let id = first.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| {
        v.state.phase == Phase::Review
            && v.state.turns.iter().any(|t| t.state == TurnState::Answered)
            && v.state.turns.iter().any(|t| t.state == TurnState::Running)
    });
    std::mem::forget(first);

    let runner = Fake::new(|call| match (call.asked, call.n) {
        (Asked::Review, 0) => Act::Answer("No verdict here.".to_string()),
        (Asked::Reprompt, _) => Act::Fail("The run failed."),
        _ => good(call),
    });
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone(), Arc::new(FakeTree::default()));
    rooms.resume(&id).unwrap();
    runner.wait_for_runs(&project, Asked::Reprompt, 1);
    wait_for(&changes, |v| v.state.turns.iter().any(|t| t.state == TurnState::Retrying));
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);

    assert!(!view.transcript.iter().any(|e| matches!(e, Entry::SatOut { .. })), "the seat got its retry and answered");
    assert_eq!(runner.count(&project, Asked::Review), 2, "the re-run and the retry");
}

#[test]
fn resume_after_a_restart_checks_the_tree_first_and_a_change_pauses_it_with_no_seats_named() {
    let storage = TempDir::new("gc-storage");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let id = crash_mid_proposals(&storage, &project, clock.clone());

    let tree = Arc::new(FakeTree::default());
    let runner = Fake::new(good);
    let (rooms, changes) = manager(&storage, runner.clone(), clock, tree.clone());
    tree.write("src/main.rs");
    let view = rooms.resume(&id).unwrap();

    assert_eq!(view.state.status, RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::TreeChange));
    let change = view.state.tree_change.clone().expect("the pause says what changed");
    assert!(change.seat_ids.is_empty(), "no seat is named: the change happened while Quay was stopped");
    assert_eq!(change.files, ["src/main.rs"]);
    assert!(view.transcript.iter().any(|e| matches!(e, Entry::TreeChange { .. })));
    sleep(150);
    assert!(runner.calls().is_empty(), "no turn runs while the room is paused for the change");

    rooms.resume(&id).unwrap();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(runner.count(&project, Asked::Proposal), 1, "the cut-off proposal runs once the operator accepts the tree");
}

#[test]
fn a_seat_whose_session_wont_resume_is_a_failed_turn_under_the_usual_rules() {
    let storage = TempDir::new("gc-storage");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let crashing = Fake::new(|call| match call.asked {
        Asked::Review if call.n > 0 => Act::Hang,
        _ => good(call),
    });
    let (first, changes) = manager(&storage, crashing, clock.clone(), Arc::new(FakeTree::default()));
    let id = first.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    let crashed = wait_for(&changes, |v| {
        v.state.phase == Phase::Review
            && v.state.turns.iter().any(|t| t.state == TurnState::Answered)
            && v.state.turns.iter().any(|t| t.state == TurnState::Running)
    });
    std::mem::forget(first);
    let cut = crashed.state.turns.iter().find(|t| t.state == TurnState::Running).unwrap().seat_id.clone();
    let session = crashed.state.seat(&cut).unwrap().session_id.clone().expect("the seat proposed in a session");

    let runner = Fake::new(|call| match call.asked {
        Asked::Review => Act::Fail("No conversation found with that session id."),
        _ => good(call),
    });
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone(), Arc::new(FakeTree::default()));
    rooms.resume(&id).unwrap();
    let view = wait_for(&changes, |v| v.state.turns.iter().any(|t| t.state == TurnState::Retrying));
    assert_eq!(runner.calls()[0].resume.as_deref(), Some(session.as_str()), "the re-run resumes the seat's saved session");
    assert!(view.transcript.iter().any(|e| matches!(e, Entry::Failed { seat_id, retry_at_ms: Some(_), .. } if *seat_id == cut)));

    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    let view = wait_for(&changes, |v| v.transcript.iter().any(|e| matches!(e, Entry::SatOut { .. })));
    assert!(view.transcript.iter().any(|e| matches!(e, Entry::SatOut { seat_id, .. } if *seat_id == cut)), "its retry failed, so it sits out");
}

/// A room folder with `state` as its state file, as a damaged or newer one would be.
fn plant_room(storage: &Path, state: &[u8]) -> String {
    let id = uuid::Uuid::new_v4().hyphenated().to_string();
    std::fs::create_dir_all(storage.join(&id)).unwrap();
    std::fs::write(storage.join(&id).join(STATE_FILE), state).unwrap();
    id
}

/// Spec criterion 15, word for word: A room whose state file is damaged is listed as Couldn't be
/// read, and the other rooms load.
#[test]
fn a_room_whose_state_file_is_damaged_is_listed_as_couldnt_be_read_and_the_other_rooms_load() {
    let storage = TempDir::new("gc-storage");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let (first, changes) = manager(&storage, Fake::new(good), clock.clone(), Arc::new(FakeTree::default()));
    let good_id = first.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    let damaged = plant_room(&storage, b"{\"id\": \"not finished");
    std::fs::create_dir_all(storage.join("not-a-room")).unwrap();

    let (rooms, _) = manager(&storage, Fake::new(good), clock, Arc::new(FakeTree::default()));

    assert_eq!(rooms.room(&good_id).unwrap().state.status, RoomStatus::AtTheGate, "the other room loads");
    assert!(rooms.room(&damaged).is_err(), "the damaged room is not live");
    let unreadable = rooms.unreadable_rooms();
    assert_eq!(unreadable.len(), 1, "a folder not named by a room id isn't a room");
    assert_eq!(unreadable[0].id.to_string(), damaged);
    assert_eq!(unreadable[0].folder, storage.join(&damaged));
    assert!(unreadable[0].reason.contains("damaged"), "{}", unreadable[0].reason);
    assert!(rooms.live_room_in(project.to_str().unwrap()).is_some());
}

#[test]
fn a_room_a_newer_quay_saved_is_listed_as_couldnt_be_read() {
    let storage = TempDir::new("gc-storage");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let (first, changes) = manager(&storage, Fake::new(good), clock.clone(), Arc::new(FakeTree::default()));
    let id = first.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    edit_saved(&storage, &id, |state| state["version"] = 99.into());

    let (rooms, _) = manager(&storage, Fake::new(good), clock, Arc::new(FakeTree::default()));

    assert!(rooms.room(&id).is_err());
    assert!(rooms.live_room_in(project.to_str().unwrap()).is_none(), "a room that can't be read isn't live");
    let unreadable = rooms.unreadable_rooms();
    assert_eq!(unreadable.len(), 1);
    assert!(unreadable[0].reason.contains("newer version of Quay"), "{}", unreadable[0].reason);
}

#[test]
fn a_transcript_cut_short_by_a_crash_loses_only_its_last_line_and_a_damaged_one_cant_be_read() {
    let storage = TempDir::new("gc-storage");
    let cut_short = TempDir::new("gc-project");
    let damaged = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let (first, changes) = manager(&storage, Fake::new(good), clock.clone(), Arc::new(FakeTree::default()));
    let mut ids = Vec::new();
    for project in [&cut_short, &damaged] {
        let id = first.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
        wait_for(&changes, |v| v.state.id.to_string() == id && v.state.status == RoomStatus::AtTheGate);
        ids.push(id);
    }
    let whole = first.room(&ids[0]).unwrap().transcript.len();
    let append = |id: &str, bytes: &[u8]| {
        use std::io::Write;
        let path = storage.join(id).join(crate::slices::group_chat::store::TRANSCRIPT_FILE);
        std::fs::OpenOptions::new().append(true).open(path).unwrap().write_all(bytes).unwrap();
    };
    append(&ids[0], b"{\"kind\":\"problem\",\"atMs\":1,\"te");
    append(&ids[1], b"garbage\n{\"kind\":\"problem\",\"atMs\":1,\"text\":\"x\"}\n");

    let (rooms, _) = manager(&storage, Fake::new(good), clock, Arc::new(FakeTree::default()));

    assert_eq!(rooms.room(&ids[0]).unwrap().transcript.len(), whole);
    assert!(rooms.room(&ids[1]).is_err());
    assert_eq!(rooms.unreadable_rooms().len(), 1);
}

/// Changes the saved state of room `id` with `edit`, as another Quay could have left it.
fn edit_saved(storage: &Path, id: &str, edit: impl FnOnce(&mut serde_json::Value)) {
    let path = storage.join(id).join(STATE_FILE);
    let mut state: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    edit(&mut state);
    std::fs::write(&path, serde_json::to_vec(&state).unwrap()).unwrap();
}

#[test]
fn a_room_saved_while_it_was_stopping_comes_back_stopped() {
    let storage = TempDir::new("gc-storage");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let id = crash_mid_proposals(&storage, &project, clock.clone());
    edit_saved(&storage, &id, |state| state["stopping"] = true.into());

    clock.store(NOW + 5 * SECOND, Ordering::SeqCst);
    let runner = Fake::new(good);
    let (rooms, _) = manager(&storage, runner.clone(), clock, Arc::new(FakeTree::default()));

    let view = rooms.room(&id).unwrap();
    assert_eq!(view.state.status, RoomStatus::Stopped);
    assert!(!view.state.stopping);
    assert_eq!(view.state.pause_reason, None);
    assert_eq!(view.state.status_since_ms, NOW + 5 * SECOND);
    assert!(rooms.live_room_in(project.to_str().unwrap()).is_none(), "a Stopped room isn't live");
    assert!(rooms.resume(&id).is_err());
    sleep(100);
    assert!(runner.calls().is_empty());
}

#[test]
fn a_live_room_whose_folder_is_missing_comes_back_as_folder_not_found_and_stop_works() {
    let storage = TempDir::new("gc-storage");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let id = crash_mid_proposals(&storage, &project, clock.clone());
    let folder = project.to_path_buf();
    std::fs::remove_dir_all(&folder).unwrap();

    let runner = Fake::new(good);
    let (rooms, changes) = manager(&storage, runner.clone(), clock, Arc::new(FakeTree::default()));

    let view = rooms.room(&id).unwrap();
    assert_eq!(view.state.status, RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::FolderNotFound));
    let refusal = rooms.resume(&id).unwrap_err();
    assert!(refusal.contains("folder"), "{refusal}");
    assert_eq!(rooms.room(&id).unwrap().state.pause_reason, Some(PauseReason::FolderNotFound), "Resume is off");
    rooms.stop(&id).unwrap();
    wait_for(&changes, |v| v.state.status == RoomStatus::Stopped);
    assert!(runner.calls().is_empty());
    std::fs::create_dir_all(&folder).unwrap();
}

#[test]
fn once_its_folder_is_back_resume_takes_the_room_on_from_where_quay_stopped() {
    let storage = TempDir::new("gc-storage");
    let running = TempDir::new("gc-project");
    let gated = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let (first, changes) = manager(&storage, Fake::new(good), clock.clone(), Arc::new(FakeTree::default()));
    let gate_id = first.start(gated.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    let running_id = crash_mid_proposals(&storage, &running, clock.clone());
    let hidden = |dir: &Path| dir.with_extension("away");
    for dir in [running.to_path_buf(), gated.to_path_buf()] {
        std::fs::rename(&dir, hidden(&dir)).unwrap();
    }

    let runner = Fake::new(good);
    let (rooms, changes) = manager(&storage, runner.clone(), clock, Arc::new(FakeTree::default()));
    assert_eq!(rooms.room(&gate_id).unwrap().state.pause_reason, Some(PauseReason::FolderNotFound));
    assert_eq!(rooms.folder_found(&gate_id), Ok(false), "the tab keeps Resume off while the folder is missing");
    for dir in [running.to_path_buf(), gated.to_path_buf()] {
        std::fs::rename(hidden(&dir), &dir).unwrap();
    }
    assert_eq!(rooms.folder_found(&gate_id), Ok(true), "and turns it on once the folder is back");
    assert!(rooms.folder_found("not-a-room-id").is_err(), "a bad room id is refused");

    let gate = rooms.resume(&gate_id).unwrap();
    assert_eq!(gate.state.status, RoomStatus::AtTheGate, "a room that was at the gate goes back to it");
    assert_eq!(gate.state.pause_reason, None);
    rooms.resume(&running_id).unwrap();
    wait_for(&changes, |v| v.state.id.to_string() == running_id && v.state.status == RoomStatus::AtTheGate);
    assert_eq!(runner.count(&running, Asked::Proposal), 1, "only the cut-off proposal runs again");
}

/// Makes every save of room `id`'s state fail, as a full or failing disk would: a folder stands
/// where its state file goes.
fn block_saves(storage: &Path, id: &str) {
    let path = storage.join(id).join(STATE_FILE);
    if path.is_file() {
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir_all(path.join("blocked")).unwrap();
    }
}

fn unblock_saves(storage: &Path, id: &str) {
    std::fs::remove_dir_all(storage.join(id).join(STATE_FILE)).unwrap();
}

/// How many proposals the transcript file of room `id` holds.
fn saved_replies(storage: &Path, id: &str) -> usize {
    let path = storage.join(id).join(crate::slices::group_chat::store::TRANSCRIPT_FILE);
    std::fs::read_to_string(path)
        .unwrap()
        .lines()
        .filter_map(|line| serde_json::from_str::<Entry>(line).ok())
        .filter(|entry| matches!(entry, Entry::Reply { phase: Phase::Proposals, .. }))
        .count()
}

/// Spec criterion 16, word for word: A failed save pauses the room and starts no new turn.
#[test]
fn a_failed_save_pauses_the_room_holds_the_replies_that_finish_and_starts_no_new_turn() {
    let storage = TempDir::new("gc-storage");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let id_cell: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let blocked = Arc::new(Mutex::new(false));
    let (cell, store_root, block) = (id_cell.clone(), storage.to_path_buf(), blocked.clone());
    let runner = Fake::new(move |call| {
        if call.asked == Asked::Proposal {
            // The first proposal to answer finds the disk failing
            let mut done = block.lock().unwrap();
            if !*done {
                while cell.lock().unwrap().is_none() {
                    sleep(5);
                }
                block_saves(&store_root, cell.lock().unwrap().as_deref().unwrap());
                *done = true;
            }
        }
        good(call)
    });
    let (rooms, changes) = manager(&storage, runner.clone(), clock, Arc::new(FakeTree::default()));
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    *id_cell.lock().unwrap() = Some(id.clone());

    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Paused && replies(v, Phase::Proposals).len() == 2);
    assert_eq!(view.state.pause_reason, Some(PauseReason::SaveFailed));
    sleep(150);
    assert_eq!(runner.count(&project, Asked::Synthesis), 0, "no new turn starts");
    // The reply whose save failed reached the transcript before the state file failed; the reply
    // that finished after it is held in memory
    assert_eq!(saved_replies(&storage, &id), 1);

    let refusal = rooms.resume(&id).unwrap_err();
    assert!(refusal.contains("saved"), "{refusal}");
    assert_eq!(rooms.room(&id).unwrap().state.pause_reason, Some(PauseReason::SaveFailed), "Try again failed, so it stays paused");

    unblock_saves(&storage, &id);
    rooms.resume(&id).unwrap();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert_eq!(saved_replies(&storage, &id), 2, "Try again writes the held reply");
    let (reloaded, _) = manager(&storage, Fake::new(good), Arc::new(AtomicI64::new(NOW)), Arc::new(FakeTree::default()));
    let back = reloaded.room(&id).unwrap();
    assert_eq!(back.state.status, RoomStatus::AtTheGate);
    assert_eq!(replies(&back, Phase::Proposals).len(), 2);
}

#[test]
fn a_save_that_fails_as_a_turn_gets_its_slot_holds_the_turn_back() {
    let storage = TempDir::new("gc-storage");
    let other = TempDir::new("gc-project");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let release = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (gate, other_folder) = (release.clone(), other.to_path_buf());
    let runner = Fake::new(move |call| {
        if call.asked == Asked::Proposal {
            // The other room's first proposal waits to be released; every other proposal hangs
            if call.folder == other_folder && call.n == 0 {
                while !gate.load(Ordering::SeqCst) {
                    sleep(5);
                }
                return good(call);
            }
            return Act::Hang;
        }
        good(call)
    });
    let (rooms, changes) = manager(&storage, runner.clone(), clock, Arc::new(FakeTree::default()));
    rooms.start(other.to_str().unwrap(), &claude_seats(2)).unwrap();
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(4)).unwrap().state.id.to_string();
    runner.wait_for_runs(&project, Asked::Proposal, 3);
    block_saves(&storage, &id);

    release.store(true, Ordering::SeqCst);
    let view = wait_for(&changes, |v| v.state.id.to_string() == id && v.state.status == RoomStatus::Paused);
    assert_eq!(view.state.pause_reason, Some(PauseReason::SaveFailed));
    sleep(150);
    assert_eq!(runner.count(&project, Asked::Proposal), 3, "the turn that got the free slot doesn't start");
    let turns = rooms.room(&id).unwrap().state.turns;
    assert_eq!(turns.iter().filter(|t| t.state == TurnState::Queued).count(), 1);
}

/// Stop on a room paused for a failed save tries the save once more, so the room comes back
/// Stopped after a restart instead of live. While it is paused, the room holds the save's error.
#[test]
fn stopping_a_room_whose_save_failed_saves_it_as_stopped() {
    let storage = TempDir::new("gc-storage");
    let project = TempDir::new("gc-project");
    let clock = Arc::new(AtomicI64::new(NOW));
    let runner = Fake::new(|call| if call.asked == Asked::Proposal { Act::Hang } else { good(call) });
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone(), Arc::new(FakeTree::default()));
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    runner.wait_for_runs(&project, Asked::Proposal, 2);
    block_saves(&storage, &id);

    let paused = rooms.pause(&id).unwrap();
    assert_eq!(paused.state.pause_reason, Some(PauseReason::SaveFailed));
    assert!(paused.state.save_error.as_deref().is_some_and(|e| !e.is_empty()), "the room holds why the save failed");

    unblock_saves(&storage, &id);
    rooms.stop(&id).unwrap();
    wait_for(&changes, |v| v.state.status == RoomStatus::Stopped);
    let (reloaded, _) = manager(&storage, Fake::new(good), clock, Arc::new(FakeTree::default()));
    let back = reloaded.room(&id).unwrap();
    assert_eq!(back.state.status, RoomStatus::Stopped);
    assert_eq!(back.state.save_error, None);
}
