//! The room manager: the deep module of Group chat and its one test seam. It owns every room and
//! runs each one's phase machine. Its interface is the room commands and a stream of room changes;
//! the seat runner, the clock, the working-tree check and the storage folder are its parameters.
//!
//! A room runs Opening, which posts the operator's problem, then Proposals, in which every
//! participant answers the same prompt in parallel and blind, each turn one seat run on a thread
//! of its own. Every run waits for a slot in the worker pool, which all rooms share; a turn with no
//! slot shows as queued. Once every Proposals turn is in, the room rests: no further phase is built
//! yet.
//! The room is saved after every change: its state file is replaced whole, and each transcript
//! entry is added to its transcript as it arrives.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use parking_lot::Mutex;

use super::adapters::ParsedReply;
use super::pool::WorkerPool;
use super::prompts::proposals_prompt;
use super::room::{
    parse_setup, seats_for, Entry, Phase, RoomId, RoomState, RoomStatus, RoomView, SetupInput, Turn, TurnState,
};
use super::seat_runner::{SeatRunRequest, SeatRunner};
use super::store::RoomStore;
use super::tree_check::WorkingTreeCheck;

/// Milliseconds since the Unix epoch, now. Quay passes `crate::dates::now_ms`.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

type Listener = Arc<dyn Fn(&RoomView) + Send + Sync>;

/// The most of one reply Quay keeps, in bytes. A longer reply is truncated and marked.
pub const MAX_REPLY_BYTES: usize = 1 << 20;

/// What ends a reply Quay truncated.
pub fn truncated_marker() -> String {
    format!("\n\n[Quay truncated this reply here: it kept the first {} MB.]", MAX_REPLY_BYTES >> 20)
}

#[derive(Clone)]
pub struct RoomManager {
    inner: Arc<Inner>,
}

/// One seat's run in a room's turn, as it waits in the worker pool.
struct SeatRun {
    seat_id: String,
    request: SeatRunRequest,
}

struct Inner {
    store: RoomStore,
    runner: Arc<dyn SeatRunner>,
    clock: Clock,
    tree_check: Arc<dyn WorkingTreeCheck>,
    rooms: Mutex<HashMap<RoomId, RoomView>>,
    /// The worker pool and the runs waiting in it. Locked only with `rooms` already held.
    pool: Mutex<WorkerPool<SeatRun>>,
    listener: Mutex<Option<Listener>>,
}

impl RoomManager {
    /// A manager whose rooms are saved in folders under `storage`.
    pub fn new(
        storage: PathBuf,
        runner: Arc<dyn SeatRunner>,
        clock: Clock,
        tree_check: Arc<dyn WorkingTreeCheck>,
    ) -> Self {
        RoomManager {
            inner: Arc::new(Inner {
                store: RoomStore::new(storage),
                runner,
                clock,
                tree_check,
                rooms: Mutex::new(HashMap::new()),
                pool: Mutex::new(WorkerPool::default()),
                listener: Mutex::new(None),
            }),
        }
    }

    /// Reports every change to a room, the room whole, in the order the changes happened.
    pub fn on_change(&self, listener: impl Fn(&RoomView) + Send + Sync + 'static) {
        *self.inner.listener.lock() = Some(Arc::new(listener));
    }

    /// Creates a room for `folder` from `setup` and starts it: Opening, then Proposals.
    pub fn start(&self, folder: &str, setup: &SetupInput) -> Result<RoomView, String> {
        let folder_path = Path::new(folder);
        if folder.trim().is_empty() || !folder_path.is_dir() {
            return Err(format!("The folder {folder} couldn't be found."));
        }
        let (setup, clis) = parse_setup(setup)?;
        let tree_snapshot = self.inner.tree_check.snapshot(folder_path)?;
        let now = (self.inner.clock)();
        let id = RoomId::new();
        let seats = seats_for(&clis);
        let prompt = proposals_prompt(&setup.problem);
        let state = RoomState {
            id,
            folder: folder.to_string(),
            created_at_ms: now,
            status: RoomStatus::Running,
            status_since_ms: now,
            phase: Phase::Proposals,
            turns: seats.iter().map(|s| Turn { seat_id: s.id.clone(), state: TurnState::Queued, started_at_ms: None }).collect(),
            seats,
            tree_snapshot,
            setup: setup.clone(),
        };
        let transcript = vec![
            Entry::Problem { at_ms: now, text: setup.problem.clone() },
            Entry::Prompt { at_ms: now, phase: Phase::Proposals, text: prompt.clone() },
        ];
        let store = &self.inner.store;
        store.create(&id)?;
        store.save_state(&state)?;
        for entry in &transcript {
            store.append(&id, entry)?;
        }
        let mut view = RoomView { state, transcript };
        let runs: Vec<SeatRun> = view
            .state
            .seats
            .iter()
            .map(|seat| {
                let request = SeatRunRequest {
                    cli: seat.cli,
                    folder: folder_path.to_path_buf(),
                    prompt: prompt.clone(),
                    resume: seat.session_id.clone(),
                };
                SeatRun { seat_id: seat.id.clone(), request }
            })
            .collect();
        {
            let mut rooms = self.inner.rooms.lock();
            rooms.insert(id, view.clone());
            {
                let mut pool = self.inner.pool.lock();
                for run in runs {
                    pool.queue(id, run);
                }
            }
            if !self.inner.dispatch(&mut rooms).contains(&id) {
                self.inner.report(&view);
            }
            view = rooms[&id].clone();
        }
        Ok(view)
    }

