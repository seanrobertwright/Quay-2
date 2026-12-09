//! The room manager: the deep module of Group chat and its one test seam. It owns every room and
//! runs each one's phase machine. Its interface is the room commands and a stream of room changes;
//! the seat runner, the clock, the working-tree check, the storage folder and the Codex
//! configuration file a room with a Codex seat reads its Windows sandbox mode from are its
//! parameters.
//!
//! A room runs Opening, which posts the operator's problem, then Proposals, in which every
//! participant answers the same problem in parallel and blind, each turn one seat run on a thread
//! of its own. Every run waits for a slot in the worker pool, which all rooms share; a turn with no
//! slot shows as queued. Once every turn of a phase is in, the room moves on by itself: to the
//! Debate in a room that runs one, then to rounds of Synthesis and Review, then to its gate, where
//! it waits for the operator. The operator can pause,
//! resume and stop a room and send it interjections; those commands are in `controls.rs`. The
//! room budget is checked each time a turn's spend arrives; the budget commands are in
//! `budget_controls.rs`.
//! After every phase the room's working tree is checked against its snapshot, and a change pauses
//! the room; that check is in `tree_watch.rs`.
//! A room's plan or transcript is exported as Markdown, to a file the operator confirmed in a save
//! dialog or into the room's own storage folder; that is in `export_room.rs`. At the gate the
//! operator edits the plan, grants extra rounds or saves the plan; those actions are in
//! `gate_actions.rs`. Approve and start work hands the plan to one terminal; that is in
//! `handoff.rs`.
//! The room is saved after every change: its state file is replaced whole, and each transcript
//! entry is added to its transcript as it arrives. A save that fails pauses the room; that is in
//! `saving.rs`. A manager loads the rooms already in its storage folder when it is made and brings
//! each back as Quay stopping left it; that is in `restart.rs`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;

use super::adapters::{antigravity, Cli, ParsedReply, Usage};
use super::budget::setup_budget;
use super::codex_sandbox::{self, WindowsSandbox};
use super::factory_check::FactoryCheck;
use super::failed_turns;
use super::pool::WorkerPool;
use super::prompts::proposals_prompt;
use super::room::{
    parse_setup, Entry, Phase, RoomId, RoomState, RoomStatus, RoomView,
    SetupInput, Turn, TurnState,
};
use super::rounds;
use super::run_tie::RunTie;
use super::seat_runner::{SeatRunRequest, SeatRunner};
use super::seat_setup::seats_from_setup;
use super::store::{RoomStore, UnreadableRoom};
use super::tree_check::WorkingTreeCheck;
use turn_watch::TurnOf;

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

/// One seat's run in a room's turn, as it waits in the worker pool: the turn it ends is the
/// seat's turn in `phase` and `round`.
struct SeatRun {
    seat_id: String,
    phase: Phase,
    round: u32,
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
    /// For each room, the tie of each run it started whose process tree may still be alive, by
    /// seat. Stop kills through them. Locked only with `rooms` already held.
    ties: Mutex<HashMap<RoomId, Vec<(String, Arc<RunTie>)>>>,
    /// For each paused room, the runs it took out of the pool's queue, and a re-prompt that came due
    /// while its budget held it, to queue again once the room runs again. Locked only with `rooms`
    /// already held.
    held: Mutex<HashMap<RoomId, Vec<SeatRun>>>,
    /// The folders a room is being started in, by folder key. Locked only with `rooms` already
    /// held, or alone.
    starting: Mutex<Vec<String>>,
    /// For each room, the folder its last export went to, where the next save dialog opens. Kept
    /// for this run of Quay only, and never part of the room's state. Locked alone.
    export_dirs: Mutex<HashMap<RoomId, PathBuf>>,
    /// The operator's Codex configuration, which a room with a Codex seat reads its Windows sandbox
    /// mode from when it starts. Without one, no room has a mode.
    codex_config: Option<PathBuf>,
    /// The check that the repository of a room's folder has an approved Machina factory config,
    /// which Submit as Machina work orders needs. Without one, work orders are refused.
    factory_check: Option<Arc<dyn FactoryCheck>>,
    /// The rooms in the storage folder that couldn't be read when the manager was made.
    unreadable: Mutex<Vec<UnreadableRoom>>,
    /// For each room whose save failed, the first transcript entry not yet written. Nothing more
    /// of the room is written until Resume. Locked only with `rooms` already held.
    unsaved: Mutex<HashMap<RoomId, usize>>,
    /// The rooms whose handoff is launching its terminal, so a second handoff of one is refused.
    /// Locked only with `rooms` already held.
    handing_off: Mutex<Vec<RoomId>>,
    /// Told of each room removed, by Delete record or a prune; `room_records.rs` reports to it.
    removed_listener: Mutex<Option<room_records::RemovedListener>>,
}

