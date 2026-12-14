//! Lists one folder of a project for the Files section (#1311). The folder root must be a
//! registered project's folder or a worktree git lists for one (#1315), the relative path is
//! parsed with the shared target-path check, and no folder on the way may be a symbolic link or a
//! junction, so a listing never leaves the project. Each entry carries whether git ignores it (#1312).

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::rel_path::parse_target_path;
use crate::slices::git::commands::is_registered_worktree;

/// What an entry is. A link is a symbolic link or a junction, which the Files section never follows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    Folder,
    File,
    Link,
}

/// One entry of a listed folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileEntry {
    pub name: String,
    pub kind: EntryKind,
    /// Whether git ignores the entry. Never set outside a git repository.
    pub ignored: bool,
}

/// How many entries a page of a listing holds (#1313).
pub const PAGE_SIZE: usize = 500;

/// The most entries of one folder a listing reads and sorts (#1313); a folder with more is listed
/// as these and marked capped.
pub const READ_CAP: usize = 10_000;

/// One page of a folder's listing. It carries the listing's bounds so the front end's row text
/// takes them from here rather than keeping its own copy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderPage {
    /// At most [`PAGE_SIZE`] entries, starting at the page's offset in the sorted listing.
    pub entries: Vec<FileEntry>,
    /// How many of the entries read come after this page.
    pub remaining: usize,
    /// Whether the folder holds more than [`READ_CAP`] entries, so the listing leaves some out.
    pub capped: bool,
    /// [`PAGE_SIZE`]: how many entries a page holds.
    pub page_size: usize,
    /// [`READ_CAP`]: the most entries of one folder a listing reads.
    pub read_cap: usize,
}

/// The page starting at `offset` of the entries of the folder at `path` inside `root`, folders
/// first and then everything else, each by name ignoring case. `.git` is left out; dotfiles are
/// listed. An empty `path` lists `root`. An `offset` past the end gives an empty page.
///
/// Only the first [`READ_CAP`] entries the system returns are kept and sorted; the listing stops
/// at the entry after them, which only tells it the folder is capped. Each page reads the folder
/// afresh.
///
/// Each entry of the page is flagged `ignored` from one call of `ignore_check` with the folder root and each
/// such entry's path relative to it, `/` between parts; the command passes [`super::ignore::ignored_by_git`].
///
/// Refused when `root` is neither exactly one of the `registered` project folders nor a worktree
/// that git lists for one of them, when `path` is not a relative path inside it (see
/// [`parse_target_path`]), when a folder on the way, the listed one included, is a symbolic link or
/// a junction, and when the folder can't be read. A refused root's message also names each project
/// git couldn't list worktrees for, since one of those may be the root's.
pub fn list_folder(
    registered: &[String],
    root: &str,
    path: &str,
    offset: usize,
    ignore_check: impl FnOnce(&Path, &[String]) -> HashSet<String>,
) -> Result<FolderPage, String> {
    check_known_root(registered, root)?;
    let folder = folder_inside(Path::new(root), path)?;
    let reader = std::fs::read_dir(&folder).map_err(|e| format!("Couldn't read {}: {e}", folder.display()))?;
    let mut entries: Vec<FileEntry> = reader
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.eq_ignore_ascii_case(".git") {
                return None;
            }
            // A directory entry's type is the entry's own, so a link is never followed here.
            let kind = match entry.file_type().ok()? {
                t if t.is_symlink() => EntryKind::Link,
                t if t.is_dir() => EntryKind::Folder,
                _ => EntryKind::File,
            };
            Some(FileEntry { name, kind, ignored: false })
        })
        .take(READ_CAP + 1)
        .collect();
    let capped = entries.len() > READ_CAP;
    entries.truncate(READ_CAP);
    entries.sort_by(|a, b| {
        (a.kind != EntryKind::Folder)
            .cmp(&(b.kind != EntryKind::Folder))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    let start = offset.min(entries.len());
    let end = start.saturating_add(PAGE_SIZE).min(entries.len());
    let remaining = entries.len() - end;
    let mut entries: Vec<FileEntry> = entries.drain(start..end).collect();
    let rel_folder = path.trim_end_matches(['/', '\\']).replace('\\', "/");
    let paths: Vec<String> =
        entries.iter().map(|e| if rel_folder.is_empty() { e.name.clone() } else { format!("{rel_folder}/{}", e.name) }).collect();
    let ignored = ignore_check(Path::new(root), &paths);
    for (entry, path) in entries.iter_mut().zip(&paths) {
        entry.ignored = ignored.contains(path);
    }
    Ok(FolderPage { entries, remaining, capped, page_size: PAGE_SIZE, read_cap: READ_CAP })
}

/// Ok when `root` is one of the `registered` project folders, or a worktree that
/// `git worktree list` names for one of them. Otherwise the refusal, which names each project git
/// couldn't list worktrees for (one that is no repository, or a failed git), with git's error.
pub(super) fn check_known_root(registered: &[String], root: &str) -> Result<(), String> {
    if registered.iter().any(|project| project == root) {
        return Ok(());
    }
    let mut unlisted = Vec::new();
    if Path::new(root).is_absolute() {
        for project in registered {
            match is_registered_worktree(project, root) {
                Ok(true) => return Ok(()),
                Ok(false) => {}
                Err(e) => unlisted.push(format!("git couldn't list the worktrees of {project}: {e}")),
            }
        }
    }
    let mut refusal = format!("{root} is not a project folder in Quay");
    for line in unlisted {
        refusal.push('\n');
        refusal.push_str(&line);
    }
    Err(refusal)
}

/// The folder at `path` inside `root`, checked component by component with `symlink_metadata`:
/// each must exist and be a real folder, not a symbolic link or a junction.
pub(super) fn folder_inside(root: &Path, path: &str) -> Result<PathBuf, String> {
    let mut folder = root.to_path_buf();
    if path.is_empty() {
        return Ok(folder);
    }
    let path = parse_target_path(path).map_err(|_| format!("not a folder inside the project: {path:?}"))?;
    for part in path.split(['/', '\\']) {
        folder.push(part);
        let meta = std::fs::symlink_metadata(&folder).map_err(|e| format!("Couldn't read {}: {e}", folder.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!("{path} passes through a link, which Quay doesn't follow"));
        }
        if !meta.is_dir() {
            return Err(format!("{path} is not a folder"));
        }
    }
    Ok(folder)
}
