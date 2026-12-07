//! A room started from the full New Group chat dialog: perspectives name the seats and reach their
//! Proposals prompts, each seat runs with its own CLI and flags, the Synthesizer can be overridden,
//! and the limits are the room's. Seat runs start in parallel, so no test here assumes which seat's
//! run starts first.

use std::sync::{Arc, Mutex};

use super::test_fakes::NOW;
use super::test_support::{wait_for, watched_manager};
use crate::slices::group_chat::adapters::{Cli, ParsedReply, Usage};
use crate::slices::group_chat::room::{Entry, Phase, SeatInput, SetupInput};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::test_support::TempDir;

/// A seat runner that keeps every request and answers each with a reply Quay can read.
#[derive(Default)]
struct Recording {
    requests: Mutex<Vec<SeatRunRequest>>,
}

impl SeatRunner for Recording {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let n = {
            let mut requests = self.requests.lock().unwrap();
            requests.push(request);
            requests.len()
        };
        Ok(ParsedReply {
            text: "A proposal.".to_string(),
            session_id: format!("{n:08x}-0000-4000-8000-000000000000"),
            usage: Usage { input_tokens: 10, output_tokens: 2, cost_usd: None },
        })
    }
}

fn seat(cli: &str, perspective: &str, flags: &str) -> SeatInput {
    SeatInput { cli: cli.to_string(), perspective: Some(perspective.to_string()), flags: Some(flags.to_string()) }
}

fn full_setup(participants: Vec<SeatInput>, synthesizer: Option<SeatInput>) -> SetupInput {
    SetupInput {
        problem: "Pick a cache design.".to_string(),
        participants,
        synthesizer,
        round_cap: Some(serde_json::json!(2)),
        budget: Some(serde_json::json!(4)),
        turn_timeout_minutes: Some(serde_json::json!(5)),
        debate: false,
    }
}

#[test]
fn each_seat_runs_on_its_own_cli_and_flags_and_proposes_from_its_perspective() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Arc::new(Recording::default());
    let (rooms, changes) = watched_manager(&storage, runner.clone(), Arc::new(|| NOW));
    let setup = full_setup(
        vec![seat("claude", "Security", "--model opus"), seat("codex", "", ""), seat("claude", "Testing", "")],
        Some(SeatInput { cli: "codex".into(), perspective: None, flags: Some("-m o3".into()) }),
    );

    let started = rooms.start(project.to_str().unwrap(), &setup).unwrap();
    let state = &started.state;
    let names: Vec<&str> = state.seats.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["Security", "Codex", "Testing"]);
    assert_eq!(state.seats[0].perspective.as_deref(), Some("Security"));
    assert_eq!(state.seats[0].flags, ["--model", "opus"]);
    assert_eq!((state.synthesizer.cli, state.synthesizer.flags.clone()), (Cli::Codex, vec!["-m".to_string(), "o3".to_string()]));
    assert_eq!((state.setup.round_cap, state.setup.turn_timeout_minutes, state.budget_usd), (2, 5, Some(4.0)));

    // Each seat gets a Proposals prompt of its own that names it, with its perspective when it has one
    let seat_prompt = |seat_id: &str| {
        started.transcript.iter().find_map(|e| match e {
            Entry::Prompt { phase: Phase::Proposals, seat_id: Some(to), text, .. } if to == seat_id => Some(text.clone()),
            _ => None,
        })
    };
    assert!(seat_prompt("seat-1").expect("Security's own prompt").contains("Your perspective: Security."));
    assert!(seat_prompt("seat-3").expect("Testing's own prompt").contains("Your perspective: Testing."));
    let generalist = seat_prompt("seat-2").expect("Codex's own prompt");
    assert!(generalist.contains("In this room your name is Codex.") && !generalist.contains("Your perspective"), "{generalist}");

    // The Synthesizer's turn comes once the proposals are in. Its scripted reply is no draft, so
    // the room records something of its first run, whatever comes after
    wait_for(&changes, |view| {
        view.transcript.iter().any(|e| match e {
            Entry::Failed { seat_id, .. } | Entry::Reprompt { seat_id, .. } | Entry::Reply { seat_id, .. } => seat_id == "synthesizer",
            Entry::Draft { .. } => true,
            _ => false,
        })
    });
    let requests = runner.requests.lock().unwrap().clone();
    let (proposals, synthesis): (Vec<_>, Vec<_>) =
        requests.iter().partition(|r| r.prompt.starts_with("You are a participant"));
    let mut runs: Vec<(Cli, Vec<String>, bool, bool)> = proposals
        .iter()
        .map(|r| (r.cli, r.flags.clone(), r.prompt.contains("perspective: Security"), r.prompt.contains("perspective: Testing")))
        .collect();
    runs.sort_by(|a, b| format!("{a:?}").cmp(&format!("{b:?}")));
    let strings = |flags: &[&str]| flags.iter().map(|f| f.to_string()).collect::<Vec<_>>();
    let mut want = vec![
        (Cli::Claude, strings(&["--model", "opus"]), true, false),
        (Cli::Codex, strings(&[]), false, false),
        (Cli::Claude, strings(&[]), false, true),
    ];
    want.sort_by(|a, b| format!("{a:?}").cmp(&format!("{b:?}")));
    assert_eq!(runs, want);
    // Every Synthesizer run, its re-prompt included, is on its own CLI and flags
    assert!(!synthesis.is_empty());
    for run in synthesis {
        assert_eq!((run.cli, run.flags.clone()), (Cli::Codex, strings(&["-m", "o3"])));
    }
}

#[test]
fn a_refused_flag_or_perspective_starts_no_room_and_names_what_was_wrong() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Arc::new(Recording::default());
    let (rooms, _changes) = watched_manager(&storage, runner.clone(), Arc::new(|| NOW));

    let flag = full_setup(vec![seat("claude", "", ""), seat("claude", "", "--dangerously-skip-permissions")], None);
    let err = rooms.start(project.to_str().unwrap(), &flag).unwrap_err();
    assert!(err.contains("Seat 2's flag \"--dangerously-skip-permissions\""), "{err}");
    let perspective = full_setup(vec![seat("claude", "A\nB", ""), seat("claude", "", "")], None);
    assert!(rooms.start(project.to_str().unwrap(), &perspective).unwrap_err().contains("Seat 1's perspective"));

    std::thread::sleep(std::time::Duration::from_millis(50));
    assert!(runner.requests.lock().unwrap().is_empty());
    assert!(rooms.rooms().is_empty());
    assert!(std::fs::read_dir(&*storage).map(|d| d.count()).unwrap_or(0) == 0);
}