impl RoomManager {
    /// A manager whose rooms are saved in folders under `storage`. It loads the rooms already
    /// there and brings each back as Quay stopping left it; `restart.rs` says how. Then it prunes
    /// the records older than 90 days; `room_records.rs` says how.
    pub fn new(
        storage: PathBuf,
        runner: Arc<dyn SeatRunner>,
        clock: Clock,
        tree_check: Arc<dyn WorkingTreeCheck>,
    ) -> Self {
        let manager = RoomManager {
            inner: Arc::new(Inner {
                store: RoomStore::new(storage),
                runner,
                clock,
                tree_check,
                rooms: Mutex::new(HashMap::new()),
                pool: Mutex::new(WorkerPool::default()),
                listener: Mutex::new(None),
                ties: Mutex::new(HashMap::new()),
                held: Mutex::new(HashMap::new()),
                starting: Mutex::new(Vec::new()),
                export_dirs: Mutex::new(HashMap::new()),
                codex_config: None,
                factory_check: None,
                unreadable: Mutex::new(Vec::new()),
                unsaved: Mutex::new(HashMap::new()),
                handing_off: Mutex::new(Vec::new()),
                removed_listener: Mutex::new(None),
            }),
        };
        manager.inner.restore();
        manager.prune_room_records();
        manager
    }

    /// This manager, with its rooms reading their Codex seats' Windows sandbox mode from the Codex
    /// configuration at `path`. Called on a manager just made, before it is shared.
    pub fn with_codex_config(mut self, path: PathBuf) -> Self {
        Arc::get_mut(&mut self.inner).expect("a manager just made is not yet shared").codex_config = Some(path);
        self
    }

    /// This manager, with Submit as Machina work orders checking the factory config through `check`.
    /// Called on a manager just made, before it is shared.
    pub fn with_factory_check(mut self, check: Arc<dyn FactoryCheck>) -> Self {
        Arc::get_mut(&mut self.inner).expect("a manager just made is not yet shared").factory_check = Some(check);
        self
    }

    /// The Windows sandbox mode a room started now would run its Codex seats under, read from the
    /// operator's Codex configuration each time it is asked. None without a configuration.
    pub fn codex_windows_sandbox(&self) -> Option<WindowsSandbox> {
        codex_sandbox::read_config(self.inner.codex_config.as_deref()?)
    }

    /// Reports every change to a room, the room whole, in the order the changes happened.
    pub fn on_change(&self, listener: impl Fn(&RoomView) + Send + Sync + 'static) {
        *self.inner.listener.lock() = Some(Arc::new(listener));
    }

    /// Creates a room for `folder` from `setup` and starts it: Opening, then Proposals. The folder
    /// is the room's for its life and its seats run in it. Refused while the folder has a live
    /// room; `folders.rs` keys live rooms on their folder. Refused too when a seat or the
    /// Synthesizer is on Antigravity and the folder has workspace hooks or custom agents. The room
    /// records no project; `start_in_project` records one.
    pub fn start(&self, folder: &str, setup: &SetupInput) -> Result<RoomView, String> {
        self.start_in_project(folder, None, setup)
    }

