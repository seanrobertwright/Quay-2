//! The room manager, the slice's one test seam: built over a scripted fake seat runner, a fake
//! clock, a fake working-tree check and a temporary folder, and driven with the commands the tab
//! sends. No test starts a real CLI.

use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use super::test_support::{wait_for, watched_manager};
use super::*;
use crate::slices::group_chat::adapters::{Cli, ParsedReply, Usage};
use crate::slices::group_chat::room::{Entry, Phase, SeatInput, SetupInput, TurnState};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use super::test_fakes::NOW;
use crate::test_support::TempDir;

const SESSIONS: [&str; 2] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];

type Script = dyn Fn(usize, &SeatRunRequest) -> Result<ParsedReply, String> + Send + Sync;

/// A seat runner that answers each run with `script`, given the run's number in the order the runs
/// started. With `together` set, no run answers until that many runs are in progress at once.
struct FakeRunner {
    script: Box<Script>,
    together: usize,
    started: Mutex<Vec<SeatRunRequest>>,
    in_progress: Condvar,
    count: AtomicUsize,
}

impl FakeRunner {
    fn new(script: impl Fn(usize, &SeatRunRequest) -> Result<ParsedReply, String> + Send + Sync + 'static) -> Arc<Self> {
        Self::together(0, script)
    }

    fn together(
        together: usize,
        script: impl Fn(usize, &SeatRunRequest) -> Result<ParsedReply, String> + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(FakeRunner {
            script: Box::new(script),
            together,
            started: Mutex::new(Vec::new()),
            in_progress: Condvar::new(),
            count: AtomicUsize::new(0),
        })
    }

    fn requests(&self) -> Vec<SeatRunRequest> {
        self.started.lock().unwrap().clone()
    }
}

impl SeatRunner for FakeRunner {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let n = self.count.fetch_add(1, Ordering::SeqCst);
        let mut started = self.started.lock().unwrap();
        started.push(request.clone());
        self.in_progress.notify_all();
        let (started, waited) = self
            .in_progress
            .wait_timeout_while(started, Duration::from_secs(10), |s| s.len() < self.together)
            .unwrap();
        if waited.timed_out() {
            return Err(format!("only {} of {} runs were in progress at once", started.len(), self.together));
        }
        drop(started);
        (self.script)(n, &request)
    }
}

fn reply(n: usize, text: &str) -> Result<ParsedReply, String> {
    Ok(ParsedReply {
        text: text.to_string(),
        session_id: SESSIONS[n % 2].to_string(),
        usage: Usage { input_tokens: 100, output_tokens: 20, cost_usd: Some(0.01) },
    })
}

/// A manager over `storage` whose clock reads `NOW`, and the room changes it reports.
fn manager(storage: &Path, runner: Arc<FakeRunner>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager(storage, runner, Arc::new(|| NOW))
}

fn two_claude_seats(problem: &str) -> SetupInput {
    SetupInput {
        problem: problem.to_string(),
        participants: vec![SeatInput { cli: "claude".into(), ..Default::default() }, SeatInput { cli: "claude".into(), ..Default::default() }],
        synthesizer: None,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
        debate: false,
    }
}

fn proposals_in(view: &RoomView) -> bool {
    view.state.phase == Phase::Proposals
        && view.state.turns.iter().all(|t| matches!(t.state, TurnState::Answered | TurnState::Retrying))
}

/// The room has paused after its Synthesis: these fakes answer the Synthesizer, and its one
/// re-prompt, with no draft.
/// The Synthesizer's first draft and its re-prompt were both unreadable: its turn has failed once,
/// and waits for its retry on a clock that doesn't move.
fn synthesis_retrying(view: &RoomView) -> bool {
    view.state.phase == Phase::Synthesis && view.state.turns.iter().all(|t| t.state == TurnState::Retrying)
}

