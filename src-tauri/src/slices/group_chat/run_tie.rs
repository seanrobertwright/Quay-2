//! A seat run's tie to its room: how Stop reaches a run in progress. The seat runner hands the tie
//! the run's process tree as soon as it starts; Stop kills the tree through the tie, and the room
//! manager asks the tie whether any of the tree is still alive.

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
