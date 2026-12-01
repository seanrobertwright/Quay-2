//! The real working-tree check, against throwaway git repositories built with the system git.

use std::path::Path;

use super::{GitTreeCheck, TreeDiff, WorkingTreeCheck};
use crate::test_support::TempDir;

fn git(dir: &Path, args: &[&str]) {
    let out = crate::spawn::hidden_command("git").current_dir(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A repository with `README.md`, `src/lib.rs` and a `.gitignore` that ignores `target/`, all
/// committed.
fn repo() -> TempDir {
    let repo = TempDir::new("gc-tree");
    std::fs::create_dir_all(repo.join("src")).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    for (k, v) in [
        ("user.name", "Quay Test"),
        ("user.email", "quay@example.invalid"),
        ("core.hooksPath", ".git/no-hooks"),
        ("core.autocrlf", "false"),
        ("commit.gpgSign", "false"),
    ] {
        git(&repo, &["config", k, v]);
    }
    std::fs::write(repo.join("README.md"), "readme\n").unwrap();
    std::fs::write(repo.join("src/lib.rs"), "fn main() {}\n").unwrap();
    std::fs::write(repo.join(".gitignore"), "target/\n").unwrap();
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-q", "-m", "init"]);
    repo
}

/// The paths that changed in `repo` while `act` ran, as the check reports them, when HEAD stayed.
fn changes_while(repo: &Path, act: impl FnOnce()) -> Vec<String> {
    let diff = diff_while(repo, act);
    assert!(!diff.head_moved, "HEAD moved");
    diff.paths
}

/// What changed in `repo` while `act` ran, as the check reports it.
fn diff_while(repo: &Path, act: impl FnOnce()) -> TreeDiff {
    let before = GitTreeCheck.snapshot(repo).unwrap();
    act();
    GitTreeCheck.snapshot(repo).unwrap().changes_since(&before)
}

#[test]
fn a_clean_tree_that_nothing_touches_has_no_change() {
    let repo = repo();
    assert_eq!(changes_while(&repo, || {}), Vec::<String>::new());
}

#[test]
fn a_changed_tracked_file_is_a_change() {
    let repo = repo();
    let changed = changes_while(&repo, || std::fs::write(repo.join("src/lib.rs"), "fn main() { todo!() }\n").unwrap());
    assert_eq!(changed, ["src/lib.rs"]);
}

#[test]
fn a_new_file_that_is_not_ignored_is_a_change_and_ignored_build_output_is_not() {
    let repo = repo();
    let changed = changes_while(&repo, || {
        std::fs::create_dir_all(repo.join("target/debug")).unwrap();
        std::fs::write(repo.join("target/debug/app.exe"), "built").unwrap();
        std::fs::create_dir_all(repo.join("notes")).unwrap();
        std::fs::write(repo.join("notes/plan.md"), "a plan").unwrap();
    });
    assert_eq!(changed, ["notes/plan.md"]);
}

#[test]
fn a_deleted_file_is_a_change() {
    let repo = repo();
    let changed = changes_while(&repo, || std::fs::remove_file(repo.join("README.md")).unwrap());
    assert_eq!(changed, ["README.md"]);
}

#[test]
fn staging_a_change_is_a_change() {
    let repo = repo();
    std::fs::write(repo.join("README.md"), "edited before the room\n").unwrap();
    let changed = changes_while(&repo, || git(&repo, &["add", "README.md"]));
    assert_eq!(changed, ["README.md"]);
}

#[test]
fn a_file_already_changed_when_the_room_started_counts_only_when_it_changes_again() {
    let repo = repo();
    std::fs::write(repo.join("README.md"), "edited before the room\n").unwrap();
    std::fs::write(repo.join("scratch.txt"), "untracked before the room\n").unwrap();
    assert_eq!(changes_while(&repo, || {}), Vec::<String>::new());
    let changed = changes_while(&repo, || std::fs::write(repo.join("README.md"), "edited again\n").unwrap());
    assert_eq!(changed, ["README.md"]);
}

#[test]
fn a_commit_that_leaves_the_tree_clean_still_counts() {
    let repo = repo();
    let changed = diff_while(&repo, || {
        std::fs::write(repo.join("new.rs"), "// new\n").unwrap();
        git(&repo, &["add", "new.rs"]);
        git(&repo, &["commit", "-q", "-m", "a seat's commit"]);
    });
    assert_eq!(changed, TreeDiff { head_moved: true, paths: Vec::new() });
}

#[test]
fn paths_are_relative_to_a_folder_below_the_repository_root() {
    let repo = repo();
    let folder = repo.join("src");
    let before = GitTreeCheck.snapshot(&folder).unwrap();
    std::fs::write(folder.join("lib.rs"), "changed\n").unwrap();
    std::fs::write(repo.join("README.md"), "outside the folder\n").unwrap();
    assert_eq!(GitTreeCheck.snapshot(&folder).unwrap().changes_since(&before).paths, ["lib.rs"]);
}

#[test]
fn a_folder_outside_any_repository_cannot_be_checked() {
    let folder = TempDir::new("gc-not-a-repo");
    let error = GitTreeCheck.snapshot(&folder).unwrap_err();
    assert!(error.contains("git"), "{error}");
}
