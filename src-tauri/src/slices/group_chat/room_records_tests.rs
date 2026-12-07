//! Room records, through the room manager: what every ending leaves, Delete record and pruning.
//! Built over a scripted fake seat runner, a fake clock, a working tree that is always clean and a
//! temporary folder, and driven with the commands the tab sends. No test starts a real CLI. Seat
//! runs start in parallel, so no test assumes which seat's run starts first.

use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;

use crate::slices::group_chat::room::{RoomId, RoomStatus, RoomView};
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{claude_seats, wait_for, watched_manager, Asked, Scripted};
use super::room_records::ROOM_RECORDS_LISTED;
use super::RoomManager;

const DAY: i64 = 24 * 60 * 60 * 1_000;

/// A draft under the six headings.
const DRAFT: &str = "## Problem\n\np\n\n## Agreed approach\n\nCache the index.\n\n## Rationale\n\nr\n\n\
     ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
     ## Open disagreements\n\n- none";

/// Every seat proposes, the Synthesizer drafts, and every Review agrees: a room reaches its
/// Consensus gate after one round.
fn agreeing() -> Arc<Scripted> {
    Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(_) => DRAFT.to_string(),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    })
}

fn manager(storage: &Path, clock: Arc<AtomicI64>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager(storage, agreeing(), Arc::new(move || clock.load(Ordering::SeqCst)))
}

fn at_the_gate(view: &RoomView) -> bool {
    view.state.status == RoomStatus::AtTheGate
}

/// Starts a room in `project` and waits for it to reach its gate.
fn room_at_the_gate(rooms: &RoomManager, changes: &Receiver<RoomView>, project: &TempDir) -> String {
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(changes, |v| v.state.id.to_string() == id && at_the_gate(v));
    id
}

fn ids(rooms: &RoomManager) -> Vec<String> {
    rooms.rooms().iter().map(|r| r.state.id.to_string()).collect()
}

#[test]
fn criterion_17_a_record_older_than_90_days_is_pruned_and_a_live_room_of_any_age_is_not() {
    let (ended_in, live_in) = (TempDir::new("gc-project"), TempDir::new("gc-project"));
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    let (record, live) = {
        let (rooms, changes) = manager(&storage, clock.clone());
        let record = room_at_the_gate(&rooms, &changes, &ended_in);
        let live = room_at_the_gate(&rooms, &changes, &live_in);
        rooms.discard(&record).unwrap();
        (record, live)
    };

    // 90 days after the room ended, its record is still kept
    clock.store(NOW + 90 * DAY, Ordering::SeqCst);
    let (rooms, _changes) = manager(&storage, clock.clone());
    let mut kept = ids(&rooms);
    kept.sort();
    let mut both = vec![record.clone(), live.clone()];
    both.sort();
    assert_eq!(kept, both);
    drop(rooms);

    // Older than that, Quay prunes it at startup, and the live room stays whatever its age
    clock.store(NOW + 90 * DAY + 1, Ordering::SeqCst);
    let (rooms, _changes) = manager(&storage, clock.clone());
    assert_eq!(ids(&rooms), vec![live.clone()]);
    assert!(!storage.join(&record).exists(), "the record's folder is removed");
    assert!(storage.join(&live).join("state.json").is_file());

    clock.store(NOW + 1_000 * DAY, Ordering::SeqCst);
    assert!(rooms.prune_room_records().is_empty(), "a live room of any age is not pruned");
    assert_eq!(ids(&rooms), vec![live]);
}

#[test]
fn the_daily_prune_removes_a_record_once_it_is_older_than_90_days_and_reports_it_removed() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, clock.clone());
    let removed = Arc::new(std::sync::Mutex::new(Vec::<RoomId>::new()));
    let heard = removed.clone();
    rooms.on_removed(move |id| heard.lock().unwrap().push(*id));
    let record = room_at_the_gate(&rooms, &changes, &project);
    rooms.discard(&record).unwrap();

    clock.store(NOW + 30 * DAY, Ordering::SeqCst);
    assert!(rooms.prune_room_records().is_empty());
    clock.store(NOW + 91 * DAY, Ordering::SeqCst);
    let pruned: Vec<String> = rooms.prune_room_records().iter().map(ToString::to_string).collect();
    assert_eq!(pruned, vec![record.clone()]);
    assert!(rooms.rooms().is_empty());
    assert!(!storage.join(&record).exists());
    assert_eq!(removed.lock().unwrap().iter().map(ToString::to_string).collect::<Vec<_>>(), vec![record]);
}

