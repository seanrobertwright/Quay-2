//! The working-tree check: a snapshot of a room's folder when the room starts, which later
//! phases compare against. The room manager takes it as a parameter.

use std::path::Path;

use serde::{Deserialize, Serialize};

/// What the check saw of a folder's working tree.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeSnapshot {
    /// The changed paths in the tree, as the check reports them.
    pub changed: Vec<String>,
}

pub trait WorkingTreeCheck: Send + Sync {
    /// The folder's working tree now.
    fn snapshot(&self, folder: &Path) -> Result<TreeSnapshot, String>;
}

/// The check until the real one is built: it sees no change in any folder.
pub struct Unchecked;

impl WorkingTreeCheck for Unchecked {
    fn snapshot(&self, _folder: &Path) -> Result<TreeSnapshot, String> {
        Ok(TreeSnapshot::default())
    }
}
