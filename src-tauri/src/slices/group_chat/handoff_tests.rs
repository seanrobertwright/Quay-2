//! Handoff to one terminal, through the room manager: Approve and start work's default target.
//! Built over a scripted fake seat runner, a fake clock, a clean fake working tree and a temporary
//! folder, and driven with the commands the tab sends. The terminal launch is the command's own
//! argument, a recorder here, so no test opens a terminal or starts a real CLI.

use std::path::Path;
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::slices::group_chat::adapters::Cli;
use crate::slices::group_chat::gate_plan::{PlanChoice, PICK_FIRST};
use crate::slices::group_chat::room::{HandoffTarget, RoomStatus, RoomView, SeatInput, SetupInput, SYNTHESIZER_ID};
use crate::slices::group_chat::store::{STATE_FILE, TRANSCRIPT_MARKDOWN_FILE};
use crate::slices::pty::models::PermissionMode;
use crate::test_support::TempDir;

use super::handoff::{interactive_resume_args, TerminalChoice, TerminalLaunch, BRIEF_FILE, MAX_PROMPT_ARG_CHARS, NO_LAUNCH_PROMPT};
use super::test_fakes::NOW;
use super::test_support::{claude_seats, wait_for, watched_manager, Asked, Scripted};
use super::RoomManager;

fn manager(storage: &Path, runner: Arc<Scripted>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager(storage, runner, Arc::new(|| NOW))
}

fn draft(round: u32) -> String {
    format!(
        "## Problem\n\nx\n\n## Agreed approach\n\nDRAFT-ROUND-{round}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
         ## Open disagreements\n\nNone"
    )
}

const SUMMARY: &str = "## Competing options\n\n### Option 1: Rebuild nightly\n\nRebuild once a day.\n\nBacked by: Claude 1";

fn agreeing() -> Arc<Scripted> {
    Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => SUMMARY.to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    })
}

/// A room whose first Review answer of each round objects, so it never agrees.
fn split() -> Arc<Scripted> {
    Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(round) if n % 2 == 0 => format!("OBJECTION-ROUND-{round}\nVERDICT: OBJECT"),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => SUMMARY.to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    })
}

fn at_gate(id: &str) -> impl Fn(&RoomView) -> bool + '_ {
    move |v| v.state.id.to_string() == id && v.state.status == RoomStatus::AtTheGate
}

/// A room of two Claude participants at its gate, and its id.
fn room_at_gate(storage: &Path, project: &Path, runner: Arc<Scripted>, setup: &SetupInput) -> (RoomManager, Receiver<RoomView>, String) {
    let (rooms, changes) = manager(storage, runner);
    let id = rooms.start(project.to_str().unwrap(), setup).unwrap().state.id.to_string();
    wait_for(&changes, at_gate(&id));
    (rooms, changes, id)
}

/// A terminal launcher that records each launch and answers with `answers`, one per launch in turn;
/// past the last it opens a terminal.
struct Launcher {
    launches: Mutex<Vec<TerminalLaunch>>,
    answers: Mutex<Vec<Result<String, String>>>,
}

impl Launcher {
    fn opening() -> Self {
        Launcher::answering(Vec::new())
    }

    fn answering(answers: Vec<Result<String, String>>) -> Self {
        Launcher { launches: Mutex::new(Vec::new()), answers: Mutex::new(answers) }
    }

    fn launch(&self, launch: &TerminalLaunch) -> Result<String, String> {
        let mut launches = self.launches.lock().unwrap();
        launches.push(launch.clone());
        let mut answers = self.answers.lock().unwrap();
        if answers.is_empty() {
            Ok(format!("term-{}", launches.len()))
        } else {
            answers.remove(0)
        }
    }

    fn launches(&self) -> Vec<TerminalLaunch> {
        self.launches.lock().unwrap().clone()
    }
}

fn synthesizer() -> TerminalChoice {
    TerminalChoice { seat_id: None, permission_mode: None }
}