fn replies(view: &RoomView) -> Vec<String> {
    view.transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Reply { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn a_two_seat_room_runs_opening_and_proposals_then_hands_both_replies_to_the_synthesizer() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = FakeRunner::new(|n, _| reply(n, &format!("Proposal number {n}.")));
    let (rooms, changes) = manager(&storage, runner.clone());

    let started = rooms.start(project.to_str().unwrap(), &two_claude_seats("Why is the build slow?")).unwrap();
    assert_eq!(started.state.phase, Phase::Proposals);
    let view = wait_for(&changes, proposals_in);

    assert_eq!(view.state.turns.iter().filter(|t| t.state == TurnState::Answered).count(), 2);
    let prompt = |seat: usize| crate::slices::group_chat::prompts::proposals_prompt("Why is the build slow?", &view.state.seats[seat]);
    match &view.transcript[..3] {
        [Entry::Problem { text: problem, .. }, Entry::Prompt { phase: Phase::Proposals, seat_id: Some(first), text: first_text, .. }, Entry::Prompt { phase: Phase::Proposals, seat_id: Some(second), text: second_text, .. }] =>
        {
            assert_eq!(problem, "Why is the build slow?");
            // Each seat's prompt names it, so the stream shows each, word for word, under its seat
            assert_eq!((first.as_str(), first_text), (view.state.seats[0].id.as_str(), &prompt(0)));
            assert_eq!((second.as_str(), second_text), (view.state.seats[1].id.as_str(), &prompt(1)));
            assert!(first_text.contains("In this room your name is Claude 1."), "{first_text}");
            assert!(second_text.contains("In this room your name is Claude 2."), "{second_text}");
        }
        other => panic!("the stream opens with {other:?}"),
    }
    let mut got = replies(&view);
    got.sort();
    assert_eq!(got, ["Proposal number 0.", "Proposal number 1."]);
    assert_eq!(view.transcript.len(), 5);
    // Each seat keeps the session its run used, for its next run
    let sessions: HashSet<_> = view.state.seats.iter().filter_map(|s| s.session_id.clone()).collect();
    assert_eq!(sessions, HashSet::from(SESSIONS.map(String::from)));
    // The room goes on to Synthesis by itself; a reply that isn't a draft gets one re-prompt, and
    // a second waits for the turn's retry
    let rested = wait_for(&changes, synthesis_retrying);
    std::thread::sleep(Duration::from_millis(100));
    let requests = runner.requests();
    assert_eq!(requests.len(), 4);
    assert!(requests[2].prompt.starts_with("You are the Synthesizer"));
    assert!(requests[3].prompt.starts_with(crate::slices::group_chat::prompts::REPROMPT_OPENING));
    assert_eq!(rooms.room(&view.state.id.to_string()).unwrap(), rested);
}

#[test]
fn proposals_run_in_parallel_and_blind() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Neither run answers until both are in progress at once
    let runner = FakeRunner::together(2, |n, _| reply(n, &format!("SECRET-PROPOSAL-{n}")));
    let (rooms, changes) = manager(&storage, runner.clone());

    rooms.start(project.to_str().unwrap(), &two_claude_seats("Pick a cache design.")).unwrap();
    let view = wait_for(&changes, proposals_in);

    assert!(view.transcript.iter().all(|e| !matches!(e, Entry::Failed { .. })), "{:?}", view.transcript);
    let requests = runner.requests();
    assert_eq!(requests.len(), 2);
    for request in &requests {
        assert!(!request.prompt.contains("SECRET-PROPOSAL"), "a seat saw another's reply");
        assert_eq!(request.resume, None, "a first run starts a new session");
        assert_eq!(request.folder, project.path());
    }
}

#[test]
fn a_run_that_fails_waits_for_its_retry_and_the_other_reply_still_arrives() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = FakeRunner::new(|n, _| match n {
        0 => Err("Claude returned an empty reply.".to_string()),
        _ => reply(n, "The one proposal."),
    });
    let (rooms, changes) = manager(&storage, runner);

    rooms.start(project.to_str().unwrap(), &two_claude_seats("A problem.")).unwrap();
    let view = wait_for(&changes, proposals_in);

    let states: HashSet<TurnState> = view.state.turns.iter().map(|t| t.state).collect();
    assert_eq!(states, HashSet::from([TurnState::Answered, TurnState::Retrying]));
    let failed: Vec<&String> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Failed { reason, .. } => Some(reason),
            _ => None,
        })
        .collect();
    assert_eq!(failed, ["Claude returned an empty reply."]);
    assert_eq!(replies(&view), ["The one proposal."]);
}

