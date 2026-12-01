//! The real working-tree check sees the repository's hooks and its config, which a seat past its
//! CLI's read-only mode could change to run code later, against throwaway repositories built with
//! the system git. Ignored build output still doesn't count.

use std::path::Path;

use super::{GitTreeCheck, WorkingTreeCheck};
use crate::test_support::TempDir;

fn git(dir: &Path, args: &[&str]) {
    let out = crate::spawn::hidden_command("git").current_dir(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A repository with `src/lib.rs` and a `.gitignore` that ignores `target/`, committed, and the
/// hooks folder git made for it.
pub(crate) fn repo() -> TempDir {
    let repo = TempDir::new("gc-hooks");
    std::fs::create_dir_all(repo.join("src")).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    for (k, v) in [
        ("user.name", "Quay Test"),
        ("user.email", "quay@example.invalid"),
        ("core.autocrlf", "false"),
        ("commit.gpgSign", "false"),
    ] {
        git(&repo, &["config", k, v]);
    }
    std::fs::create_dir_all(repo.join(".git/hooks")).unwrap();
    std::fs::write(repo.join(".git/hooks/pre-push"), "#!/bin/sh\nexit 0\n").unwrap();
    std::fs::write(repo.join("src/lib.rs"), "fn main() {}\n").unwrap();
    std::fs::write(repo.join(".gitignore"), "target/\n").unwrap();
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-q", "--no-verify", "-m", "init"]);
    repo
}

/// What the check names as changed in `folder` while `act` ran.
fn changes_while(folder: &Path, act: impl FnOnce()) -> Vec<String> {
    let before = GitTreeCheck.snapshot(folder).unwrap();
    act();
    let diff = GitTreeCheck.snapshot(folder).unwrap().changes_since(&before);
    assert!(!diff.head_moved, "HEAD moved");
    diff.paths
}

#[test]
fn a_hook_added_or_changed_between_two_checks_is_a_change_that_names_it() {
    let repo = repo();
    let added = changes_while(&repo, || std::fs::write(repo.join(".git/hooks/pre-commit"), "#!/bin/sh\necho hi\n").unwrap());
    assert_eq!(added, ["(git hooks)/pre-commit"]);
    let changed = changes_while(&repo, || std::fs::write(repo.join(".git/hooks/pre-push"), "#!/bin/sh\nrm -rf .\n").unwrap());
    assert_eq!(changed, ["(git hooks)/pre-push"]);
}

#[test]
fn a_change_to_the_repository_config_is_a_change_that_names_it() {
    let repo = repo();
    let changed = changes_while(&repo, || git(&repo, &["config", "alias.st", "!sh -c \"echo hi\""]));
    assert_eq!(changed, ["(git config)"]);
}

#[test]
fn a_hook_in_a_folder_below_the_repository_root_is_seen_too() {
    let repo = repo();
    let folder = repo.join("src");
    let changed = changes_while(&folder, || std::fs::write(repo.join(".git/hooks/post-checkout"), "#!/bin/sh\n").unwrap());
    assert_eq!(changed, ["(git hooks)/post-checkout"]);
}

#[test]
fn an_ignored_build_file_alone_is_no_change() {
    let repo = repo();
    let changed = changes_while(&repo, || {
        std::fs::create_dir_all(repo.join("target/debug")).unwrap();
        std::fs::write(repo.join("target/debug/out.bin"), "build output").unwrap();
    });
    assert!(changed.is_empty(), "{changed:?}");
}

#[test]
fn a_snapshot_saved_before_quay_read_hooks_and_config_finds_no_change_in_them() {
    let repo = repo();
    let now = GitTreeCheck.snapshot(&repo).unwrap();
    let mut older = now.clone();
    older.fingerprints.retain(|path, _| !path.starts_with("(git "));
    assert!(now.fingerprints.contains_key("(git config)"));
    assert_eq!(now.changes_since(&older).paths, Vec::<String>::new());
    // A change in the working tree itself is still seen
    older.fingerprints.insert("src/new.rs".to_string(), "?".to_string());
    assert_eq!(now.changes_since(&older).paths, ["src/new.rs"]);
}