#[test]
fn run_in_one_terminal_resumes_the_synthesizers_session_with_the_brief_and_hands_the_room_off() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = agreeing();
    let (rooms, _changes, id) = room_at_gate(&storage, &project, runner.clone(), &claude_seats(2));
    let at_gate = rooms.room(&id).unwrap();
    let session = at_gate.state.synthesizer.session_id.clone().expect("the Synthesizer ran");
    let plan = at_gate.state.gate.clone().unwrap().plan;
    let runs_before = runner.runs().len();
    let launcher = Launcher::opening();

    let view = rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap();

    let launches = launcher.launches();
    assert_eq!(launches.len(), 1, "one terminal");
    let launch = &launches[0];
    assert_eq!(launch.folder, project.to_str().unwrap());
    assert_eq!(launch.cli, Cli::Claude);
    assert_eq!(launch.resume_args, ["--resume", session.as_str()]);
    // Never Skip by default, and none of the deliberation's read-only flags
    assert_eq!(launch.permission_mode, PermissionMode::Normal);
    assert!(
        !launch
            .resume_args
            .iter()
            .any(|a| a.contains("plan")
                || a.starts_with("--permission-mode")
                || a == "--strict-mcp-config"
                || a == "--disable-slash-commands"
                || a == "--setting-sources"
                || a == "--disallowedTools"
                || a == "--append-system-prompt-file")
    );
    assert!(launch.prompt.contains("- **Provenance:** Consensus"), "{}", launch.prompt);
    assert!(launch.prompt.contains("Deliberation is over"), "{}", launch.prompt);
    assert!(launch.prompt.contains("Work through the Work breakdown below in order, and report when each task is done."), "{}", launch.prompt);
    assert!(launch.prompt.ends_with(&plan), "the gate plan, word for word, under the header:\n{}", launch.prompt);

    assert_eq!(view.state.status, RoomStatus::HandedOff);
    assert_eq!(view.state.status_since_ms, NOW);
    let handoff = view.state.handoff.clone().expect("the room records its handoff");
    assert_eq!(handoff.at_ms, NOW);
    let HandoffTarget::Terminal { terminal_id, seat_id, session_id, resumed, transcript_path } = handoff.target else { panic!("not handed to a terminal") };
    assert_eq!(terminal_id, "term-1");
    assert_eq!(seat_id, SYNTHESIZER_ID);
    assert_eq!(session_id.as_deref(), Some(session.as_str()));
    assert!(resumed);
    assert_eq!(transcript_path, None);

    // No seat runs again, and the room ends once
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(runner.runs().len(), runs_before);
    assert!(rooms.discard(&id).is_err());
    assert!(rooms.another_round(&id, "More.").is_err());
    assert!(rooms.resume(&id).is_err());
    assert!(rooms.stop(&id).is_err());
    assert!(rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).is_err());
    assert_eq!(launcher.launches().len(), 1, "a handed-off room opens no second terminal");
}

fn files_in(dir: &Path) -> usize {
    std::fs::read_dir(dir).unwrap().count()
}

#[test]
fn the_operator_can_pick_another_seats_session_and_choose_skip() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes, id) = room_at_gate(&storage, &project, agreeing(), &claude_seats(2));
    let seat_session = rooms.room(&id).unwrap().state.seats[1].session_id.clone().unwrap();
    let launcher = Launcher::opening();
    let choice = TerminalChoice { seat_id: Some("seat-2".to_string()), permission_mode: Some(PermissionMode::Skip) };

    let view = rooms.hand_off_to_terminal(&id, &choice, |l| launcher.launch(l)).unwrap();

    let launch = &launcher.launches()[0];
    assert_eq!(launch.seat_id, "seat-2");
    assert_eq!(launch.resume_args, ["--resume", seat_session.as_str()]);
    assert_eq!(launch.permission_mode, PermissionMode::Skip);
    assert!(launch.name.contains("Claude 2"), "{}", launch.name);
    let HandoffTarget::Terminal { seat_id, session_id, .. } = view.state.handoff.unwrap().target else { panic!("not handed to a terminal") };
    assert_eq!((seat_id.as_str(), session_id.as_deref()), ("seat-2", Some(seat_session.as_str())));
}

#[test]
fn a_failed_resume_launches_fresh_with_the_brief_and_the_transcript_written_into_the_rooms_own_folder() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes, id) = room_at_gate(&storage, &project, agreeing(), &claude_seats(2));
    let plan = rooms.room(&id).unwrap().state.gate.unwrap().plan;
    let files_before = files_in(&project);
    // The resume launch fails as a terminal does whose CLI rejects the session and exits inside
    // the resume grace (see `handoff_commands`)
    let launcher = Launcher::answering(vec![Err("No conversation found.".to_string())]);

    let view = rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap();

    let launches = launcher.launches();
    assert_eq!(launches.len(), 2, "the resume, then a fresh launch");
    assert!(!launches[0].resume_args.is_empty());
    let fresh = &launches[1];
    assert!(fresh.resume_args.is_empty(), "{:?}", fresh.resume_args);
    let transcript = storage.join(&id).join(TRANSCRIPT_MARKDOWN_FILE);
    assert!(transcript.is_file(), "the transcript is in the room's own storage folder");
    assert!(std::fs::read_to_string(&transcript).unwrap().starts_with("# Group chat transcript"));
    assert!(fresh.prompt.starts_with("# Approved plan from a Group chat"), "the brief comes first:\n{}", fresh.prompt);
    assert!(fresh.prompt.contains(&plan));
    assert!(fresh.prompt.contains("The deliberation's session was lost"), "{}", fresh.prompt);
    assert!(fresh.prompt.contains(&transcript.display().to_string()), "{}", fresh.prompt);
    assert_eq!(files_in(&project), files_before, "Quay writes nothing into the project");

    assert_eq!(view.state.status, RoomStatus::HandedOff);
    let HandoffTarget::Terminal { terminal_id, resumed, transcript_path, .. } = view.state.handoff.unwrap().target else { panic!("not handed to a terminal") };
    assert_eq!(terminal_id, "term-2");
    assert!(!resumed);
    assert_eq!(transcript_path, Some(transcript.display().to_string()));
}

