//! Live updates for the Files section's expanded folders (#1316), against throwaway folders and
//! repositories built with the system git: what changes on disk becomes debounced
//! "folder changed" events, and what may not be watched is refused or reported.

use std::path::Path;
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;

use super::watch::{FolderChanged, FolderWatches, WatchOutcome, MAX_WATCHED_PER_ROOT};
use crate::test_support::TempDir;

/// Longer than the 300 ms debounce plus a loaded machine's slack.
const SETTLE: Duration = Duration::from_millis(1500);

fn git(dir: &Path, args: &[&str]) {
    let out = crate::spawn::hidden_command("git").current_dir(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

fn root_of(dir: &Path) -> String {
    dir.to_string_lossy().into_owned()
}

/// Watches whose "folder changed" events land in the returned receiver.
fn watches() -> (FolderWatches, Receiver<FolderChanged>) {
    let watches = FolderWatches::default();
    let (tx, rx) = channel();
    watches.on_folder_changed(move |change| {
        let _ = tx.send(change);
    });
    (watches, rx)
}

/// Every event that arrives within `SETTLE` of the last one.
fn settle(rx: &Receiver<FolderChanged>) -> Vec<FolderChanged> {
    let mut out = Vec::new();
    while let Ok(change) = rx.recv_timeout(SETTLE) {
        out.push(change);
    }
    out
}

#[test]
fn a_file_created_in_a_watched_folder_gives_one_debounced_event_naming_the_folder() {
    let dir = TempDir::new("files-watch");
    std::fs::create_dir_all(dir.join("src")).unwrap();
    let root = root_of(&dir);
    let (watches, rx) = watches();
    assert_eq!(watches.watch(std::slice::from_ref(&root), &root, "src").unwrap(), WatchOutcome::Live);
    std::thread::sleep(Duration::from_millis(100));

    std::fs::write(dir.join("src/new.rs"), "fn main() {}\n").unwrap();
    std::fs::write(dir.join("src/new.rs"), "fn main() { }\n").unwrap();
    std::fs::write(dir.join("src/other.rs"), "x").unwrap();

    assert_eq!(settle(&rx), vec![FolderChanged { root: root.clone(), path: "src".into() }]);
}

#[test]
fn a_folder_git_ignores_and_a_folder_inside_it_are_listed_but_never_watched() {
    let dir = TempDir::new("files-watch-ignored");
    std::fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
    std::fs::create_dir_all(dir.join("src")).unwrap();
    git(&dir, &["init", "-q"]);
    std::fs::write(dir.join(".gitignore"), "node_modules/\n").unwrap();
    let root = root_of(&dir);
    let (watches, rx) = watches();

    assert_eq!(watches.watch(std::slice::from_ref(&root), &root, "node_modules").unwrap(), WatchOutcome::Ignored);
    assert_eq!(watches.watch(std::slice::from_ref(&root), &root, "node_modules/pkg").unwrap(), WatchOutcome::Ignored);
    assert_eq!(watches.watch(std::slice::from_ref(&root), &root, "src").unwrap(), WatchOutcome::Live);
    std::thread::sleep(Duration::from_millis(100));
    std::fs::write(dir.join("node_modules/added.js"), "x").unwrap();
    std::fs::write(dir.join("node_modules/pkg/added.js"), "x").unwrap();

    assert_eq!(settle(&rx), vec![], "an ignored folder sends no events");
}

#[test]
fn past_the_limit_a_folder_is_reported_over_it_and_unwatching_one_makes_room() {
    let dir = TempDir::new("files-watch-limit");
    for i in 0..=MAX_WATCHED_PER_ROOT {
        std::fs::create_dir_all(dir.join(format!("d{i}"))).unwrap();
    }
    let root = root_of(&dir);
    let (watches, rx) = watches();
    for i in 0..MAX_WATCHED_PER_ROOT {
        assert_eq!(watches.watch(std::slice::from_ref(&root), &root, &format!("d{i}")).unwrap(), WatchOutcome::Live, "d{i}");
    }
    let last = format!("d{MAX_WATCHED_PER_ROOT}");
    assert_eq!(watches.watch(std::slice::from_ref(&root), &root, &last).unwrap(), WatchOutcome::OverLimit);
    assert_eq!(watches.watch(std::slice::from_ref(&root), &root, "d0").unwrap(), WatchOutcome::Live, "a folder already watched stays live");
    std::thread::sleep(Duration::from_millis(100));
    std::fs::write(dir.join(&last).join("a.txt"), "x").unwrap();
    assert_eq!(settle(&rx), vec![], "a folder over the limit sends no events");

    watches.unwatch(&root, "d0").unwrap();
    assert_eq!(watches.watch(std::slice::from_ref(&root), &root, &last).unwrap(), WatchOutcome::Live);
}

#[test]
fn an_unwatched_folder_sends_no_more_events() {
    let dir = TempDir::new("files-watch-unwatch");
    std::fs::create_dir_all(dir.join("src")).unwrap();
    let root = root_of(&dir);
    let (watches, rx) = watches();
    assert_eq!(watches.watch(std::slice::from_ref(&root), &root, "").unwrap(), WatchOutcome::Live);
    assert_eq!(watches.watch(std::slice::from_ref(&root), &root, "src").unwrap(), WatchOutcome::Live);
    watches.unwatch(&root, "src").unwrap();
    std::thread::sleep(Duration::from_millis(100));
    std::fs::write(dir.join("src/a.txt"), "x").unwrap();
    std::fs::write(dir.join("top.txt"), "x").unwrap();
    assert_eq!(settle(&rx), vec![FolderChanged { root: root.clone(), path: "".into() }], "only the root still sends");
}

#[test]
fn a_rename_and_a_delete_change_the_folder_but_writing_a_file_does_not() {
    let dir = TempDir::new("files-watch-kinds");
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::write(dir.join("src/a.txt"), "x").unwrap();
    std::fs::write(dir.join("src/b.txt"), "x").unwrap();
    let root = root_of(&dir);
    let (watches, rx) = watches();
    assert_eq!(watches.watch(std::slice::from_ref(&root), &root, "src").unwrap(), WatchOutcome::Live);
    std::thread::sleep(Duration::from_millis(100));

    std::fs::write(dir.join("src/a.txt"), "changed").unwrap();
    assert_eq!(settle(&rx), vec![], "a file's contents aren't listed");
    std::fs::rename(dir.join("src/a.txt"), dir.join("src/c.txt")).unwrap();
    assert_eq!(settle(&rx), vec![FolderChanged { root: root.clone(), path: "src".into() }]);
    std::fs::remove_file(dir.join("src/b.txt")).unwrap();
    assert_eq!(settle(&rx), vec![FolderChanged { root: root.clone(), path: "src".into() }]);
}

#[test]
fn a_watch_is_refused_where_a_listing_is() {
    let dir = TempDir::new("files-watch-refused");
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::create_dir_all(dir.join(".git")).unwrap();
    let other = TempDir::new("files-watch-other");
    let root = root_of(&dir);
    let (watches, _rx) = watches();
    let err = watches.watch(std::slice::from_ref(&root), &root_of(&other), "").unwrap_err();
    assert!(err.contains("not a project"), "{err}");
    for path in ["..", "src/..", "/src", "C:\\", ".git", "missing"] {
        assert!(watches.watch(std::slice::from_ref(&root), &root, path).is_err(), "{path:?} was watched");
    }
    assert!(watches.unwatch(&root, "..").is_err(), "unwatch parses its path too");
}
