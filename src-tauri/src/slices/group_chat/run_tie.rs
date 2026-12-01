//! A seat run's tie to its room: how Stop reaches a run in progress. The seat runner hands the tie
//! the run's process tree as soon as it starts; Stop kills the tree through the tie, and the room
//! manager asks the tie whether any of the tree is still alive. The tie also names the room's own
//! storage folder, where the runner writes the run's launch files.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use parking_lot::Mutex;

/// A seat run's process tree as Stop sees it.
pub trait RunProcess: Send + Sync {
    /// The process id of the tree's root.
    fn pid(&self) -> u32;
    /// Kills the root and everything it started. It may block until they have exited.
    fn kill(&self);
    /// Whether any process of the tree is still alive.
    fn alive(&self) -> bool;
}

/// One seat run's tie to its room. The room manager makes one for each run it starts.
#[derive(Default)]
pub struct RunTie {
    inner: Mutex<TieState>,
    /// The room's own storage folder, when the run belongs to a room.
    room_dir: Option<PathBuf>,
}

#[derive(Default)]
struct TieState {
    killed: bool,
    process: Option<Arc<dyn RunProcess>>,
}

impl RunTie {
    pub fn new() -> Self {
        Self::default()
    }

    /// The tie of a run of the room whose own storage folder is `room_dir`.
    pub fn in_room(room_dir: PathBuf) -> Self {
        RunTie { room_dir: Some(room_dir), ..Self::default() }
    }

    /// The room's own storage folder, where the run's launch files go.
    pub fn room_dir(&self) -> Option<&Path> {
        self.room_dir.as_deref()
    }

    /// Hands the tie the run's process tree. When the run was already killed, the tree is killed
    /// at once and this returns false: the run must not go on.
    pub fn hold(&self, process: Arc<dyn RunProcess>) -> bool {
        let killed = {
            let mut state = self.inner.lock();
            state.process = Some(process.clone());
            state.killed
        };
        if killed {
            process.kill();
        }
        !killed
    }

    /// Kills the run's process tree, now or as soon as the runner hands it over. It may block
    /// until the tree has exited.
    pub fn kill(&self) {
        let process = {
            let mut state = self.inner.lock();
            state.killed = true;
            state.process.clone()
        };
        if let Some(process) = process {
            process.kill();
        }
    }

    /// Whether the run was killed. A killed run's reply, whole or partial, is thrown away.
    pub fn is_killed(&self) -> bool {
        self.inner.lock().killed
    }

    /// The process id of the run's tree while any of it is alive, or none.
    pub fn alive_pid(&self) -> Option<u32> {
        let process = self.inner.lock().process.clone()?;
        process.alive().then(|| process.pid())
    }
}
