//! Ignored flags on a listed folder (#1312), against throwaway repositories built with the system git.

use std::cell::Cell;
use std::collections::HashSet;
use std::path::Path;

use super::ignore::ignored_by_git;
use super::listing::{list_folder, FileEntry};
use crate::test_support::TempDir;

fn git(dir: &Path, args: &[&str]) {
    let out = crate::spawn::hidden_command("git").current_dir(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A repository with a root `.gitignore` naming `dist/` and `*.log`, a nested `src/.gitignore`
/// naming `generated.rs`, and `.git/info/exclude` naming `scratch.txt`, plus files none of them name.
fn repo() -> TempDir {
    let dir = TempDir::new("files-ignore");
    std::fs::create_dir_all(dir.join("src/inner")).unwrap();
    std::fs::create_dir_all(dir.join("dist/js")).unwrap();
    git(&dir, &["init", "-q"]);
    std::fs::write(dir.join(".gitignore"), "dist/\n*.log\n").unwrap();
    std::fs::write(dir.join("src/.gitignore"), "generated.rs\n").unwrap();
    std::fs::write(dir.join(".git/info/exclude"), "scratch.txt\n").unwrap();
    for file in ["README.md", "build.log", "scratch.txt", "src/lib.rs", "src/generated.rs", "src/inner/generated.rs", "dist/js/app.js"] {
        std::fs::write(dir.join(file), "x").unwrap();
    }
    dir
}

fn list(dir: &Path, path: &str) -> Vec<FileEntry> {
    list_folder(&[dir.to_string_lossy().into_owned()], &dir.to_string_lossy(), path, 0, ignored_by_git).unwrap().entries
}

/// The names of the listed entries that are flagged ignored, and those that aren't.
fn split(entries: &[FileEntry]) -> (Vec<&str>, Vec<&str>) {
    let ignored = entries.iter().filter(|e| e.ignored).map(|e| e.name.as_str()).collect();
    let kept = entries.iter().filter(|e| !e.ignored).map(|e| e.name.as_str()).collect();
    (ignored, kept)
}

#[test]
fn entries_ignored_by_a_root_gitignore_or_info_exclude_are_flagged_and_others_are_not() {
    let dir = repo();
    let entries = list(&dir, "");
    let (ignored, kept) = split(&entries);
    assert_eq!(ignored, vec!["dist", "build.log", "scratch.txt"]);
    assert_eq!(kept, vec!["src", ".gitignore", "README.md"]);
}

#[test]
fn entries_ignored_by_a_nested_gitignore_are_flagged_in_their_folder_and_below() {
    let dir = repo();
    let entries = list(&dir, "src");
    let (ignored, kept) = split(&entries);
    assert_eq!(ignored, vec!["generated.rs"]);
    assert_eq!(kept, vec!["inner", ".gitignore", "lib.rs"]);
    assert_eq!(split(&list(&dir, "src/inner")).0, vec!["generated.rs"]);
}

#[test]
fn entries_inside_an_ignored_folder_are_flagged() {
    let dir = repo();
    assert_eq!(split(&list(&dir, "dist")).0, vec!["js"]);
    assert_eq!(split(&list(&dir, "dist/js")).0, vec!["app.js"]);
}

#[test]
fn a_folder_that_is_not_a_git_repository_lists_with_nothing_flagged() {
    let dir = TempDir::new("files-no-git");
    std::fs::create_dir_all(dir.join("dist")).unwrap();
    std::fs::write(dir.join(".gitignore"), "dist/\n*.log\n").unwrap();
    std::fs::write(dir.join("build.log"), "x").unwrap();
    let entries = list(&dir, "");
    assert_eq!(entries.len(), 3);
    assert_eq!(split(&entries).0, Vec::<&str>::new());
}

#[test]
fn a_listing_asks_for_ignore_status_once_with_every_entry_of_the_folder() {
    let dir = repo();
    let calls = Cell::new(0);
    let asked = std::cell::RefCell::new(Vec::new());
    let entries = list_folder(&[dir.to_string_lossy().into_owned()], &dir.to_string_lossy(), "src", 0, |root: &Path, paths: &[String]| {
        calls.set(calls.get() + 1);
        asked.borrow_mut().extend(paths.iter().cloned());
        ignored_by_git(root, paths)
    })
    .unwrap()
    .entries;
    assert_eq!(calls.get(), 1, "one ignore check per listed page");
    let mut asked = asked.into_inner();
    asked.sort();
    assert_eq!(asked, vec!["src/.gitignore", "src/generated.rs", "src/inner", "src/lib.rs"]);
    assert_eq!(entries.iter().filter(|e| e.ignored).count(), 1);
}

#[test]
fn the_git_check_answers_with_the_paths_it_was_given() {
    let dir = repo();
    let paths: Vec<String> = ["README.md", "build.log", "src/generated.rs", "dist"].iter().map(|s| s.to_string()).collect();
    let ignored = ignored_by_git(&dir, &paths);
    assert_eq!(ignored, HashSet::from(["build.log".to_string(), "src/generated.rs".to_string(), "dist".to_string()]));
    assert!(ignored_by_git(&dir, &[]).is_empty());
}
