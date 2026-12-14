//! Lists one folder of a project for the Files section (#1311). The folder root must be a
//! registered project's folder, the relative path is parsed with the shared target-path check,
//! and no folder on the way may be a symbolic link or a junction, so a listing never leaves the
//! project.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::rel_path::parse_target_path;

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
/// Refused when `root` is not exactly one of the `registered` project folders, when `path` is not a
/// relative path inside it (see [`parse_target_path`]), when a folder on the way, the listed one
/// included, is a symbolic link or a junction, and when the folder can't be read.
pub fn list_folder(registered: &[String], root: &str, path: &str, offset: usize) -> Result<FolderPage, String> {
    if !registered.iter().any(|project| project == root) {
        return Err(format!("{root} is not a project folder in Quay"));
    }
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
            Some(FileEntry { name, kind })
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
    let entries = entries.drain(start..end).collect();
    Ok(FolderPage { entries, remaining, capped, page_size: PAGE_SIZE, read_cap: READ_CAP })
}

/// The folder at `path` inside `root`, checked component by component with `symlink_metadata`:
/// each must exist and be a real folder, not a symbolic link or a junction.
fn folder_inside(root: &Path, path: &str) -> Result<PathBuf, String> {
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