#[test]
fn delete_room_record_removes_the_rooms_folder_reports_it_removed_and_leaves_the_other_rooms() {
    let (ended_in, live_in) = (TempDir::new("gc-project"), TempDir::new("gc-project"));
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, clock.clone());
    let removed = Arc::new(std::sync::Mutex::new(Vec::<RoomId>::new()));
    let heard = removed.clone();
    rooms.on_removed(move |id| heard.lock().unwrap().push(*id));
    let record = room_at_the_gate(&rooms, &changes, &ended_in);
    let live = room_at_the_gate(&rooms, &changes, &live_in);
    rooms.discard(&record).unwrap();

    rooms.delete_room_record(&record).unwrap();
    assert_eq!(ids(&rooms), vec![live.clone()]);
    assert!(!storage.join(&record).exists());
    assert!(storage.join(&live).join("state.json").is_file());
    assert_eq!(removed.lock().unwrap().iter().map(ToString::to_string).collect::<Vec<_>>(), vec![record.clone()]);
    assert!(rooms.delete_room_record(&record).unwrap_err().contains("isn't"), "a record is deleted once");
}

#[test]
fn delete_room_record_refuses_a_live_room_so_nothing_else_deletes_one() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, clock.clone());
    let live = room_at_the_gate(&rooms, &changes, &project);

    let refusal = rooms.delete_room_record(&live).unwrap_err();
    assert!(refusal.contains("live"), "{refusal}");
    assert_eq!(ids(&rooms), vec![live.clone()]);
    assert!(storage.join(&live).join("state.json").is_file());
}

#[test]
fn delete_room_record_refuses_an_id_quay_did_not_make() {
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes) = manager(&storage, Arc::new(AtomicI64::new(NOW)));
    std::fs::create_dir_all(storage.join("keep")).unwrap();
    for id in ["..", "keep", "../gc-storage", "0193D1F2-7A6B-4C8D-9E0F-1A2B3C4D5E6F"] {
        assert!(rooms.delete_room_record(id).is_err(), "{id}");
    }
    assert!(storage.join("keep").is_dir());
}

#[test]
fn a_room_that_cant_be_read_says_its_folder_when_it_can_and_delete_room_record_removes_it() {
    let storage = TempDir::new("gc-storage");
    let damaged = RoomId::new().to_string();
    let newer = RoomId::new().to_string();
    std::fs::create_dir_all(storage.join(&damaged)).unwrap();
    std::fs::write(storage.join(&damaged).join("state.json"), b"{ not json").unwrap();
    std::fs::create_dir_all(storage.join(&newer)).unwrap();
    let saved = serde_json::json!({ "version": 99, "id": newer, "folder": "E:/Projects/alpha" });
    std::fs::write(storage.join(&newer).join("state.json"), saved.to_string()).unwrap();

    let (rooms, _changes) = manager(&storage, Arc::new(AtomicI64::new(NOW)));
    let unreadable = rooms.unreadable_rooms();
    let folder_of = |id: &str| unreadable.iter().find(|r| r.id.to_string() == id).unwrap().project_folder.clone();
    assert_eq!(folder_of(&damaged), None);
    assert_eq!(folder_of(&newer).as_deref(), Some("E:/Projects/alpha"));

    rooms.delete_room_record(&damaged).unwrap();
    assert!(!storage.join(&damaged).exists());
    let left: Vec<String> = rooms.unreadable_rooms().iter().map(|r| r.id.to_string()).collect();
    assert_eq!(left, vec![newer.clone()]);

    // A room that can't be read is never pruned: it has no end to count from
    let clock = Arc::new(AtomicI64::new(NOW + 1_000 * DAY));
    let (rooms, _changes) = manager(&storage, clock);
    assert_eq!(rooms.unreadable_rooms().len(), 1);
    assert!(storage.join(&newer).is_dir());
}

#[test]
fn every_ending_leaves_the_same_record_which_a_restart_reads_back_as_it_was() {
    let (discarded_in, removed_in) = (TempDir::new("gc-project"), TempDir::new("gc-project"));
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    let ended: Vec<RoomView> = {
        let (rooms, changes) = manager(&storage, clock.clone());
        let discarded = room_at_the_gate(&rooms, &changes, &discarded_in);
        let removed = room_at_the_gate(&rooms, &changes, &removed_in);
        rooms.discard(&discarded).unwrap();
        // Removing a folder ends its room as Stopped, and keeps its record
        rooms.stop_rooms_in(&[removed_in.to_str().unwrap().to_string()]).unwrap();
        vec![rooms.room(&discarded).unwrap(), rooms.room(&removed).unwrap()]
    };

    let (rooms, _changes) = manager(&storage, clock);
    for before in ended {
        let id = before.state.id.to_string();
        let after = rooms.room(&id).unwrap();
        assert!(after.state.status.is_final(), "how the room ended: {:?}", after.state.status);
        assert_eq!(after.state.status, before.state.status);
        assert!(after.state.gate.as_ref().is_some_and(|gate| gate.plan.contains("Cache the index.")), "the latest plan");
        assert_eq!(after.state.gate, before.state.gate, "the plan and the facts");
        assert_eq!(after.transcript, before.transcript, "the transcript");
        let spend = |view: &RoomView| view.state.seats.iter().chain([&view.state.synthesizer]).map(|s| s.spend.clone()).collect::<Vec<_>>();
        assert!(spend(&after).iter().all(|s| s.input_tokens > 0), "each seat's spend");
        assert_eq!(spend(&after), spend(&before));
    }
}

