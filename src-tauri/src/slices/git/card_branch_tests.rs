//! The git steps an action card's send takes (#1109), against throwaway repositories whose
//! `origin` is a local bare repo under the OS temp dir. Nothing here touches the network.

use std::path::{Path, PathBuf};

use super::card_branch::{branch_use, default_branch, fetch_branch, BranchUse};
use super::checkout_tests::rev;
use super::error::GitError;
use super::staging_tests::{git, repo_with_worktree};

/// `wt`'s repo with a bare `origin` under `root` holding `main`, fetched. Returns the bare repo.
fn with_origin(root: &Path, wt: &Path) -> PathBuf {
    let bare = root.join("origin.git");
    git(root, &["init", "-q", "--bare", "-b", "main", &bare.to_string_lossy()]);
    git(wt, &["remote", "add", "origin", &bare.to_string_lossy()]);
    git(wt, &["push", "-q", "origin", "main:main"]);
    git(wt, &["fetch", "-q", "origin"]);
    bare
}

#[test]
fn the_default_branch_is_the_one_origin_head_names_else_master() {
    let (root, wt) = repo_with_worktree();
    assert_eq!(default_branch(&wt).unwrap(), "master", "no origin at all");
    with_origin(&root, &wt);
    // Newer git records origin/HEAD on fetch; delete it to see the fallback.
    git(&wt, &["remote", "set-head", "origin", "--delete"]);
    assert_eq!(default_branch(&wt).unwrap(), "master", "origin with no HEAD recorded");
    git(&wt, &["remote", "set-head", "origin", "main"]);
    assert_eq!(default_branch(&wt).unwrap(), "main");
}

#[test]
fn a_branch_name_is_taken_by_a_local_branch_or_a_worktree_and_refused_when_git_would_refuse_it() {
    let (_root, wt) = repo_with_worktree();
    assert_eq!(branch_use(&wt, "main").unwrap(), BranchUse::Taken);
    assert_eq!(branch_use(&wt, "feat").unwrap(), BranchUse::Taken);
    assert_eq!(branch_use(&wt, "feat/1109-tracer").unwrap(), BranchUse::Free);
    for bad in ["feat/a..b", "-b", "", "has space", "x.lock"] {
        assert_eq!(branch_use(&wt, bad).unwrap(), BranchUse::Invalid, "{bad:?}");
    }
}

#[test]
fn fetching_the_default_branch_moves_its_remote_tracking_branch() {
    let (root, wt) = repo_with_worktree();
    let bare = with_origin(&root, &wt);
    let other = root.join("other");
    git(&root, &["clone", "-q", "-b", "main", &bare.to_string_lossy(), &other.to_string_lossy()]);
    for (k, v) in [("user.name", "Other"), ("user.email", "other@example.invalid"), ("core.hooksPath", ".git/no-hooks"), ("commit.gpgSign", "false")] {
        git(&other, &["config", k, v]);
    }
    std::fs::write(other.join("new.txt"), "new\n").unwrap();
    git(&other, &["add", "new.txt"]);
    git(&other, &["commit", "-q", "-m", "new"]);
    git(&other, &["push", "-q", "origin", "main"]);
    let pushed = rev(&other, "HEAD");

    fetch_branch(&wt, "main").expect("the fetch runs");

    assert_eq!(rev(&wt, "origin/main"), pushed);
}

#[test]
fn a_fetch_with_no_origin_or_a_bad_branch_name_fails() {
    let (_root, wt) = repo_with_worktree();
    assert!(fetch_branch(&wt, "main").is_err(), "no origin");
    assert_eq!(fetch_branch(&wt, "-upload-pack=evil"), Err(GitError::InvalidRefName { name: "-upload-pack=evil".into() }));
}
