//! Fakes that the room manager's test files build their manager from.

use std::path::Path;
use std::sync::Mutex;

use crate::slices::group_chat::tree_check::{TreeSnapshot, WorkingTreeCheck};

/// 2026-11-30T00:00:00Z.
pub const NOW: i64 = 1_764_460_800_000;

/// A working-tree check that finds the folder clean.
pub struct CleanTree;

impl WorkingTreeCheck for CleanTree {
    fn snapshot(&self, _folder: &Path) -> Result<TreeSnapshot, String> {
        Ok(TreeSnapshot::default())
    }
}

/// A working-tree check over a tree that the test changes by hand, as a seat that writes would,
/// and that can be made to fail.
#[derive(Default)]
pub struct FakeTree {
    tree: Mutex<TreeSnapshot>,
    failure: Mutex<Option<String>>,
}

impl FakeTree {
    /// Changes the file at `path`, relative to the room's folder.
    pub fn write(&self, path: &str) {
        let mut tree = self.tree.lock().unwrap();
        let writes = tree.fingerprints.len() + 1;
        tree.fingerprints.insert(path.to_string(), format!("written {writes}"));
    }

    /// Moves HEAD to another commit and leaves the files as they are, as a commit or a reset would.
    pub fn move_head(&self) {
        let mut tree = self.tree.lock().unwrap();
        let moves = tree.head.as_deref().map_or(0, str::len) + 1;
        tree.head = Some("c".repeat(moves));
    }

    /// Makes every check from now on fail with `error`.
    pub fn fail(&self, error: &str) {
        *self.failure.lock().unwrap() = Some(error.to_string());
    }
}

impl WorkingTreeCheck for FakeTree {
    fn snapshot(&self, _folder: &Path) -> Result<TreeSnapshot, String> {
        if let Some(error) = self.failure.lock().unwrap().clone() {
            return Err(error);
        }
        Ok(self.tree.lock().unwrap().clone())
    }
}
