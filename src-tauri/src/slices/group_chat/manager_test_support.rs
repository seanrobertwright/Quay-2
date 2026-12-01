//! What the room manager's tests share: a manager over a temporary folder with a working tree
//! that is always clean, the room changes it reports, and a wait for one of them.

use std::path::Path;
use std::sync::mpsc::{channel, Receiver};
use std::sync::Arc;
use std::time::Duration;

use super::{Clock, RoomManager};
use crate::slices::group_chat::room::RoomView;
use crate::slices::group_chat::seat_runner::SeatRunner;
use crate::slices::group_chat::tree_check::{TreeSnapshot, WorkingTreeCheck};

/// A working-tree check that never finds a change.
struct CleanTree;

impl WorkingTreeCheck for CleanTree {
    fn snapshot(&self, _folder: &Path) -> Result<TreeSnapshot, String> {
        Ok(TreeSnapshot::default())
    }
}

/// A manager over `storage` that runs seats with `runner` and reads `clock`, and the room changes
/// it reports.
pub(super) fn watched_manager(
    storage: &Path,
    runner: Arc<dyn SeatRunner>,
    clock: Clock,
) -> (RoomManager, Receiver<RoomView>) {
    let manager = RoomManager::new(storage.to_path_buf(), runner, clock, Arc::new(CleanTree));
    let (tx, rx) = channel();
    manager.on_change(move |view: &RoomView| {
        let _ = tx.send(view.clone());
    });
    (manager, rx)
}

/// The first room change that `done` holds for.
pub(super) fn wait_for(changes: &Receiver<RoomView>, done: impl Fn(&RoomView) -> bool) -> RoomView {
    loop {
        let view = changes.recv_timeout(Duration::from_secs(10)).expect("the room never got there");
        if done(&view) {
            return view;
        }
    }
}
