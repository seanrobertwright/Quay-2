//! Listing a folder of a project for the Files section (#1311), against throwaway folders.

use std::path::Path;

use super::ignore::ignored_by_git;
use super::listing::{list_folder, EntryKind, FileEntry};
use crate::test_support::TempDir;

/// A project folder holding `src/` with files, `docs/`, dotfiles and a `.git` folder.
fn project() -> TempDir {
    let dir = TempDir::new("files");
    for folder in ["src/deep", "Docs", "assets", ".github", ".git/objects"] {
        std::fs::create_dir_all(dir.join(folder)).unwrap();
    }
    for file in ["README.md", "b.txt", "a.txt", ".gitignore", "src/lib.rs", "src/Main.rs"] {
        std::fs::write(dir.join(file), "x").unwrap();
    }
    dir
}

fn registered(dir: &Path) -> Vec<String> {
    vec![dir.to_string_lossy().into_owned()]
}

fn list(dir: &Path, path: &str) -> Result<Vec<FileEntry>, String> {
    list_folder(&registered(dir), &dir.to_string_lossy(), path, ignored_by_git)
}

fn names(entries: &[FileEntry]) -> Vec<(&str, EntryKind)> {
    entries.iter().map(|e| (e.name.as_str(), e.kind)).collect()
}

#[test]
fn the_root_lists_folders_first_then_files_each_by_name_ignoring_case_without_git() {
    let dir = project();
    let entries = list(&dir, "").unwrap();
    assert_eq!(
        names(&entries),
        vec![
            (".github", EntryKind::Folder),
            ("assets", EntryKind::Folder),
            ("Docs", EntryKind::Folder),
            ("src", EntryKind::Folder),
            (".gitignore", EntryKind::File),
            ("a.txt", EntryKind::File),
            ("b.txt", EntryKind::File),
            ("README.md", EntryKind::File),
        ]
    );
}

#[test]
fn a_subfolder_lists_its_own_entries() {
    let dir = project();
    let entries = list(&dir, "src").unwrap();
    assert_eq!(names(&entries), vec![("deep", EntryKind::Folder), ("lib.rs", EntryKind::File), ("Main.rs", EntryKind::File)]);
    assert_eq!(names(&list(&dir, "src/").unwrap()), names(&entries), "a trailing slash names the same folder");
}

#[test]
fn a_root_that_is_not_a_registered_project_is_refused() {
    let dir = project();
    let other = TempDir::new("files-other");
    let err = list_folder(&registered(&dir), &other.to_string_lossy(), "", ignored_by_git).unwrap_err();
    assert!(err.contains("not a project"), "{err}");
    let inside = dir.join("src");
    assert!(list_folder(&registered(&dir), &inside.to_string_lossy(), "", ignored_by_git).is_err(), "a folder inside a project isn't a root");
}

#[test]
fn paths_that_leave_the_folder_or_reach_into_git_are_refused() {
    let dir = project();
    let absolute = dir.join("src").to_string_lossy().into_owned();
    for path in ["..", "src/..", "src/../..", "./src", "src//deep", "/src", "\\src", "C:src", "C:\\", absolute.as_str(), ".git", ".GIT/objects", ".Git"] {
        let refused = list(&dir, path);
        assert!(refused.is_err(), "{path:?} was listed: {refused:?}");
    }
}

#[test]
fn a_path_that_is_not_a_folder_is_refused() {
    let dir = project();
    assert!(list(&dir, "README.md").is_err());
    assert!(list(&dir, "missing").is_err());
}

/// Makes `link` a link to the folder `target`: a symbolic link, or where Windows refuses one to a
/// process without the privilege, a junction. False when neither could be made.
fn link_folder(target: &Path, link: &Path) -> bool {
    #[cfg(windows)]
    {
        std::os::windows::fs::symlink_dir(target, link).is_ok() || junction(target, link)
    }
    #[cfg(not(windows))]
    {
        std::os::unix::fs::symlink(target, link).is_ok()
    }
}

/// Makes `link` a directory junction to `target` with `mklink /J`.
#[cfg(windows)]
fn junction(target: &Path, link: &Path) -> bool {
    crate::spawn::hidden_command("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .is_ok_and(|out| out.status.success())
}

#[test]
fn a_link_is_listed_with_the_link_kind_and_a_path_through_it_is_refused() {
    let dir = project();
    let outside = TempDir::new("files-outside");
    std::fs::create_dir_all(outside.join("secret")).unwrap();
    assert!(link_folder(&outside, &dir.join("src/escape")), "could not make a link");
    let entries = list(&dir, "src").unwrap();
    assert!(names(&entries).contains(&("escape", EntryKind::Link)), "{:?}", names(&entries));
    for path in ["src/escape", "src/escape/secret"] {
        assert!(list(&dir, path).is_err(), "{path} was listed through a link");
    }
}

#[cfg(windows)]
#[test]
fn a_path_through_a_directory_junction_is_refused() {
    let dir = project();
    let outside = TempDir::new("files-junction");
    std::fs::create_dir_all(outside.join("secret")).unwrap();
    assert!(junction(&outside, &dir.join("jump")), "could not make a junction");
    assert!(names(&list(&dir, "").unwrap()).contains(&("jump", EntryKind::Link)));
    for path in ["jump", "jump/secret"] {
        assert!(list(&dir, path).is_err(), "{path} was listed through a junction");
    }
}
