//! Rooms and folders, through the room manager: built over a scripted fake seat runner, a fake
//! clock, a fake working-tree check and a temporary folder, and driven with the commands the tab
//! sends. No test starts a real CLI.

use std::sync::Arc;

use crate::slices::group_chat::room::{RoomStatus, RoomView};
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{claude_seats, wait_for, watched_manager, Scripted};

/// A runner whose runs never answer while the test runs, so a room it seats stays Running.
fn silent() -> Arc<Scripted> {
    Scripted::new(|_, _| {
        std::thread::sleep(std::time::Duration::from_secs(30));
        String::new()
    })
}

fn at_the_gate() -> Arc<Scripted> {
    use super::test_support::Asked;
    Scripted::new(|asked, _| match asked {
        Asked::Proposal => "A PROPOSAL.".to_string(),
        Asked::Synthesis(_) => "## Problem\n\np\n\n## Agreed approach\n\nDRAFT\n\n## Rationale\n\nr\n\n## Work breakdown\n\n\
                                1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
                                ## Open disagreements\n\n- none"
            .to_string(),
        Asked::Review(_) => "Fine.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone".to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    })
}

fn path(dir: &TempDir) -> String {
    dir.to_str().unwrap().to_string()
}

#[test]
fn a_second_room_in_a_folder_with_a_live_room_is_refused() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes) = watched_manager(&storage, silent(), Arc::new(|| NOW));
    let first = rooms.start(&path(&project), &claude_seats(2)).unwrap();

    let refused = rooms.start(&path(&project), &claude_seats(2)).unwrap_err();

    assert!(refused.contains("already has a live Group chat"), "{refused}");
    assert_eq!(rooms.rooms().len(), 1, "no second room was made");
    assert_eq!(rooms.live_room_in(&path(&project)).map(|r| r.state.id), Some(first.state.id));
}

#[test]
fn a_room_in_a_worktree_of_the_same_project_is_allowed_and_its_seats_run_there() {
    let project = TempDir::new("gc-project");
    let worktree = project.join(".wt").join("fix");
    std::fs::create_dir_all(&worktree).unwrap();
    let storage = TempDir::new("gc-storage");
    let runner = silent();
    let (rooms, _changes) = watched_manager(&storage, runner.clone(), Arc::new(|| NOW));
    rooms.start(&path(&project), &claude_seats(2)).unwrap();

    let in_worktree = rooms.start(worktree.to_str().unwrap(), &claude_seats(2)).unwrap();

    assert_eq!(in_worktree.state.folder, worktree.to_str().unwrap(), "the room keeps the folder it was started in");
    assert_eq!(rooms.rooms().len(), 2);
    for _ in 0..500 {
        if runner.runs().len() == 4 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let folders: Vec<_> = runner.runs().into_iter().map(|(_, request, _)| request.folder).collect();
    assert_eq!(folders.iter().filter(|f| **f == worktree).count(), 2, "the worktree room's seats run in the worktree");
    assert_eq!(folders.iter().filter(|f| f.as_path() == project.as_ref() as &std::path::Path).count(), 2);
}

#[test]
fn another_spelling_of_the_same_folder_is_the_same_folder() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes) = watched_manager(&storage, silent(), Arc::new(|| NOW));
    rooms.start(&path(&project), &claude_seats(2)).unwrap();

    let spelled = format!("{}/", path(&project).replace('\\', "/"));
    assert!(rooms.start(&spelled, &claude_seats(2)).unwrap_err().contains("already has a live Group chat"));
}

#[test]
fn a_room_that_is_over_does_not_count() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = watched_manager(&storage, at_the_gate(), Arc::new(|| NOW));
    let first = rooms.start(&path(&project), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    assert!(rooms.start(&path(&project), &claude_seats(2)).is_err(), "a room at the gate is live");

    rooms.discard(&first).unwrap();
    assert!(rooms.live_room_in(&path(&project)).is_none());
    let second = rooms.start(&path(&project), &claude_seats(2)).unwrap();
    assert_ne!(second.state.id.to_string(), first);
}