fn files_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> =
        std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

#[test]
fn the_room_is_saved_in_its_own_folder_as_it_runs_and_nothing_goes_into_the_project() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = FakeRunner::new(|n, _| reply(n, &format!("Proposal {n}.")));
    let (rooms, changes) = manager(&storage, runner);

    let started = rooms.start(project.to_str().unwrap(), &two_claude_seats("Save me.")).unwrap();
    let id = started.state.id.to_string();
    let view = wait_for(&changes, synthesis_retrying);

    assert_eq!(files_in(&storage), [id.clone()]);
    let folder = storage.join(&id);
    // Only the two files: the state file's temporary file was renamed over it
    assert_eq!(files_in(&folder), ["state.json", "transcript.jsonl"]);
    assert!(files_in(&project).is_empty(), "something was written into the project");

    let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("state.json")).unwrap()).unwrap();
    assert_eq!(saved["id"], id.as_str());
    assert_eq!(saved["createdAtMs"], NOW, "times are epoch milliseconds from the clock");
    assert_eq!(saved["statusSinceMs"], NOW);
    assert_eq!(saved["phase"], "synthesis");
    assert_eq!(saved["setup"]["problem"], "Save me.");
    assert!(saved["turns"].as_array().unwrap().iter().all(|t| t["state"] == "retrying"));
    assert_eq!(saved["status"], "running");

    let transcript = std::fs::read_to_string(folder.join("transcript.jsonl")).unwrap();
    let lines: Vec<serde_json::Value> = transcript.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    let kinds: Vec<&str> = lines.iter().map(|l| l["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["problem", "prompt", "prompt", "reply", "reply", "prompt", "failed", "reprompt", "failed"]);
    assert!(lines.iter().all(|l| l["atMs"] == NOW));
    assert_eq!(lines.len(), view.transcript.len());
}

#[test]
fn quay_keeps_at_most_1_mb_of_one_reply_and_marks_it_truncated() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Two-byte characters, so the truncation must land on a character boundary
    let runner = FakeRunner::new(|n, _| reply(n, &"é".repeat(700_000)));
    let (rooms, changes) = manager(&storage, runner);

    rooms.start(project.to_str().unwrap(), &two_claude_seats("Talk a lot.")).unwrap();
    let view = wait_for(&changes, proposals_in);

    let marker = "\n\n[Quay truncated this reply here: it kept the first 1 MB.]";
    assert_eq!(truncated_marker(), marker);
    let kept: Vec<(usize, bool, bool)> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Reply { text, truncated, .. } => Some((text.len(), *truncated, text.ends_with(marker))),
            _ => None,
        })
        .collect();
    assert_eq!(kept.len(), 2);
    for (len, truncated, marked) in kept {
        assert!(truncated && marked);
        assert_eq!(len, 1_048_576 + marker.len());
    }
}

#[test]
fn a_reply_within_1_mb_is_kept_whole() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = FakeRunner::new(|n, _| reply(n, &"a".repeat(1_048_576)));
    let (rooms, changes) = manager(&storage, runner);

    rooms.start(project.to_str().unwrap(), &two_claude_seats("Talk exactly enough.")).unwrap();
    let view = wait_for(&changes, proposals_in);
    assert!(view.transcript.iter().all(|e| !matches!(e, Entry::Reply { truncated: true, .. })));
}

#[test]
fn a_room_is_found_only_by_an_id_quay_made() {
    let storage = TempDir::new("gc-storage");
    let (rooms, _changes) = manager(&storage, FakeRunner::new(|n, _| reply(n, "x")));
    for bad in ["..", "../../etc", "state.json", ""] {
        let err = rooms.room(bad).unwrap_err();
        assert!(err.contains("is not a Group chat room id"), "{err}");
    }
    let unknown = rooms.room(&crate::slices::group_chat::room::RoomId::new().to_string()).unwrap_err();
    assert!(unknown.contains("isn't open"), "{unknown}");
}