#[test]
fn a_new_room_from_a_record_starts_new_cli_sessions_with_nothing_carried_over() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    let runner = agreeing();
    let clock_for = clock.clone();
    let (rooms, changes) = watched_manager(&storage, runner.clone(), Arc::new(move || clock_for.load(Ordering::SeqCst)));
    let record = room_at_the_gate(&rooms, &changes, &project);
    rooms.discard(&record).unwrap();
    let sessions: Vec<String> = rooms.room(&record).unwrap().state.seats.iter().filter_map(|s| s.session_id.clone()).collect();
    assert!(!sessions.is_empty());
    let earlier_runs = runner.runs().len();

    let again = room_at_the_gate(&rooms, &changes, &project);
    let view = rooms.room(&again).unwrap();
    assert_eq!(view.transcript.iter().filter(|e| matches!(e, crate::slices::group_chat::room::Entry::Reply { .. })).count(), 4, "two proposals and two reviews, none carried over");
    let proposals: Vec<_> = runner.runs()[earlier_runs..].iter().filter(|(asked, _, _)| *asked == Asked::Proposal).cloned().collect();
    assert_eq!(proposals.len(), 2);
    for (_, request, session) in proposals {
        assert_eq!(request.resume, None, "a first run resumes no session");
        assert!(!sessions.contains(&session), "a new session");
    }
}

/// Copies the room `from`'s folder in `storage` as a new room started at `created_at_ms`, and
/// returns the copy's id.
fn copy_room(storage: &Path, from: &str, created_at_ms: i64) -> String {
    let id = RoomId::new().to_string();
    let (source, copy) = (storage.join(from), storage.join(&id));
    std::fs::create_dir_all(&copy).unwrap();
    for file in std::fs::read_dir(&source).unwrap() {
        let file = file.unwrap();
        std::fs::copy(file.path(), copy.join(file.file_name())).unwrap();
    }
    let mut state: serde_json::Value = serde_json::from_slice(&std::fs::read(copy.join("state.json")).unwrap()).unwrap();
    state["id"] = serde_json::json!(id);
    state["createdAtMs"] = serde_json::json!(created_at_ms);
    std::fs::write(copy.join("state.json"), serde_json::to_vec(&state).unwrap()).unwrap();
    id
}

#[test]
fn the_section_loads_each_folders_newest_room_records_up_to_the_cap_and_every_live_room() {
    let (alpha, beta) = (TempDir::new("gc-project"), TempDir::new("gc-project"));
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    let (oldest, beta_record) = {
        let (rooms, changes) = manager(&storage, clock.clone());
        let oldest = room_at_the_gate(&rooms, &changes, &alpha);
        let beta_record = room_at_the_gate(&rooms, &changes, &beta);
        rooms.discard(&oldest).unwrap();
        rooms.discard(&beta_record).unwrap();
        (oldest, beta_record)
    };
    // One room record more in alpha than the section loads, all newer than `oldest`
    let copies: Vec<String> =
        (1..=ROOM_RECORDS_LISTED as i64).map(|n| copy_room(&storage, &oldest, NOW + n)).collect();

    let (rooms, changes) = manager(&storage, clock.clone());
    let live = room_at_the_gate(&rooms, &changes, &alpha);
    assert_eq!(rooms.rooms().len(), ROOM_RECORDS_LISTED + 3, "the manager keeps every room");

    let listed: Vec<String> = rooms.listed_rooms().iter().map(|r| r.state.id.to_string()).collect();
    assert_eq!(listed.len(), ROOM_RECORDS_LISTED + 2);
    assert!(!listed.contains(&oldest), "alpha's oldest room record is past the cap");
    assert!(copies.iter().all(|id| listed.contains(id)), "alpha's newest room records are loaded");
    assert!(listed.contains(&live), "a live room is always loaded");
    assert!(listed.contains(&beta_record), "each folder has its own cap");
    let mut after = String::new();
    let mut history = Vec::new();
    loop {
        let page = rooms.history_list(alpha.to_str().unwrap(), &after);
        if page.is_empty() { break; }
        assert!(page.len() <= 40);
        after = page.last().unwrap().id.clone();
        history.extend(page.into_iter().map(|c| c.id));
    }
    assert_eq!(history.len(), ROOM_RECORDS_LISTED + 2);
    assert!(history.contains(&format!("room:{oldest}")), "conversation history reaches records past the panel cap");
    let (_, transcript, _) = rooms.history_page(&oldest, None).unwrap();
    assert!(transcript.iter().any(|e| e.speaker == "Operator"));
    assert!(transcript.iter().any(|e| e.speaker == "Moderator"));
    assert!(transcript.iter().any(|e| e.speaker == "Synthesizer"));
}
