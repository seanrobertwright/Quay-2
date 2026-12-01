//! The worker pool: one app-wide pool of slots for seat runs, shared by every room. A turn's run
//! starts only once it holds a slot; a turn with no slot waits in the queue. Rooms that have turns
//! waiting take the free slots in turn: a slot goes to the waiting room served longest ago, so one
//! room's many queued turns can't hold up another room's one.

use std::collections::HashMap;

use super::room::RoomId;

/// The most seat runs in progress at once, across every room. Fixed, with no setting and no
/// per-CLI limit.
pub const POOL_SIZE: usize = 5;

/// The pool's slots and its queue of runs waiting for one. The room manager holds it behind its
/// rooms lock.
pub struct WorkerPool<T> {
    in_progress: usize,
    /// The runs waiting for a slot, in the order they were queued.
    waiting: Vec<(RoomId, T)>,
    /// For each room with a run waiting or in progress, the number of the last slot it was given;
    /// 0 for a room not yet given one.
    last_served: HashMap<RoomId, u64>,
    /// Runs in progress for each room in `last_served`.
    running: HashMap<RoomId, usize>,
    /// Slots handed out so far.
    grants: u64,
}

impl<T> Default for WorkerPool<T> {
    fn default() -> Self {
        WorkerPool { in_progress: 0, waiting: Vec::new(), last_served: HashMap::new(), running: HashMap::new(), grants: 0 }
    }
}

impl<T> WorkerPool<T> {
    /// Puts `run` for `room` at the back of the queue.
    pub fn queue(&mut self, room: RoomId, run: T) {
        self.last_served.entry(room).or_insert(0);
        self.waiting.push((room, run));
    }

    /// Gives a free slot, if there is one, to the next waiting run: the first queued run of the
    /// waiting room served longest ago, a room never served first and ties to the room that queued
    /// first. `None` when every slot is taken or nothing waits.
    pub fn next(&mut self) -> Option<(RoomId, T)> {
        if self.in_progress >= POOL_SIZE {
            return None;
        }
        let (index, _) = self
            .waiting
            .iter()
            .enumerate()
            .min_by_key(|(index, (room, _))| (self.last_served.get(room).copied().unwrap_or(0), *index))?;
        let (room, run) = self.waiting.remove(index);
        self.grants += 1;
        self.in_progress += 1;
        self.last_served.insert(room, self.grants);
        *self.running.entry(room).or_insert(0) += 1;
        Some((room, run))
    }

    /// Takes every run of `room` still waiting for a slot out of the queue, in the order they were
    /// queued. Its runs in progress keep their slots.
    pub fn withdraw(&mut self, room: RoomId) -> Vec<T> {
        let (theirs, others): (Vec<_>, Vec<_>) = std::mem::take(&mut self.waiting).into_iter().partition(|(r, _)| *r == room);
        self.waiting = others;
        if self.running.get(&room).copied().unwrap_or(0) == 0 {
            self.running.remove(&room);
            self.last_served.remove(&room);
        }
        theirs.into_iter().map(|(_, run)| run).collect()
    }

    /// Frees the slot of a run of `room` that is over.
    pub fn finish(&mut self, room: RoomId) {
        self.in_progress = self.in_progress.saturating_sub(1);
        let running = self.running.entry(room).or_insert(1);
        *running = running.saturating_sub(1);
        if *running == 0 && !self.waiting.iter().any(|(r, _)| *r == room) {
            self.running.remove(&room);
            self.last_served.remove(&room);
        }
    }
}
