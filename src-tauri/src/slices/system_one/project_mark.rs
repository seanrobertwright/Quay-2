//! The Local-only project mark: the claude-mods marker file `.claude/system-one-local-only`, so
//! Quay and the mods obey the same mark. A project is marked when the marker is in its folder or
//! in any folder above it, up to the drive root. The marker's contents are ignored, and a lookup
//! that fails counts as marked, so an unreadable folder never lets text leave the machine.

use std::io;
use std::path::{Path, PathBuf};

use serde::Serialize;

/// The marker's path inside a folder.
pub const MARKER: [&str; 2] = [".claude", "system-one-local-only"];

/// What the lookup found for a project folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum ProjectMark {
    /// No marker in the folder or above it.
    None,
    /// The marker is in the project's own folder.
    Own,
    /// The marker is in a folder above the project.
    Parent,
    /// A folder couldn't be read before a marker was found, so the project counts as marked.
    Unreadable,
}

impl ProjectMark {
    /// Whether the project is a Local-only project.
    pub fn is_marked(self) -> bool {
        self != ProjectMark::None
    }
}

/// The marker's path in `folder`.
pub fn marker_in(folder: &Path) -> PathBuf {
    MARKER.iter().fold(folder.to_path_buf(), |path, part| path.join(part))
}

/// Looks up the mark for `project` on the file system.
pub fn look_up(project: &Path) -> ProjectMark {
    look_up_with(project, |marker| marker.try_exists())
}

/// Looks up the mark for `project`, asking `exists` whether a marker path exists. The project's
/// own folder is looked at first, then each folder above it; the first marker found decides, and
/// a failed look counts as marked.
pub fn look_up_with(project: &Path, exists: impl Fn(&Path) -> io::Result<bool>) -> ProjectMark {
    for folder in project.ancestors().filter(|folder| !folder.as_os_str().is_empty()) {
        match exists(&marker_in(folder)) {
            Ok(false) => continue,
            Ok(true) if folder == project => return ProjectMark::Own,
            Ok(true) => return ProjectMark::Parent,
            Err(_) => return ProjectMark::Unreadable,
        }
    }
    ProjectMark::None
}

/// Creates (`marked`) or deletes the marker in `project`'s own folder, and returns the mark the
/// lookup then finds. A mark from a folder above is never touched, so it still marks the project
/// after its own marker is deleted. `project` must be an existing folder given by absolute path.
pub fn set_mark(project: &Path, marked: bool) -> Result<ProjectMark, String> {
    if !project.is_absolute() || !project.is_dir() {
        return Err(format!("{} is not a project folder", project.display()));
    }
    let marker = marker_in(project);
    if marked {
        let folder = marker.parent().expect("the marker is inside .claude");
        std::fs::create_dir_all(folder).map_err(|err| format!("Couldn't create {}: {err}", folder.display()))?;
        // The contents are ignored, so a marker the mods made is kept as it is.
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&marker)
            .map_err(|err| format!("Couldn't create {}: {err}", marker.display()))?;
    } else {
        match std::fs::remove_file(&marker) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("Couldn't delete {}: {err}", marker.display())),
        }
    }
    Ok(look_up(project))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    /// Places the marker in `folder`.
    fn mark(folder: &Path) {
        let marker = marker_in(folder);
        std::fs::create_dir_all(marker.parent().unwrap()).unwrap();
        std::fs::write(marker, "anything at all").unwrap();
    }

    #[test]
    fn a_marker_in_the_projects_own_folder_marks_it() {
        let dir = TempDir::new("mark-own");
        let project = dir.join("client").join("repo");
        std::fs::create_dir_all(&project).unwrap();
        mark(&project);
        assert_eq!(look_up(&project), ProjectMark::Own);
        assert!(look_up(&project).is_marked());
    }

    #[test]
    fn setting_the_mark_creates_the_marker_and_clearing_it_deletes_it() {
        let dir = TempDir::new("mark-set");
        let project = dir.join("repo");
        std::fs::create_dir_all(&project).unwrap();

        assert_eq!(set_mark(&project, true), Ok(ProjectMark::Own));
        assert!(project.join(".claude").join("system-one-local-only").is_file());
        assert_eq!(set_mark(&project, true), Ok(ProjectMark::Own), "marking twice is fine");

        assert_eq!(set_mark(&project, false), Ok(ProjectMark::None));
        assert!(!project.join(".claude").join("system-one-local-only").exists());
        assert_eq!(set_mark(&project, false), Ok(ProjectMark::None), "clearing twice is fine");
    }

    #[test]
    fn clearing_leaves_a_parents_mark_alone() {
        let dir = TempDir::new("mark-clear-parent");
        let project = dir.join("repo");
        std::fs::create_dir_all(&project).unwrap();
        mark(&dir);
        assert_eq!(set_mark(&project, false), Ok(ProjectMark::Parent));
        assert!(marker_in(&dir).is_file());
    }

    #[test]
    fn the_mark_is_set_only_on_an_existing_absolute_folder() {
        let dir = TempDir::new("mark-refused");
        assert!(set_mark(Path::new("relative/repo"), true).is_err());
        assert!(set_mark(&dir.join("missing"), true).is_err());
        assert!(!dir.join("missing").exists(), "no folder is made for a project that isn't there");
    }

    #[test]
    fn a_marker_in_a_parent_folder_marks_every_project_below_it() {
        let dir = TempDir::new("mark-parent");
        let project = dir.join("client").join("repo");
        std::fs::create_dir_all(&project).unwrap();
        mark(&dir.join("client"));
        assert_eq!(look_up(&project), ProjectMark::Parent);
        assert!(look_up(&project).is_marked());
    }

    #[test]
    fn no_marker_anywhere_leaves_the_project_unmarked() {
        let dir = TempDir::new("mark-none");
        let project = dir.join("client").join("repo");
        std::fs::create_dir_all(&project).unwrap();
        // A `.claude` folder without the marker in it is no mark.
        std::fs::create_dir_all(project.join(".claude")).unwrap();
        assert_eq!(look_up(&project), ProjectMark::None);
        assert!(!look_up(&project).is_marked());
    }

    #[test]
    fn a_folder_that_cant_be_read_counts_as_marked() {
        let project = Path::new("C:/clients/acme/repo");
        let unreadable = marker_in(Path::new("C:/clients/acme"));
        let looked = look_up_with(project, |marker| {
            if marker == unreadable {
                Err(io::Error::new(io::ErrorKind::PermissionDenied, "access denied"))
            } else {
                Ok(false)
            }
        });
        assert_eq!(looked, ProjectMark::Unreadable);
        assert!(looked.is_marked());
    }

    #[test]
    fn the_lookup_climbs_to_the_drive_root() {
        let project = Path::new("C:/clients/acme/repo");
        let root_marker = marker_in(Path::new("C:/"));
        assert_eq!(look_up_with(project, |marker| Ok(marker == root_marker)), ProjectMark::Parent);
    }
}
