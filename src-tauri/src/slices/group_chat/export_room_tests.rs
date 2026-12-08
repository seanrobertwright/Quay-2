//! Exporting a room's plan and transcript as Markdown, through the room manager. Built over a
//! scripted fake seat runner, a fake clock, a fake working-tree check and a temporary folder, and
//! driven with the commands the tab sends. No test starts a real CLI, and no test opens a dialog:
//! the path a test exports to stands for the one the operator confirmed.

use std::path::Path;
use std::sync::mpsc::Receiver;
use std::sync::{Arc, OnceLock};

use crate::slices::group_chat::room::{RoomState, RoomStatus, RoomView, SetupInput};
use crate::slices::group_chat::store::STATE_FILE;
use crate::test_support::TempDir;

use crate::slices::group_chat::export::ExportKind;
use super::test_fakes::{FakeTree, NOW};
use super::test_support::{claude_seats, wait_for, watched_manager_over, Asked, Scripted, PROBLEM};
use super::RoomManager;

/// A draft under the six headings.
const DRAFT: &str = "## Problem\n\np\n\n## Agreed approach\n\nDRAFT-APPROACH\n\n## Rationale\n\nr\n\n## Work breakdown\n\n\
                     1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone";

/// Every seat proposes, the Synthesizer drafts and every Review agrees; before it answers, each run
/// does what `act` does with what it was asked and its place among the runs asked the same.
fn agreeing(act: impl Fn(Asked, usize) + Send + Sync + 'static) -> Arc<Scripted> {
    Scripted::new(move |what, n| {
        act(what, n);
        match what {
            Asked::Proposal => format!("PROPOSAL-{n}"),
            Asked::Synthesis(_) => DRAFT.to_string(),
            Asked::Review(_) => "Fine.\nVERDICT: AGREE".to_string(),
            Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
            Asked::Debate => unreachable!("this room runs no Debate"),
        }
    })
}

fn manager(storage: &Path, runner: Arc<Scripted>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager_over(storage, runner, Arc::new(|| NOW), Arc::new(FakeTree::default()))
}

/// A room in `project` that reached its Consensus gate, and its id.
fn gate_room(project: &Path, storage: &Path) -> (RoomManager, String, RoomView) {
    let (rooms, changes) = manager(storage, agreeing(|_, _| {}));
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    (rooms, id, view)
}

fn saved_state(storage: &Path, id: &str) -> RoomState {
    serde_json::from_slice(&std::fs::read(storage.join(id).join(STATE_FILE)).unwrap()).unwrap()
}

#[test]
fn export_plan_writes_the_gate_plan_and_the_facts_and_leaves_the_room_as_it_was() {
    let project = TempDir::new("gc-project");
    let elsewhere = TempDir::new("gc-elsewhere");
    let storage = TempDir::new("gc-storage");
    let (rooms, id, before) = gate_room(&project, &storage);
    let file = elsewhere.join("plan.md");

    let after = rooms.export_to(&id, ExportKind::Plan, &file).unwrap();

    let written = std::fs::read_to_string(&file).unwrap();
    assert!(written.starts_with("# Group chat plan\n"), "{written}");
    assert!(written.contains("- **Provenance:** Consensus\n"), "{written}");
    assert!(written.contains("- **Status:** At the gate\n"), "a plan exported at the gate says so: {written}");
    assert!(written.contains("## Agreed approach\n\nDRAFT-APPROACH"), "{written}");
    assert!(written.contains("## Facts\n\n- **Result:** Consensus\n"), "{written}");
    assert_eq!(after, before, "an export outside the room's folder changes nothing about the room");
    assert_eq!(rooms.room(&id).unwrap(), before);
    assert_eq!(saved_state(&storage, &id), before.state);
}

#[test]
fn export_transcript_writes_the_whole_room_and_leaves_it_as_it_was() {
    let project = TempDir::new("gc-project");
    let elsewhere = TempDir::new("gc-elsewhere");
    let storage = TempDir::new("gc-storage");
    let (rooms, id, before) = gate_room(&project, &storage);
    let file = elsewhere.join("transcript.md");

    rooms.export_to(&id, ExportKind::Transcript, &file).unwrap();

    let written = std::fs::read_to_string(&file).unwrap();
    assert!(written.starts_with("# Group chat transcript\n"), "{written}");
    assert!(written.contains(&format!("## Problem\n\n{PROBLEM}\n")), "{written}");
    // The seats run in parallel, so either proposal may be the first
    assert!(written.contains("PROPOSAL-0") && written.contains("PROPOSAL-1"), "{written}");
    assert!(written.contains("### Claude 1: Agree\n\nFine.\nVERDICT: AGREE"), "{written}");
    assert!(written.contains("## Spend\n"), "{written}");
    assert_eq!(rooms.room(&id).unwrap(), before);
}

#[test]
fn a_path_exported_into_the_rooms_folder_is_recorded_and_saved() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, id, before) = gate_room(&project, &storage);
    std::fs::create_dir_all(project.join("docs")).unwrap();

    let after = rooms.export_to(&id, ExportKind::Plan, &project.join("docs").join("plan.md")).unwrap();

    assert_eq!(after.state.exported_paths, ["docs/plan.md"]);
    assert_eq!(saved_state(&storage, &id).exported_paths, ["docs/plan.md"]);
    assert_eq!((after.state.status, &after.transcript), (before.state.status, &before.transcript));
}

