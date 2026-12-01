//! Fakes that both room manager test files build their manager from.

use std::path::Path;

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