#[test]
fn a_seat_with_no_session_launches_fresh_at_once() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let id = {
        let (rooms, _changes, id) = room_at_gate(&storage, &project, agreeing(), &claude_seats(2));
        drop(rooms);
        id
    };
    // The Synthesizer's session is gone from the saved state
    let state_file = storage.join(&id).join(STATE_FILE);
    let mut state: serde_json::Value = serde_json::from_slice(&std::fs::read(&state_file).unwrap()).unwrap();
    state["synthesizer"]["sessionId"] = serde_json::Value::Null;
    std::fs::write(&state_file, serde_json::to_vec(&state).unwrap()).unwrap();
    let (rooms, _changes) = manager(&storage, agreeing());
    let launcher = Launcher::opening();

    let view = rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap();

    let launches = launcher.launches();
    assert_eq!(launches.len(), 1);
    assert!(launches[0].resume_args.is_empty());
    assert!(launches[0].prompt.contains("The deliberation's session was lost"));
    let HandoffTarget::Terminal { resumed, session_id, .. } = view.state.handoff.unwrap().target else { panic!("not handed to a terminal") };
    assert!(!resumed);
    assert_eq!(session_id, None);
}

#[test]
fn when_no_launch_opens_a_terminal_the_room_stays_at_its_gate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes, id) = room_at_gate(&storage, &project, agreeing(), &claude_seats(2));
    let not_installed = || Err("claude isn't installed.".to_string());
    let launcher = Launcher::answering(vec![not_installed(), not_installed()]);

    let error = rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap_err();

    assert!(error.contains("claude isn't installed."), "{error}");
    let view = rooms.room(&id).unwrap();
    assert_eq!(view.state.status, RoomStatus::AtTheGate);
    assert_eq!(view.state.handoff, None);
    // The operator can try again
    rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap();
}

#[test]
fn at_a_no_consensus_gate_handoff_waits_for_the_pick_and_the_brief_names_the_option_and_the_open_objections() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let setup = SetupInput { round_cap: Some(serde_json::json!(1)), ..claude_seats(2) };
    let (rooms, _changes, id) = room_at_gate(&storage, &project, split(), &setup);
    let launcher = Launcher::opening();

    let error = rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap_err();
    assert_eq!(error, PICK_FIRST);
    assert!(launcher.launches().is_empty(), "no terminal before the pick");

    rooms.choose_plan(&id, PlanChoice::Option { number: 1 }).unwrap();
    rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap();

    let prompt = &launcher.launches()[0].prompt;
    assert!(prompt.contains("- **Provenance:** Chosen at a No-consensus gate: option 1"), "{prompt}");
    assert!(prompt.contains("## Open objections"), "{prompt}");
    assert!(prompt.contains("OBJECTION-ROUND-1"), "the objection word for word:\n{prompt}");
    assert!(prompt.contains("**Option 1: Rebuild nightly**\n\nRebuild once a day."), "{prompt}");
}

#[test]
fn a_plan_approved_as_edited_is_handed_off_with_that_provenance() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes, id) = room_at_gate(&storage, &project, agreeing(), &claude_seats(2));
    let edited = rooms.room(&id).unwrap().state.gate.unwrap().plan.replace("DRAFT-ROUND-1", "EDITED-BY-HAND");
    rooms.save_plan_edit(&id, &edited).unwrap();
    rooms.approve_edit(&id).unwrap();
    let launcher = Launcher::opening();

    rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap();

    let prompt = &launcher.launches()[0].prompt;
    assert!(prompt.contains("- **Provenance:** Approved as edited by the operator"), "{prompt}");
    assert!(prompt.contains("EDITED-BY-HAND") && !prompt.contains("DRAFT-ROUND-1"), "{prompt}");
}