#[test]
fn the_plan_of_a_room_with_no_draft_is_refused_and_nothing_is_written() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let shared: Arc<OnceLock<RoomManager>> = Arc::new(OnceLock::new());
    let pauser = shared.clone();
    let runner = agreeing(move |what, n| {
        if what == Asked::Proposal && n == 0 {
            let rooms = pauser.get().expect("the manager is set before the room starts");
            let id = rooms.rooms()[0].state.id.to_string();
            rooms.pause(&id).unwrap();
        }
    });
    let (rooms, changes) = manager(&storage, runner);
    assert!(shared.set(rooms.clone()).is_ok());
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.status == RoomStatus::Paused && v.state.turns.iter().all(|t| !t.state.is_open()));
    let file = project.join("plan.md");

    let error = rooms.export_to(&id, ExportKind::Plan, &file).unwrap_err();

    assert!(error.contains("no plan to export yet"), "{error}");
    assert!(!file.exists());
    assert!(rooms.room(&id).unwrap().state.exported_paths.is_empty());
    rooms.export_to(&id, ExportKind::Transcript, &file).unwrap();
    assert!(std::fs::read_to_string(&file).unwrap().contains("PROPOSAL-"));
}

#[test]
fn the_save_dialog_opens_in_the_rooms_folder_first_then_where_the_last_export_went() {
    let project = TempDir::new("gc-project");
    let elsewhere = TempDir::new("gc-elsewhere");
    let storage = TempDir::new("gc-storage");
    let (rooms, id, _) = gate_room(&project, &storage);

    let (folder, name) = rooms.export_target(&id, ExportKind::Plan, "2025-11-30").unwrap();
    assert_eq!(folder, project.to_path_buf());
    assert_eq!(name, "2025-11-30-why-is-the-build-slow.md");

    rooms.export_to(&id, ExportKind::Transcript, &elsewhere.join("t.md")).unwrap();
    assert_eq!(rooms.export_target(&id, ExportKind::Transcript, "2025-11-30").unwrap().0, elsewhere.to_path_buf());
}

#[test]
fn export_transcript_suggests_its_own_name_so_it_never_offers_to_replace_the_exported_plan() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, id, _) = gate_room(&project, &storage);

    let (_, plan) = rooms.export_target(&id, ExportKind::Plan, "2025-11-30").unwrap();
    let (_, transcript) = rooms.export_target(&id, ExportKind::Transcript, "2025-11-30").unwrap();

    assert_eq!(plan, "2025-11-30-why-is-the-build-slow.md");
    assert_eq!(transcript, "2025-11-30-why-is-the-build-slow-transcript.md");
}

#[test]
fn the_suggested_name_starts_with_the_day_the_tab_says_it_is_where_the_operator_is() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, id, _) = gate_room(&project, &storage);

    // The fake clock is on 30 November in UTC; west of UTC the operator's evening is still the 29th.
    let (_, plan) = rooms.export_target(&id, ExportKind::Plan, "2025-11-29").unwrap();
    let (_, transcript) = rooms.export_target(&id, ExportKind::Transcript, "2025-11-29").unwrap();

    assert_eq!(plan, "2025-11-29-why-is-the-build-slow.md");
    assert_eq!(transcript, "2025-11-29-why-is-the-build-slow-transcript.md");
}

#[test]
fn a_day_from_the_tab_that_isnt_a_date_is_refused_and_says_so() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, id, _) = gate_room(&project, &storage);

    for bad in ["", "tomorrow", "2025-02-30", "2025-11-29T20:00", "../../2025-11-29", "29/11/2025"] {
        let refused = rooms.export_target(&id, ExportKind::Plan, bad).unwrap_err();
        assert!(refused.contains("isn't a date"), "{bad:?}: {refused}");
    }
}

#[test]
fn quay_writes_the_markdown_transcript_into_the_rooms_own_storage_folder() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, id, before) = gate_room(&project, &storage);

    let path = rooms.write_transcript_file(&id).unwrap();

    assert_eq!(path, storage.join(&id).join("transcript.md"));
    assert!(std::fs::read_to_string(&path).unwrap().starts_with("# Group chat transcript\n"));
    assert_eq!(rooms.room(&id).unwrap(), before);
    assert!(std::fs::read_dir(&*project).unwrap().next().is_none(), "nothing is written into the project");
}

#[test]
fn an_export_names_a_room_by_an_id_quay_made() {
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes) = manager(&storage, agreeing(|_, _| {}));
    for bad in ["../x", "", "0193D1F2-7A6B-4C8D-9E0F-1A2B3C4D5E6F"] {
        assert!(rooms.export_to(bad, ExportKind::Plan, &storage.join("x.md")).is_err());
        assert!(rooms.write_transcript_file(bad).is_err());
        assert!(rooms.export_target(bad, ExportKind::Plan, "2025-11-30").is_err());
    }
    assert!(!storage.join("x.md").exists());
}

