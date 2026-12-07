//! A room that ends at its gate ends its work order drafting turn with it, through the room manager:
//! built over a scripted fake seat runner, a fake clock, a clean fake working tree and a temporary
//! folder, and driven with the commands the tab sends. No test starts a real CLI.
//!
//! A room ends at its gate by Discard, Save plan or a handoff. Submit as Machina work orders is
//! refused while the Synthesizer drafts, and Stop is refused at the gate, so neither ends a room
//! with a drafting turn under way.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::slices::group_chat::adapters::{ParsedReply, Usage};
use crate::slices::group_chat::room::{RoomStatus, RoomView};
use crate::slices::group_chat::run_tie::{RunProcess, RunTie};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::test_support::TempDir;

use super::handoff::TerminalChoice;
use super::test_fakes::NOW;
use super::test_support::{claude_seats, wait_for, watched_manager, Asked, Scripted};
use super::RoomManager;

const WAIT: Duration = Duration::from_secs(10);

const PLAN: &str = "## Problem\n\nx\n\n## Agreed approach\n\nCache.\n\n## Rationale\n\nr\n\n## Work breakdown\n\n\
                    1. Cache the dependencies.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
                    ## Open disagreements\n\nNone";

const DRAFTS: &str = r#"```json
[{"title":"Cache deps","objective":"Key the cache.","allowed_output_paths":["ci/cache.yml"],"depends_on":[]}]
```"#;

/// A fake run's process tree, alive until it is killed.
struct Tree {
    pid: u32,
    killed: AtomicBool,
}

impl RunProcess for Tree {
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

/// A seat runner for rooms of agreeing seats. The runs in the blocked folder, and every work order
/// drafting run, wait until the test releases them; a drafting run also ends when it is killed.
struct Held {
    room: Arc<Scripted>,
    blocked: Mutex<Option<PathBuf>>,
    blocked_started: AtomicU32,
    released: AtomicBool,
    /// The process tree of each drafting run, in the order they started.
    drafting: Mutex<Vec<Arc<Tree>>>,
}

impl Held {
    fn new() -> Arc<Self> {
        let room = Scripted::new(|what, n| match what {
            Asked::Proposal => format!("PROPOSAL-{n}"),
            Asked::Synthesis(_) => PLAN.to_string(),
            Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
            Asked::Deadlock => String::new(),
            Asked::Debate => unreachable!("this room runs no Debate"),
        });
        Arc::new(Held {
            room,
            blocked: Mutex::new(None),
            blocked_started: AtomicU32::new(0),
            released: AtomicBool::new(false),
            drafting: Mutex::new(Vec::new()),
        })
    }

    fn block(&self, folder: &Path) {
        *self.blocked.lock().unwrap() = Some(folder.to_path_buf());
    }

    fn release(&self) {
        self.released.store(true, Ordering::SeqCst);
    }

    fn drafting_runs(&self) -> Vec<Arc<Tree>> {
        self.drafting.lock().unwrap().clone()
    }

    /// Waits until `done` holds.
    fn wait(&self, what: &str, done: impl Fn(&Self) -> bool) {
        let start = std::time::Instant::now();
        while !done(self) {
            assert!(start.elapsed() < WAIT, "{what} never happened");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Waits until the test releases the run, or until `killed` says it was killed.
    fn hold(&self, killed: impl Fn() -> bool) {
        let start = std::time::Instant::now();
        while !self.released.load(Ordering::SeqCst) && !killed() && start.elapsed() < WAIT {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

impl SeatRunner for Held {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        self.run_tied(request, &RunTie::new())
    }

    fn run_tied(&self, request: SeatRunRequest, tie: &RunTie) -> Result<ParsedReply, String> {
        if request.prompt.contains("Machina work order") {
            let tree = {
                let mut drafting = self.drafting.lock().unwrap();
                let tree = Arc::new(Tree { pid: 5100 + drafting.len() as u32, killed: AtomicBool::new(false) });
                drafting.push(tree.clone());
                tree
            };
            if tie.hold(tree.clone()) {
                self.hold(|| tree.killed.load(Ordering::SeqCst));
            }
            let text = if tree.killed.load(Ordering::SeqCst) { "PARTIAL".to_string() } else { DRAFTS.to_string() };
            return Ok(ParsedReply {
                text,
                session_id: "22222222-2222-4222-8222-222222222222".to_string(),
                usage: Usage { input_tokens: 10, output_tokens: 2, cost_usd: Some(1.0) },
            });
        }
        if self.blocked.lock().unwrap().as_deref() == Some(request.folder.as_path()) {
            self.blocked_started.fetch_add(1, Ordering::SeqCst);
            self.hold(|| false);
        }
        self.room.run(request)
    }
}

/// A way a room ends at its gate, and the status it ends as.
type End = fn(&RoomManager, &str, &Path) -> RoomView;

fn discard(rooms: &RoomManager, id: &str, _: &Path) -> RoomView {
    rooms.discard(id).unwrap()
}

fn save_plan(rooms: &RoomManager, id: &str, elsewhere: &Path) -> RoomView {
    rooms.save_plan_to(id, &elsewhere.join("plan.md")).unwrap()
}

fn run_in_one_terminal(rooms: &RoomManager, id: &str, _: &Path) -> RoomView {
    rooms.hand_off_to_terminal(id, &TerminalChoice::default(), |_| Ok("terminal-1".to_string())).unwrap()
}

const ENDS: [(&str, End, RoomStatus); 3] = [
    ("Discard", discard, RoomStatus::Discarded),
    ("Save plan", save_plan, RoomStatus::PlanSaved),
    ("Run in one terminal", run_in_one_terminal, RoomStatus::HandedOff),
];

fn is(id: &str, status: RoomStatus) -> impl Fn(&RoomView) -> bool + '_ {
    move |v| v.state.id.to_string() == id && v.state.status == status
}

/// Whether `room`'s work order drafting turn is not working: its run is queued or has ended.
fn not_running(room: &RoomView) -> bool {
    room.state.work_orders.as_ref().is_some_and(|w| w.running_since_ms.is_none())
}

/// A room of two seats at its gate, and its id.
fn room_at_gate(rooms: &RoomManager, changes: &Receiver<RoomView>, project: &Path) -> String {
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(changes, is(&id, RoomStatus::AtTheGate));
    id
}

#[test]
fn a_room_that_ends_while_its_drafting_run_is_queued_never_starts_that_run() {
    for (name, end, status) in ENDS {
        let project = TempDir::new("gc-project");
        let busy = TempDir::new("gc-busy");
        let elsewhere = TempDir::new("gc-elsewhere");
        let storage = TempDir::new("gc-storage");
        let runner = Held::new();
        let (rooms, changes) = watched_manager(&storage, runner.clone(), Arc::new(|| NOW));
        let id = room_at_gate(&rooms, &changes, &project);
        // Another room's five turns take every slot of the pool
        runner.block(&busy);
        let other = rooms.start(busy.to_str().unwrap(), &claude_seats(5)).unwrap().state.id.to_string();
        runner.wait("the other room's five runs", |r| r.blocked_started.load(Ordering::SeqCst) == 5);

        let drafting = rooms.draft_work_orders(&id).unwrap();
        assert!(not_running(&drafting), "{name}: the run waits for a slot");
        assert_eq!(end(&rooms, &id, &elsewhere).state.status, status, "{name}");

        // The other room's runs end and free their slots, and its later turns take them
        runner.release();
        wait_for(&changes, is(&other, RoomStatus::AtTheGate));

        assert_eq!(runner.drafting_runs().len(), 0, "{name}: the queued drafting run started");
        let ended = rooms.room(&id).unwrap();
        assert_eq!(ended.state.status, status, "{name}");
        assert!(not_running(&ended), "{name}: the run never got a slot");
    }
}

#[test]
fn a_room_that_ends_while_its_drafting_run_is_in_progress_kills_that_run() {
    for (name, end, status) in ENDS {
        let project = TempDir::new("gc-project");
        let elsewhere = TempDir::new("gc-elsewhere");
        let storage = TempDir::new("gc-storage");
        let runner = Held::new();
        let (rooms, changes) = watched_manager(&storage, runner.clone(), Arc::new(|| NOW));
        let id = room_at_gate(&rooms, &changes, &project);
        rooms.draft_work_orders(&id).unwrap();
        runner.wait("the drafting run", |r| r.drafting_runs().len() == 1);

        let ended = end(&rooms, &id, &elsewhere);
        assert_eq!(ended.state.status, status, "{name}");
        assert!(not_running(&ended), "{name}: the turn is no longer working");

        runner.wait("the drafting run's kill", |r| r.drafting_runs()[0].killed.load(Ordering::SeqCst));
        runner.release();
        // A later room in the same storage gets a slot, so the killed run gave its own back
        let later = TempDir::new("gc-later");
        room_at_gate(&rooms, &changes, &later);
        assert_eq!(runner.drafting_runs().len(), 1, "{name}: no second drafting run started");
        assert_eq!(rooms.room(&id).unwrap().state.status, status, "{name}");
    }
}