#[test]
fn a_setup_or_folder_the_room_manager_refuses_starts_no_run_and_saves_nothing() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = FakeRunner::new(|n, _| reply(n, "x"));
    let (rooms, _changes) = manager(&storage, runner.clone());

    let missing = project.join("not-here");
    assert!(rooms.start(missing.to_str().unwrap(), &two_claude_seats("A problem.")).unwrap_err().contains("couldn't be found"));
    let one_seat = SetupInput { problem: "A problem.".into(), participants: vec![SeatInput { cli: "claude".into(), ..Default::default() }], synthesizer: None, round_cap: None, budget: None, turn_timeout_minutes: None, debate: false };
    assert!(rooms.start(project.to_str().unwrap(), &one_seat).is_err());
    assert!(rooms.start(project.to_str().unwrap(), &two_claude_seats("  ")).is_err());

    std::thread::sleep(Duration::from_millis(50));
    assert!(runner.requests().is_empty());
    assert!(files_in(&storage).is_empty());
    assert!(rooms.rooms().is_empty());
}

#[test]
fn a_pig_seat_runs_on_pig_and_its_reply_carries_the_tokens_and_dollars_pig_reported() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = FakeRunner::new(|n, request| {
        Ok(ParsedReply {
            text: format!("A reply from {}.", request.cli.adapter().display_name),
            session_id: SESSIONS[n % 2].to_string(),
            usage: Usage { input_tokens: 22088, output_tokens: 15, cost_usd: Some(0.1384225) },
        })
    });
    let (rooms, changes) = manager(&storage, runner.clone());
    let setup = SetupInput {
        problem: "Pick a cache design.".to_string(),
        participants: vec![SeatInput { cli: "claude".into(), ..Default::default() }, SeatInput { cli: "pig".into(), ..Default::default() }],
        synthesizer: None,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
        debate: false,
    };

    rooms.start(project.to_str().unwrap(), &setup).unwrap();
    let view = wait_for(&changes, proposals_in);

    let names: Vec<&str> = view.state.seats.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["Claude", "PiG"]);
    let pig_seat = &view.state.seats[1];
    assert_eq!(pig_seat.cli, Cli::Pig);
    assert!(runner.requests().iter().any(|r| r.cli == Cli::Pig));
    let pig_reply = view.transcript.iter().find_map(|e| match e {
        Entry::Reply { seat_id, text, usage, .. } if *seat_id == pig_seat.id => Some((text.clone(), usage.clone())),
        _ => None,
    });
    let (text, usage) = pig_reply.expect("the PiG seat answered");
    assert_eq!(text, "A reply from PiG.");
    assert_eq!(usage, Usage { input_tokens: 22088, output_tokens: 15, cost_usd: Some(0.1384225) });
    assert!(pig_seat.session_id.is_some(), "the PiG seat keeps its session for its next run");
}