fn own_name(prompt: &str) -> &str {
    let at = prompt.find("your name is ").expect("a prompt names its seat") + "your name is ".len();
    let rest = &prompt[at..];
    &rest[..rest.find(['.', ',']).unwrap()]
}

fn first_addressable(prompt: &str) -> &str {
    let at = prompt.find("and no other: ").expect("a Debate prompt lists addressable seats") + "and no other: ".len();
    let rest = &prompt[at..];
    let end = [rest.find(','), rest.find(" and "), rest.find('.')].into_iter().flatten().min().unwrap();
    &rest[..end]
}

#[test]
fn export_transcript_of_a_debate_room_carries_the_debate_replies_and_synthesis_1_outcome() {
    let project = TempDir::new("gc-project");
    let elsewhere = TempDir::new("gc-elsewhere");
    let storage = TempDir::new("gc-storage");
    let outcome = "Changed the draft:\n- Added timeout (Claude 1)\nStill unresolved:\n- None";
    let runner = Scripted::reading(move |what, n, prompt| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Debate => format!("## To {}\n\n- Objection: OBJECTION-FROM-{}.", first_addressable(prompt), own_name(prompt)),
        Asked::Synthesis(1) => format!("{DRAFT}\n\n## Open disagreements\n\n- Cache TTL?\n\n## Debate outcome\n\n{outcome}"),
        Asked::Synthesis(_) => DRAFT.to_string(),
        Asked::Review(_) => "Fine.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner);
    let setup = SetupInput { debate: true, round_cap: Some(serde_json::json!(1)), ..claude_seats(2) };
    let id = rooms.start(project.to_str().unwrap(), &setup).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    let file = elsewhere.join("debate-transcript.md");

    rooms.export_to(&id, ExportKind::Transcript, &file).unwrap();

    let written = std::fs::read_to_string(&file).unwrap();
    assert!(written.contains("## Debate\n\n"), "{written}");
    assert!(written.contains("### Claude 1\n\nto Claude 2\n\n## To Claude 2\n\n- Objection: OBJECTION-FROM-Claude 1."), "{written}");
    assert!(written.contains("### Claude 2\n\nto Claude 1\n\n## To Claude 1\n\n- Objection: OBJECTION-FROM-Claude 2."), "{written}");
    let dis_at = written.find("#### Open disagreements\n\n- Cache TTL?").unwrap();
    let out_at = written.find(&format!("#### Debate outcome\n\n{outcome}")).expect(&written);
    assert!(dis_at < out_at, "{written}");
    assert!(!written.contains("No Debate reply from"), "{written}");
}

#[test]
fn export_transcript_of_a_debate_room_with_a_silent_seat_names_it_under_debate_outcome() {
    let project = TempDir::new("gc-project");
    let elsewhere = TempDir::new("gc-elsewhere");
    let storage = TempDir::new("gc-storage");
    let outcome = "Changed the draft:\n- None\nStill unresolved:\n- Too slow (Claude 2)";
    // Claude 1 breaks the Debate heading rule twice and sits out; Claude 2 and Claude 3 answer
    let runner = Scripted::reading(move |what, n, prompt| match what {
        Asked::Proposal if prompt.starts_with("Quay couldn't read") => "No heading.".to_string(),
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Debate if own_name(prompt) == "Claude 1" => "No heading.".to_string(),
        Asked::Debate => format!("## To {}\n\n- Objection: OBJECTION-FROM-{}.", first_addressable(prompt), own_name(prompt)),
        Asked::Synthesis(1) => format!("{DRAFT}\n\n## Open disagreements\n\nNone\n\n## Debate outcome\n\n{outcome}"),
        Asked::Synthesis(_) => DRAFT.to_string(),
        Asked::Review(_) => "Fine.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner);
    let setup = SetupInput { debate: true, round_cap: Some(serde_json::json!(1)), ..claude_seats(3) };
    let id = rooms.start(project.to_str().unwrap(), &setup).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    let file = elsewhere.join("silent-debate-transcript.md");

    rooms.export_to(&id, ExportKind::Transcript, &file).unwrap();

    let written = std::fs::read_to_string(&file).unwrap();
    assert!(written.contains("## Debate\n\n"), "{written}");
    assert!(written.contains(&format!("#### Debate outcome\n\n{outcome}\n\nNo Debate reply from Claude 1.")), "{written}");
}

#[test]
fn export_transcript_of_a_room_without_debate_has_no_debate_section_or_outcome() {
    let project = TempDir::new("gc-project");
    let elsewhere = TempDir::new("gc-elsewhere");
    let storage = TempDir::new("gc-storage");
    let (rooms, id, _) = gate_room(&project, &storage);
    let file = elsewhere.join("plain-transcript.md");

    rooms.export_to(&id, ExportKind::Transcript, &file).unwrap();

    let written = std::fs::read_to_string(&file).unwrap();
    assert!(!written.contains("## Debate"), "{written}");
    assert!(!written.contains("#### Debate outcome"), "{written}");
    assert!(!written.contains("No Debate reply"), "{written}");
}
