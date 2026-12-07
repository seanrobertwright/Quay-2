//! Whether one file has uncommitted changes, for a link that opens its diff (#721).

use crate::spawn::Tied;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::staging::{parse_rel_path, worktree_git};

/// Which of Topos's lists a file's change is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeSide {
    Unstaged,
    Staged,
    Conflicted,
}

/// A file's uncommitted change, as the diff view opens it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileChange {
    /// The root of the worktree the file is in.
    pub worktree: String,
    /// Relative to that root, with `/` separators.
    pub path: String,
    pub side: ChangeSide,
}

/// Looks up an existing file only in the caller's project and its own Git worktree.
/// Both paths are canonical, so component comparisons distinguish sibling projects.
pub fn file_change(project: &Path, file: &Path) -> Option<FileChange> {
    if !file.starts_with(project) || !file.is_file() {
        return None;
    }
    let root = root_above(project)?;
    if root_above(file)? != root || !is_worktree_root(root) {
        return None;
    }
    let names: Option<Vec<&str>> = file.strip_prefix(root).ok()?.iter().map(|name| name.to_str()).collect();
    let path = names?.join("/");
    parse_rel_path(&path).ok()?;
    let status = worktree_git(root)
        .args(["--no-optional-locks", "status", "--porcelain=v2", "-z", "--no-renames", "-uall", "--", &path])
        .output_tied()
        .ok()
        .filter(|output| output.status.success())?;
    let side = side_of(&String::from_utf8_lossy(&status.stdout))?;
    let worktree = root.to_str()?;
    // Match the local drive spelling Quay uses for worktree selection in the webview.
    #[cfg(windows)]
    let worktree = worktree.strip_prefix(r"\\?\").unwrap_or(worktree);
    Some(FileChange { worktree: worktree.to_string(), path, side })
}

/// The nearest folder at or above `path` that is a worktree's root, told without running git.
fn root_above(path: &Path) -> Option<&Path> {
    path.ancestors().find(|folder| folder.join(".git").symlink_metadata().is_ok())
}

fn is_worktree_root(folder: &Path) -> bool {
    let root = worktree_git(folder).args(["rev-parse", "--is-inside-work-tree", "--show-prefix"]).output_tied();
    root.is_ok_and(|output| output.status.success() && String::from_utf8_lossy(&output.stdout).split_whitespace().eq(["true"]))
}

/// The list one `--porcelain=v2` record is in. `1 XY …` is tracked, with `.` for unchanged.
fn side_of(record: &str) -> Option<ChangeSide> {
    if record.starts_with("? ") {
        return Some(ChangeSide::Unstaged);
    }
    if record.starts_with("u ") {
        return Some(ChangeSide::Conflicted);
    }
    let mut letters = record.strip_prefix("1 ")?.chars();
    match (letters.next()?, letters.next()?) {
        (_, unstaged) if unstaged != '.' => Some(ChangeSide::Unstaged),
        (staged, _) if staged != '.' => Some(ChangeSide::Staged),
        _ => None,
    }
}