    /// `start`, and the room records `project_folder`, the project `folder` is part of, so its
    /// record can be listed under the project once `folder`, a worktree, is removed. The project
    /// folder is kept without surrounding spaces; one that is empty or only spaces is refused.
    pub fn start_in_project(&self, folder: &str, project_folder: Option<&str>, setup: &SetupInput) -> Result<RoomView, String> {
        let project_folder = project_folder.map(str::trim);
        if project_folder.is_some_and(str::is_empty) {
            return Err("The room's project folder is empty.".to_string());
        }
        let folder_path = Path::new(folder);
        if folder.trim().is_empty() || !folder_path.is_dir() {
            return Err(format!("The folder {folder} couldn't be found."));
        }
        // Held until the room is live in the manager, so a second start in the folder is refused
        let _claim = self.inner.claim_folder(folder)?;
        let (parsed, clis) = parse_setup(setup)?;
        let (seats, synthesizer) = seats_from_setup(setup, &clis)?;
        let budget_usd = setup_budget(setup.budget.as_ref())?;
        // An Antigravity seat would load the project's workspace hooks and custom agents
        if seats.iter().chain([&synthesizer]).any(|seat| seat.cli == Cli::Antigravity) {
            if let Some(refusal) = antigravity::project_refusal(folder_path) {
                return Err(refusal);
            }
        }
        let setup = parsed;
        let tree_snapshot = self.inner.tree_check.snapshot(folder_path)?;
        // Only a room with a Codex seat reads the operator's Codex configuration
        let has_codex = seats.iter().chain([&synthesizer]).any(|seat| seat.cli == Cli::Codex);
        let codex_windows_sandbox = if has_codex { self.codex_windows_sandbox() } else { None };
        let now = (self.inner.clock)();
        let id = RoomId::new();
        // Each seat's prompt names it, so each is its own
        let prompts: Vec<String> = seats.iter().map(|s| proposals_prompt(&setup.problem, s)).collect();
        let state = RoomState {
            id,
            folder: folder.to_string(),
            project_folder: project_folder.map(str::to_string),
            created_at_ms: now,
            status: RoomStatus::Running,
            status_since_ms: now,
            phase: Phase::Proposals,
            round: 0,
            turns: seats
                .iter()
                .map(|s| Turn::queued(&s.id))
                .collect(),
            seats,
            synthesizer,
            draft: None,
            gate: None,
            tree_snapshot,
            setup: setup.clone(),
            pause_reason: None,
            stopping: false,
            strays: Vec::new(),
            pending_interjections: Vec::new(),
            cut_off_turns: 0,
            cut_off_seat_ids: Vec::new(),
            save_error: None,
            resume_to: None,
            budget_usd,
            budget_notice: false,
            going_to_gate: None,
            plan_edit: None,
            extra_rounds: 0,
            round_limit: None,
            handoff: None,
            work_orders: None,
            exported_paths: Vec::new(),
            tree_change: None,
            codex_windows_sandbox,
        };
        let mut transcript = vec![Entry::Problem { at_ms: now, text: setup.problem.clone() }];
        for (seat, text) in state.seats.iter().zip(&prompts) {
            let seat_id = Some(seat.id.clone());
            transcript.push(Entry::Prompt { at_ms: now, phase: Phase::Proposals, round: 0, seat_id, text: text.clone() });
        }
        let store = &self.inner.store;
        store.create(&id)?;
        store.save_state(&state)?;
        for entry in &transcript {
            store.append(&id, entry)?;
        }
        let mut view = RoomView { state, transcript };
        let runs: Vec<rounds::Run> = view
            .state
            .seats
            .iter()
            .zip(&prompts)
            .map(|(seat, text)| (seat.id.clone(), rounds::request(&view.state, seat, text)))
            .collect();
        {
            let mut rooms = self.inner.rooms.lock();
            rooms.insert(id, view.clone());
            if !self.inner.queue_runs(&mut rooms, id, Phase::Proposals, 0, runs).contains(&id) {
                self.inner.report(&view);
            }
            view = rooms[&id].clone();
        }
        Ok(view)
    }