#[test]
fn two_starts_at_once_in_one_folder_make_one_room() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes) = watched_manager(&storage, silent(), Arc::new(|| NOW));
    let folder = path(&project);
    let starts: Vec<_> = (0..8)
        .map(|_| {
            let (rooms, folder) = (rooms.clone(), folder.clone());
            std::thread::spawn(move || rooms.start(&folder, &claude_seats(2)).is_ok())
        })
        .collect();
    let started = starts.into_iter().map(|s| s.join().unwrap()).filter(|ok| *ok).count();
    assert_eq!(started, 1);
    assert_eq!(rooms.rooms().len(), 1);
}

fn ended(view: &RoomView) -> bool {
    view.state.status == RoomStatus::Stopped
}

#[test]
fn removing_a_project_stops_its_live_rooms_and_those_of_its_worktrees_and_keeps_their_records() {
    let project = TempDir::new("gc-project");
    let worktree = TempDir::new("gc-worktree");
    let other = TempDir::new("gc-other");
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = watched_manager(&storage, silent(), Arc::new(|| NOW));
    let running = rooms.start(&path(&project), &claude_seats(2)).unwrap().state.id;
    let paused = rooms.start(&path(&worktree), &claude_seats(2)).unwrap().state.id;
    rooms.pause(&paused.to_string()).unwrap();
    let elsewhere = rooms.start(&path(&other), &claude_seats(2)).unwrap().state.id;

    let stopped = rooms.stop_rooms_in(&[path(&project), path(&worktree)]).unwrap();

    let mut ids: Vec<_> = stopped.iter().map(|r| r.state.id).collect();
    ids.sort_by_key(|id| id.to_string());
    let mut expected = vec![running, paused];
    expected.sort_by_key(|id| id.to_string());
    assert_eq!(ids, expected);
    assert!(stopped.iter().all(ended), "it returns once each room shows Stopped");
    assert_eq!(rooms.room(&elsewhere.to_string()).unwrap().state.status, RoomStatus::Running);
    for id in [running, paused] {
        let saved: serde_json::Value =
            serde_json::from_slice(&std::fs::read(storage.join(id.to_string()).join("state.json")).unwrap()).unwrap();
        assert_eq!(saved["status"], "stopped", "the record is kept, as Stopped");
    }
    assert!(rooms.live_room_in(&path(&project)).is_none());
    drop(changes);
}

#[test]
fn removing_a_worktree_stops_its_room_at_the_gate_and_leaves_the_project_room() {
    let project = TempDir::new("gc-project");
    let worktree = project.join(".wt").join("fix");
    std::fs::create_dir_all(&worktree).unwrap();
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = watched_manager(&storage, at_the_gate(), Arc::new(|| NOW));
    let at_gate = rooms.start(worktree.to_str().unwrap(), &claude_seats(2)).unwrap().state.id;
    wait_for(&changes, |v| v.state.id == at_gate && v.state.status == RoomStatus::AtTheGate);
    let in_project = rooms.start(&path(&project), &claude_seats(2)).unwrap().state.id;
    wait_for(&changes, |v| v.state.id == in_project && v.state.status == RoomStatus::AtTheGate);

    let stopped = rooms.stop_rooms_in(&[worktree.to_str().unwrap().to_string()]).unwrap();

    assert_eq!(stopped.iter().map(|r| r.state.id).collect::<Vec<_>>(), [at_gate]);
    assert_eq!(stopped[0].state.status, RoomStatus::Stopped);
    assert!(stopped[0].state.gate.is_some(), "the record keeps its gate plan");
    assert_eq!(rooms.room(&in_project.to_string()).unwrap().state.status, RoomStatus::AtTheGate);
}

#[test]
fn a_blank_folder_to_stop_rooms_in_is_refused() {
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes) = watched_manager(&storage, silent(), Arc::new(|| NOW));
    assert!(rooms.stop_rooms_in(&["  ".to_string()]).is_err());
}

#[test]
fn a_room_already_stopping_is_waited_for_and_is_not_an_error() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes) = watched_manager(&storage, silent(), Arc::new(|| NOW));
    let id = rooms.start(&path(&project), &claude_seats(2)).unwrap().state.id;
    rooms.stop(&id.to_string()).unwrap();

    let stopped = rooms.stop_rooms_in(&[path(&project)]).unwrap();

    assert_eq!(stopped.iter().map(|r| r.state.id).collect::<Vec<_>>(), [id]);
    assert!(stopped.iter().all(ended));
}