#[test]
fn a_seat_on_antigravity_cant_take_the_handoff() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let setup = SetupInput { synthesizer: Some(SeatInput { cli: "antigravity".into(), ..Default::default() }), ..claude_seats(2) };
    let (rooms, _changes, id) = room_at_gate(&storage, &project, agreeing(), &setup);
    let launcher = Launcher::opening();

    let error = rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap_err();

    assert_eq!(error, NO_LAUNCH_PROMPT);
    assert!(launcher.launches().is_empty());
    assert_eq!(rooms.room(&id).unwrap().state.status, RoomStatus::AtTheGate);
    // A participant on Claude can
    let choice = TerminalChoice { seat_id: Some("seat-1".to_string()), permission_mode: None };
    rooms.hand_off_to_terminal(&id, &choice, |l| launcher.launch(l)).unwrap();
}

#[test]
fn a_brief_too_long_for_the_command_line_is_written_into_the_rooms_folder_and_the_prompt_names_it() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let long = "word ".repeat(MAX_PROMPT_ARG_CHARS / 4);
    let runner = Scripted::new(move |what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round).replace("DRAFT-ROUND-1", &long),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => SUMMARY.to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    });
    let (rooms, _changes, id) = room_at_gate(&storage, &project, runner, &claude_seats(2));
    let plan = rooms.room(&id).unwrap().state.gate.unwrap().plan;
    let launcher = Launcher::opening();

    rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap();

    let prompt = &launcher.launches()[0].prompt;
    let file = storage.join(&id).join(BRIEF_FILE);
    assert!(prompt.chars().count() <= MAX_PROMPT_ARG_CHARS);
    assert!(prompt.contains(&file.display().to_string()), "{prompt}");
    let written = std::fs::read_to_string(&file).unwrap();
    assert!(written.contains("- **Provenance:** Consensus") && written.ends_with(&plan));
}

#[test]
fn session_history_leaves_out_seat_sessions_but_not_the_one_a_terminal_resumed() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes, id) = room_at_gate(&storage, &project, agreeing(), &claude_seats(2));
    let state = rooms.room(&id).unwrap().state;
    let participants: Vec<String> = state.seats.iter().map(|s| s.session_id.clone().unwrap()).collect();
    let synthesizer_session = state.synthesizer.session_id.clone().unwrap();
    let hidden = rooms.seat_session_ids();
    assert!(participants.iter().all(|s| hidden.contains(s)));
    assert!(hidden.contains(&synthesizer_session));

    let launcher = Launcher::opening();
    rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap();

    let hidden = rooms.seat_session_ids();
    assert!(participants.iter().all(|s| hidden.contains(s)), "seat sessions stay out");
    assert!(!hidden.contains(&synthesizer_session), "the handed-off session is an ordinary terminal session");
}

#[test]
fn a_handed_off_room_comes_back_handed_off_and_never_runs_again() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = agreeing();
    let id = {
        let (rooms, _changes, id) = room_at_gate(&storage, &project, runner.clone(), &claude_seats(2));
        let launcher = Launcher::opening();
        rooms.hand_off_to_terminal(&id, &synthesizer(), |l| launcher.launch(l)).unwrap();
        id
    };
    let runs_before = runner.runs().len();

    let (rooms, _changes) = manager(&storage, runner.clone());

    let view = rooms.room(&id).unwrap();
    assert_eq!(view.state.status, RoomStatus::HandedOff);
    assert!(matches!(view.state.handoff.clone().unwrap().target, HandoffTarget::Terminal { ref terminal_id, .. } if terminal_id == "term-1"));
    assert!(view.waiting().is_none(), "a handed-off room raises no room item");
    assert!(rooms.live_room_in(project.to_str().unwrap()).is_none(), "a handed-off room isn't live");
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(runner.runs().len(), runs_before);
}

#[test]
fn each_cli_resumes_in_its_own_interactive_form_with_no_read_only_flag() {
    let session = "0b9d4a52-6a1e-4c1f-9d55-3f0b8d7e2a10";
    let table: [(Cli, Option<[&str; 2]>); 5] = [
        (Cli::Claude, Some(["--resume", session])),
        (Cli::Codex, Some(["resume", session])),
        (Cli::OpenCode, Some(["--session", session])),
        (Cli::Pig, Some(["--session", session])),
        (Cli::Antigravity, None),
    ];
    for (cli, expected) in table {
        let args = interactive_resume_args(cli, session);
        let args: Option<Vec<&str>> = args.as_ref().map(|a| a.iter().map(String::as_str).collect());
        assert_eq!(args, expected.map(|e| e.to_vec()), "{cli:?}");
    }
}