    /// Discards the room `id` at its gate: it ends as Discarded, and its record keeps the
    /// transcript and the plan. Refused for a room that isn't at the gate, so a room ends once. At a
    /// No-consensus gate it needs no pick, unlike the other gate actions, which are in
    /// `gate_actions.rs`. A work order drafting turn under way ends with the room: its run never
    /// starts, or is killed.
    pub fn discard(&self, id: &str) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        let mut rooms = self.inner.rooms.lock();
        let room = rooms.get_mut(&id).ok_or_else(controls::not_open)?;
        if room.state.status != RoomStatus::AtTheGate {
            return Err("A room can be discarded only at the gate.".to_string());
        }
        let now = (self.inner.clock)();
        // The ended record is saved first, so a room whose record can't be written stays at its gate
        let mut ended = room.state.clone();
        ended.status = RoomStatus::Discarded;
        ended.status_since_ms = now;
        self.inner.store.save_state(&ended)?;
        self.inner.end_at_gate(room, RoomStatus::Discarded, now);
        let view = room.clone();
        self.inner.report(&view);
        Ok(view)
    }

    /// The room `id` as it is now.
    pub fn room(&self, id: &str) -> Result<RoomView, String> {
        let id = RoomId::parse(id)?;
        self.inner.rooms.lock().get(&id).cloned().ok_or_else(controls::not_open)
    }

    /// The rooms in the storage folder that couldn't be read when the manager was made: damaged,
    /// or saved by a newer Quay. None of them is live.
    pub fn unreadable_rooms(&self) -> Vec<UnreadableRoom> {
        self.inner.unreadable.lock().clone()
    }

    /// The folder of each live room: Running, Paused or At the gate.
    pub fn live_room_folders(&self) -> Vec<String> {
        self.inner
            .rooms
            .lock()
            .values()
            .filter(|room| !room.state.status.is_final())
            .map(|room| room.state.folder.clone())
            .collect()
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

    /// Puts each of `runs` of room `id` in the worker pool's queue, each to end its turn in `phase`
    /// and `round`, and hands out the free slots. Returns the rooms whose turns changed. Called with
    /// the rooms locked.
    fn queue_runs(
        self: &Arc<Self>,
        rooms: &mut HashMap<RoomId, RoomView>,
        id: RoomId,
        phase: Phase,
        round: u32,
        runs: Vec<rounds::Run>,
    ) -> Vec<RoomId> {
        {
            let mut pool = self.pool.lock();
            for (seat_id, request) in runs {
                pool.queue(id, SeatRun { seat_id, phase, round, request });
            }
        }
        self.dispatch(rooms)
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
            // A run at the gate, the work order drafting turn, belongs to no turn of the phase, even
            // once the room has left the gate for another round
            let in_phase = matches!(room.state.status, RoomStatus::Running | RoomStatus::Paused)
                && (run.phase, run.round) == (room.state.phase, room.state.round);
            if let Some(turn) = room.state.turns.iter_mut().find(|t| in_phase && t.seat_id == run.seat_id) {
                turn.state = TurnState::Running;
                // The turn's time starts here, never while it waited for its slot
                turn.started_at_ms = Some(now);
                turn.runs += 1;
            }
            // The work order drafting turn is working from here, at the gate
            if !in_phase && run.seat_id == super::room::SYNTHESIZER_ID {
                if let Some(orders) = room.state.work_orders.as_mut() {
                    orders.slot_granted(now);
                }
            }
            room.state.cut_off_seat_ids.retain(|s| *s != run.seat_id);
            if !changed.contains(id) {
                changed.push(*id);
            }
        }
        // A room that can't be saved pauses, and the runs it was just given don't start
        let mut unsaved: Vec<RoomId> = Vec::new();
        for id in &changed {
            let Some(room) = rooms.get_mut(id) else { continue };
            let saved_to = room.transcript.len();
            if !self.save(room, saved_to) {
                unsaved.push(*id);
            }
        }
        let granted = self.hold_back(rooms, granted, &unsaved);
        for id in &changed {
            self.report(&rooms[id]);
        }
        if !unsaved.is_empty() {
            // Hand on the slots the held runs gave back
            for id in self.dispatch(rooms) {
                if !changed.contains(&id) {
                    changed.push(id);
                }
            }
        }
        for (id, SeatRun { seat_id, phase, round, request }) in granted {
            // The tie names the room's own folder, where the run's launch files go
            let tie = Arc::new(RunTie::in_room(self.store.room_dir(&id)));
            self.ties.lock().entry(id).or_default().push((seat_id.clone(), tie.clone()));
            // The run ends once: by itself, or at its turn timeout, whichever comes first
            let over = Arc::new(AtomicBool::new(false));
            if let Some(room) = rooms.get(&id) {
                let minutes = room.state.setup.turn_timeout_minutes;
                let turn = TurnOf { id, seat_id: seat_id.clone(), phase, round };
                self.watch_timeout(turn, now, minutes, tie.clone(), over.clone());
            }
            let inner = self.clone();
            std::thread::spawn(move || {
                let (result, spent) = inner.runner.run_tied_with_spend(request, &tie);
                if over.swap(true, Ordering::SeqCst) {
                    // The turn timeout ended the turn and freed the slot already
                    return;
                }
                let failed = result.is_err();
                // A killed run's reply, whole or partial, is thrown away
                if !tie.is_killed() {
                    inner.end_turn(id, &seat_id, phase, round, result, spent);
                }
                // A run that failed, such as one Quay couldn't tie to itself, is never left running
                if failed && tie.alive_pid().is_some() {
                    tie.kill();
                }
                drop(tie);
                inner.free_slot(id);
            });
        }
        changed
    }

    /// Takes out of `granted` the runs of the rooms in `unsaved`, which paused because they couldn't
    /// be saved: each run's turn goes back to Queued, its slot is freed and the run is held for the
    /// room's Resume after a failed save. Returns the runs left to start. Called with the rooms
    /// locked.
    fn hold_back(
        &self,
        rooms: &mut HashMap<RoomId, RoomView>,
        granted: Vec<(RoomId, SeatRun)>,
        unsaved: &[RoomId],
    ) -> Vec<(RoomId, SeatRun)> {
        if unsaved.is_empty() {
            return granted;
        }
        let (held, start): (Vec<_>, Vec<_>) = granted.into_iter().partition(|(id, _)| unsaved.contains(id));
        for (id, run) in held {
            if let Some(turn) = rooms.get_mut(&id).and_then(|r| r.state.turns.iter_mut().find(|t| t.seat_id == run.seat_id)) {
                turn.un_start();
            }
            self.pool.lock().finish(id);
            self.held.lock().entry(id).or_default().push(run);
        }
        start
    }

    /// Frees the pool slot of a run of room `id` that is over, and hands it on.
    fn free_slot(self: &Arc<Self>, id: RoomId) {
        let mut rooms = self.rooms.lock();
        self.pool.lock().finish(id);
        // Forget the ties of runs that are over and whose trees have gone
        if let Some(ties) = self.ties.lock().get_mut(&id) {
            ties.retain(|(_, tie)| Arc::strong_count(tie) > 1 || tie.alive_pid().is_some());
        }
        self.dispatch(&mut rooms);
    }

    /// Ends a seat's turn in `phase` and `round` with its reply, or with why it failed and, when its
    /// CLI still reported it, what the failed run spent, and saves and reports the room. Once the
    /// phase's last turn is in, the room moves on, and is saved and reported again. A result for a turn the room is no longer waiting on is dropped.
    fn end_turn(
        self: &Arc<Self>,
        id: RoomId,
        seat_id: &str,
        phase: Phase,
        round: u32,
        result: Result<ParsedReply, String>,
        spent: Option<Usage>,
    ) {
        let mut rooms = self.rooms.lock();
        // A room at its gate runs only the work order drafting turn
        if rooms.get(&id).is_some_and(|room| room.state.status == RoomStatus::AtTheGate) {
            self.end_drafting_turn(&mut rooms, id, seat_id, result, spent);
            return;
        }
        let Some(room) = rooms.get_mut(&id) else { return };
        // A paused room keeps the replies of the turns that were running; a stopping one keeps none
        let waiting = room.state.takes_controls()
            && room.state.phase == phase
            && room.state.round == round
            && room.state.turns.iter().any(|t| t.seat_id == seat_id && t.state == TurnState::Running);
        if !waiting {
            return;
        }
        let at_ms = (self.clock)();
        if let (Err(_), Some(usage)) = (&result, &spent) {
            rounds::count_failed_run(&mut room.state, seat_id, usage);
        }
        let (entry, turn_state, verdict) = rounds::record_turn(&mut room.state, &room.transcript, at_ms, seat_id, result);
        let (mut entries, next) =
            failed_turns::settle(&mut room.state, &room.transcript, at_ms, seat_id, entry, turn_state, verdict);
        // Once the phase is over, a change to the working tree pauses the room, before its budget can
        let phase_over = room.state.phase_over();
        if phase_over {
            entries.extend(self.tree_changed(room, at_ms));
        }
        // The budget is checked each time a turn's spend arrives
        entries.extend(self.spend_arrived(room, at_ms));
        self.keep(room, entries);
        match next {
            failed_turns::Next::Done => {}
            failed_turns::Next::Retry => self.wait_to_retry(TurnOf { id, seat_id: seat_id.to_string(), phase, round }),
            failed_turns::Next::Reprompt((seat_id, request)) => {
                let run = SeatRun { seat_id, phase, round, request };
                // A paused room starts no run, whatever paused it: the re-prompt waits with its held
                // turns for the room to run again
                if room.state.status == RoomStatus::Paused {
                    self.held.lock().entry(id).or_default().push(run);
                } else {
                    self.pool.lock().queue(id, run);
                    self.dispatch(&mut rooms);
                }
                return;
            }
        }
        // A paused room starts no new phase until Resume
        if !phase_over || room.state.status == RoomStatus::Paused {
            return;
        }
        self.go_on(&mut rooms, id, at_ms);
    }

    /// Moves room `id`, whose phase has ended, on to what follows, gives every prompt of the new
    /// phase the interjections waiting for it, and queues its runs. Called with the rooms locked.
    fn go_on(self: &Arc<Self>, rooms: &mut HashMap<RoomId, RoomView>, id: RoomId, at_ms: i64) {
        let Some(room) = rooms.get_mut(&id) else { return };
        let status = room.state.status;
        let (mut entries, mut runs) = rounds::advance(room, at_ms);
        failed_turns::bench_turns(&mut room.state, &mut runs);
        controls::join_interjections(&mut room.state, &mut entries, &mut runs);
        if !entries.is_empty() || room.state.status != status {
            self.keep(room, entries);
        }
        let (phase, round) = (room.state.phase, room.state.round);
        self.queue_runs(rooms, id, phase, round, runs);
    }

    /// Adds `entries` to the room's transcript, saves the room and reports it. A room that can't be
    /// saved pauses; `saving.rs` says how.
    fn keep(&self, room: &mut RoomView, entries: Vec<Entry>) {
        let first_new = room.transcript.len();
        room.transcript.extend(entries);
        self.save(room, first_new);
        let view = room.clone();
        self.report(&view);
    }
}

