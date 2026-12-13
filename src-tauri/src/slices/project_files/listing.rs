//! Lists one folder of a project for the Files section (#1311). The folder root must be a
//! registered project's folder, the relative path is parsed with the discard code's target check,
//! and no folder on the way may be a symbolic link or a junction, so a listing never leaves the
//! project.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::slices::git::parse_target_path;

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

/// The entries of the folder at `path` inside `root`, folders first and then everything else, each
/// by name ignoring case. `.git` is left out; dotfiles are listed. An empty `path` lists `root`.
///
/// Refused when `root` is not exactly one of the `registered` project folders, when `path` is not a
/// relative path inside it (see [`parse_target_path`]), when a folder on the way, the listed one
/// included, is a symbolic link or a junction, and when the folder can't be read.
pub fn list_folder(registered: &[String], root: &str, path: &str) -> Result<Vec<FileEntry>, String> {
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
        .collect();
    entries.sort_by(|a, b| {
        (a.kind != EntryKind::Folder)
            .cmp(&(b.kind != EntryKind::Folder))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(entries)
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