    /// The room `id` as it is now.
    pub fn room(&self, id: &str) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        self.inner.rooms.lock().get(&id).cloned().ok_or_else(|| "That Group chat room isn't open.".to_string())
    }

    /// Every open room, oldest first.
    pub fn rooms(&self) -> Vec<RoomView> {
        let mut rooms: Vec<RoomView> = self.inner.rooms.lock().values().cloned().collect();
        rooms.sort_by_key(|room| room.state.created_at_ms);
        rooms
    }
}

impl Inner {
    /// Tells the listener of `view`. Called with the rooms locked, so changes arrive in order.
    fn report(&self, view: &RoomView) {
        let listener = self.listener.lock().clone();
        if let Some(listener) = listener {
            listener(view);
        }
    }

    /// Gives each free pool slot to the next waiting run, marks its turn Running from now, saves
    /// and reports each room whose turns changed, and starts the runs. Returns the rooms that
    /// changed. Called with the rooms locked.
    fn dispatch(self: &Arc<Self>, rooms: &mut HashMap<RoomId, RoomView>) -> Vec<RoomId> {
        let granted: Vec<(RoomId, SeatRun)> = {
            let mut pool = self.pool.lock();
            std::iter::from_fn(|| pool.next()).collect()
        };
        let mut changed: Vec<RoomId> = Vec::new();
        if granted.is_empty() {
            return changed;
        }
        let now = (self.clock)();
        for (id, run) in &granted {
            let Some(room) = rooms.get_mut(id) else { continue };
            if let Some(turn) = room.state.turns.iter_mut().find(|t| t.seat_id == run.seat_id) {
                turn.state = TurnState::Running;
                // The turn's time starts here, never while it waited for its slot
                turn.started_at_ms = Some(now);
            }
            if !changed.contains(id) {
                changed.push(*id);
            }
        }
        for id in &changed {
            let room = &rooms[id];
            if let Err(e) = self.store.save_state(&room.state) {
                tracing::warn!("Group chat room {id}: {e}");
            }
            self.report(room);
        }
        for (id, SeatRun { seat_id, request }) in granted {
            let inner = self.clone();
            std::thread::spawn(move || {
                let result = inner.runner.run(request);
                inner.end_turn(id, &seat_id, result);
                inner.free_slot(id);
            });
        }
        changed
    }

    /// Frees the pool slot of a run of room `id` that is over, and hands it on.
    fn free_slot(self: &Arc<Self>, id: RoomId) {
        let mut rooms = self.rooms.lock();
        self.pool.lock().finish(id);
        self.dispatch(&mut rooms);
    }

    /// Ends a seat's turn with its reply, or with why it failed, and saves and reports the room.
    fn end_turn(&self, id: RoomId, seat_id: &str, result: Result<ParsedReply, String>) {
        let mut rooms = self.rooms.lock();
        let Some(room) = rooms.get_mut(&id) else { return };
        let at_ms = (self.clock)();
        let phase = room.state.phase;
        let (entry, turn_state) = match result {
            Ok(reply) => {
                if let Some(seat) = room.state.seats.iter_mut().find(|s| s.id == seat_id) {
                    seat.session_id = Some(reply.session_id.clone());
                }
                let (text, truncated) = kept_reply(reply.text);
                let entry = Entry::Reply { at_ms, phase, seat_id: seat_id.to_string(), text, truncated, usage: reply.usage };
                (entry, TurnState::Answered)
            }
            Err(reason) => (Entry::Failed { at_ms, phase, seat_id: seat_id.to_string(), reason }, TurnState::Failed),
        };
        if let Some(turn) = room.state.turns.iter_mut().find(|t| t.seat_id == seat_id) {
            turn.state = turn_state;
        }
        room.transcript.push(entry.clone());
        if let Err(e) = self.store.append(&id, &entry).and_then(|_| self.store.save_state(&room.state)) {
            tracing::warn!("Group chat room {id}: {e}");
        }
        let view = room.clone();
        self.report(&view);
    }
}

/// The part of `text` Quay keeps: all of it, or its first `MAX_REPLY_BYTES` and the truncated marker.
fn kept_reply(mut text: String) -> (String, bool) {
    if text.len() <= MAX_REPLY_BYTES {
        return (text, false);
    }
    let mut end = MAX_REPLY_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    text.push_str(&truncated_marker());
    (text, true)
}

#[cfg(test)]
#[path = "test_fakes.rs"]
mod test_fakes;

#[cfg(test)]
#[path = "manager_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "pool_tests.rs"]
mod pool_tests;