/// The part of `text` Quay keeps: all of it, or its first `MAX_REPLY_BYTES` and the truncated marker.
pub(super) fn kept_reply(mut text: String) -> (String, bool) {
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

#[path = "controls.rs"]
mod controls;

#[path = "budget_controls.rs"]
mod budget_controls;

#[path = "tree_watch.rs"]
mod tree_watch;

#[path = "turn_watch.rs"]
mod turn_watch;

#[path = "restart.rs"]
mod restart;

#[path = "saving.rs"]
mod saving;

#[cfg(test)]
#[path = "manager_test_support.rs"]
mod test_support;

#[cfg(test)]
#[path = "test_fakes.rs"]
mod test_fakes;

#[cfg(test)]
#[path = "manager_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "rounds_tests.rs"]
mod rounds_tests;

#[cfg(test)]
#[path = "debate_room_tests.rs"]
mod debate_room_tests;

#[cfg(test)]
#[path = "debate_edges_tests.rs"]
mod debate_edges_tests;

#[cfg(test)]
#[path = "pool_tests.rs"]
mod pool_tests;

#[cfg(test)]
#[path = "controls_tests.rs"]
mod controls_tests;

#[cfg(test)]
#[path = "round_cap_tests.rs"]
mod round_cap_tests;

#[cfg(test)]
#[path = "budget_tests.rs"]
mod budget_tests;

#[cfg(test)]
#[path = "budget_failed_turns_tests.rs"]
mod budget_failed_turns_tests;

#[cfg(test)]
#[path = "tree_change_tests.rs"]
mod tree_change_tests;

#[cfg(test)]
#[path = "failed_turns_tests.rs"]
mod failed_turns_tests;

#[path = "folders.rs"]
mod folders;

#[cfg(test)]
#[path = "folders_tests.rs"]
mod folders_tests;

#[cfg(test)]
#[path = "restart_tests.rs"]
mod restart_tests;

#[cfg(test)]
#[path = "antigravity_seat_tests.rs"]
mod antigravity_seat_tests;

#[cfg(test)]
#[path = "attention_tests.rs"]
mod attention_tests;

#[path = "export_room.rs"]
mod export_room;

#[path = "gate_actions.rs"]
pub mod gate_actions;

#[cfg(test)]
#[path = "gate_actions_tests.rs"]
mod gate_actions_tests;

#[cfg(test)]
#[path = "export_room_tests.rs"]
mod export_room_tests;
#[cfg(test)]
#[path = "setup_tests.rs"]
mod setup_tests;

#[cfg(test)]
#[path = "codex_sandbox_room_tests.rs"]
mod codex_sandbox_room_tests;

#[path = "room_records.rs"]
mod room_records;
#[path = "conversation_history.rs"]
mod conversation_history;

#[cfg(test)]
#[path = "room_records_tests.rs"]
mod room_records_tests;

#[cfg(test)]
#[path = "live_check_tests.rs"]
mod live_check_tests;

#[cfg(test)]
#[path = "gate_facts_room_tests.rs"]
mod gate_facts_room_tests;

#[cfg(test)]
#[path = "failure_notice_tests.rs"]
mod failure_notice_tests;

#[path = "handoff.rs"]
pub mod handoff;

#[cfg(test)]
#[path = "handoff_tests.rs"]
mod handoff_tests;

#[cfg(test)]
#[path = "codex_stall_tests.rs"]
mod codex_stall_tests;

#[path = "work_order_handoff.rs"]
pub mod work_order_handoff;

#[cfg(test)]
#[path = "work_order_handoff_tests.rs"]
mod work_order_handoff_tests;

#[cfg(test)]
#[path = "gate_reasons_and_drafting_turn_tests.rs"]
mod gate_reasons_and_drafting_turn_tests;

#[cfg(test)]
#[path = "drafting_run_end_tests.rs"]
mod drafting_run_end_tests;