#[test]
fn an_opencode_seat_and_synthesizer_run_on_opencode_and_keep_the_session_and_a_0_dollar_turn_is_unpriced() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let sessions = ["ses_dcfa7d6cbffetMhChCMWjeMnCX", "ses_dcfa4b123ffeSLDrE26pStzcZZ"];
    let runner = FakeRunner::new(move |n, request| {
        Ok(ParsedReply {
            text: format!("A reply from {}.", request.cli.adapter().display_name),
            session_id: sessions[n % 2].to_string(),
            usage: Usage { input_tokens: 297_648, output_tokens: 72, cost_usd: Some(0.0) },
        })
    });
    let (rooms, changes) = manager(&storage, runner.clone());
    let setup = SetupInput {
        problem: "Pick a cache design.".to_string(),
        participants: vec![
            SeatInput { cli: "opencode".into(), ..Default::default() },
            SeatInput { cli: "claude".into(), ..Default::default() },
        ],
        synthesizer: Some(SeatInput { cli: "opencode".into(), ..Default::default() }),
        round_cap: None,
        turn_timeout_minutes: None,
        debate: false,
        budget: None,
    };

    rooms.start(project.to_str().unwrap(), &setup).unwrap();
    let view = wait_for(&changes, proposals_in);

    let names: Vec<&str> = view.state.seats.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["OpenCode", "Claude"]);
    assert_eq!(view.state.synthesizer.cli, Cli::OpenCode);
    let seat = &view.state.seats[0];
    assert_eq!(seat.cli, Cli::OpenCode);
    assert!(runner.requests().iter().any(|r| r.cli == Cli::OpenCode));
    let reply = view.transcript.iter().find_map(|e| match e {
        Entry::Reply { seat_id, text, usage, .. } if *seat_id == seat.id => Some((text.clone(), usage.clone())),
        _ => None,
    });
    let (text, usage) = reply.expect("the OpenCode seat answered");
    assert_eq!(text, "A reply from OpenCode.");
    // OpenCode reported $0 for tokens: no price is known, so the turn carries no dollars
    assert_eq!(usage, Usage { input_tokens: 297_648, output_tokens: 72, cost_usd: None });
    assert_eq!(seat.spend.unpriced_tokens(), (297_648, 72));
    assert!(seat.session_id.as_deref().is_some_and(|s| s.starts_with("ses_")), "the seat keeps its session for its next run");
}

fn stopped(view: &RoomView) -> bool {
    view.state.status == crate::slices::group_chat::room::RoomStatus::Stopped
}

#[test]
fn a_room_records_the_project_its_folder_is_part_of_and_reports_it_after_a_restart() {
    let project = TempDir::new("gc-project");
    let worktree = project.join(".wt").join("fix");
    std::fs::create_dir_all(&worktree).unwrap();
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = manager(&storage, FakeRunner::new(|n, _| reply(n, "x")));

    let started = rooms
        .start_in_project(worktree.to_str().unwrap(), Some(project.to_str().unwrap()), &two_claude_seats("Fix it."))
        .unwrap();
    let id = started.state.id.to_string();
    assert_eq!(serde_json::to_value(&started).unwrap()["projectFolder"], project.to_str().unwrap());
    wait_for(&changes, synthesis_retrying);

    // Removing the worktree stops its room; its record still names the project
    rooms.stop(&id).unwrap();
    wait_for(&changes, stopped);
    std::fs::remove_dir_all(&worktree).unwrap();
    let (again, _changes) = manager(&storage, FakeRunner::new(|n, _| reply(n, "x")));
    let reported = serde_json::to_value(again.room(&id).unwrap()).unwrap();
    assert_eq!(reported["projectFolder"], project.to_str().unwrap());
    assert_eq!(reported["folder"], worktree.to_str().unwrap());
}

#[test]
fn a_room_saved_before_rooms_recorded_a_project_reports_none() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = manager(&storage, FakeRunner::new(|n, _| reply(n, "x")));
    let id = rooms.start(project.to_str().unwrap(), &two_claude_seats("Old room.")).unwrap().state.id.to_string();
    wait_for(&changes, synthesis_retrying);
    rooms.stop(&id).unwrap();
    wait_for(&changes, stopped);

    let state_file = storage.join(&id).join("state.json");
    let mut saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&state_file).unwrap()).unwrap();
    saved.as_object_mut().unwrap().remove("projectFolder");
    std::fs::write(&state_file, serde_json::to_vec(&saved).unwrap()).unwrap();

    let (again, _changes) = manager(&storage, FakeRunner::new(|n, _| reply(n, "x")));
    assert_eq!(serde_json::to_value(again.room(&id).unwrap()).unwrap()["projectFolder"], serde_json::Value::Null);
}

#[test]
fn an_empty_project_folder_is_refused_and_starts_nothing() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = FakeRunner::new(|n, _| reply(n, "x"));
    let (rooms, _changes) = manager(&storage, runner.clone());

    let err = rooms.start_in_project(project.to_str().unwrap(), Some("  "), &two_claude_seats("A problem.")).unwrap_err();
    assert!(err.contains("project folder is empty"), "{err}");
    assert!(files_in(&storage).is_empty());
    assert!(runner.requests().is_empty());
}
