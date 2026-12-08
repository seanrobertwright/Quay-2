//! The Windows sandbox mode a room's Codex seats run under, through the room manager: read from the
//! operator's Codex configuration when the room starts, saved with the room, and carried by every
//! run of its seats. Built over a scripted fake seat runner, a fake clock, a fake working-tree check
//! and a temporary folder, and driven with the commands the tab sends. No test starts a real CLI.

use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;

use crate::slices::group_chat::adapters::{Cli, RunInput};
use crate::slices::group_chat::codex_sandbox::WindowsSandbox;
use crate::slices::group_chat::room::{RoomState, RoomStatus, RoomView, SeatInput, SetupInput};
use crate::slices::group_chat::store::STATE_FILE;
use crate::test_support::TempDir;

use super::test_fakes::{CleanTree, NOW};
use super::test_support::{claude_seats, wait_for, watched_manager_over, Asked, Scripted, PROBLEM};
use super::RoomManager;

const DRAFT: &str = "## Problem\n\np\n\n## Agreed approach\n\nDRAFT\n\n## Rationale\n\nr\n\n## Work breakdown\n\n\
                     1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
                     ## Open disagreements\n\n- none";

/// An operator's Codex configuration with settings a seat must never get, around the one Quay reads.
const ELEVATED_CONFIG: &str = "model = \"gpt-5-secret-model\"\napproval_policy = \"never\"\n\
                               sandbox_mode = \"danger-full-access\"\n\n[mcp_servers.docs]\ncommand = \"docs-mcp\"\n\
                               args = [\"--write\"]\n\n[windows]\nsandbox = \"elevated\"\n";

fn agreeing() -> Arc<Scripted> {
    Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(_) => DRAFT.to_string(),
        Asked::Review(_) => "Fine.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
        Asked::Debate => unreachable!("this room runs no Debate"),
    })
}

/// A manager over `storage` whose Codex configuration is the file at `config`.
fn manager(storage: &Path, runner: Arc<Scripted>, config: &Path) -> (RoomManager, Receiver<RoomView>) {
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) =
        watched_manager_over(storage, runner, Arc::new(move || clock.load(Ordering::SeqCst)), Arc::new(CleanTree));
    (rooms.with_codex_config(config.to_path_buf()), changes)
}

fn codex_seats(count: usize) -> SetupInput {
    SetupInput {
        problem: PROBLEM.to_string(),
        participants: (0..count).map(|_| SeatInput { cli: "codex".into(), ..Default::default() }).collect(),
        synthesizer: None,
        round_cap: None,
        turn_timeout_minutes: None,
        debate: false,
        budget: None,
    }
}

fn saved(storage: &Path, view: &RoomView) -> RoomState {
    serde_json::from_slice(&std::fs::read(storage.join(view.state.id.to_string()).join(STATE_FILE)).unwrap()).unwrap()
}

/// Runs a room of `setup` in `project` to its gate, with the Codex configuration `config` holds
/// (none for a missing file), and returns the room at the gate and the runner's runs.
fn run_to_gate(setup: &SetupInput, config: Option<&str>) -> (RoomView, RoomState, Arc<Scripted>) {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let codex_home = TempDir::new("gc-codex-home");
    let path = codex_home.join("config.toml");
    if let Some(text) = config {
        std::fs::write(&path, text).unwrap();
    }
    let runner = agreeing();
    let (rooms, changes) = manager(&storage, runner.clone(), &path);
    rooms.start(project.to_str().unwrap(), setup).unwrap();
    // Read when the room starts: a later change to the file doesn't reach it
    std::fs::write(&path, "[windows]\nsandbox = \"mxc\"\n").unwrap();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::AtTheGate);
    let state = saved(&storage, &view);
    (view, state, runner)
}

#[test]
fn a_room_s_codex_seats_run_every_run_under_the_mode_the_operator_set_up_and_the_room_saves_it() {
    let (view, state, runner) = run_to_gate(&codex_seats(2), Some(ELEVATED_CONFIG));
    assert_eq!(view.state.codex_windows_sandbox, Some(WindowsSandbox::Elevated));
    assert_eq!(state.codex_windows_sandbox, Some(WindowsSandbox::Elevated));
    let runs = runner.runs();
    assert!(runs.iter().any(|(_, r, _)| r.resume.is_none()), "first runs");
    assert!(runs.iter().any(|(_, r, _)| r.resume.is_some()), "resumed runs");
    for (_, request, _) in &runs {
        assert_eq!(request.cli, Cli::Codex);
        assert_eq!(request.windows_sandbox, Some(WindowsSandbox::Elevated));
    }
}

#[test]
fn nothing_else_in_the_operator_s_codex_configuration_reaches_a_seat_s_command_line() {
    let (_, _, runner) = run_to_gate(&codex_seats(2), Some(ELEVATED_CONFIG));
    for (_, request, _) in runner.runs() {
        let input = RunInput {
            prompt: &request.prompt,
            resume: request.resume.as_deref(),
            windows_sandbox: request.windows_sandbox,
            launch_dir: Path::new("room"),
            launch_files: &[],
        };
        let line = (request.cli.adapter().command)(&input).args.join(" ");
        for setting in ["gpt-5-secret-model", "approval_policy", "never", "danger-full-access", "docs-mcp", "--write", "mcp_servers"] {
            assert!(!line.contains(setting), "{setting} reached {line}");
        }
        assert!(line.contains("--ignore-user-config"), "{line}");
    }
}

#[test]
fn a_missing_file_a_missing_key_and_an_unknown_mode_each_leave_codex_seats_with_no_mode() {
    for config in [None, Some("model = \"gpt-5\"\n"), Some("[windows]\nsandbox = \"elevated --x\"\n")] {
        let (view, state, runner) = run_to_gate(&codex_seats(2), config);
        assert_eq!(view.state.codex_windows_sandbox, None, "{config:?}");
        assert_eq!(state.codex_windows_sandbox, None, "{config:?}");
        assert!(runner.runs().iter().all(|(_, r, _)| r.windows_sandbox.is_none()), "{config:?}");
    }
}

#[test]
fn a_room_with_no_codex_seat_records_no_mode() {
    let (view, _, runner) = run_to_gate(&claude_seats(2), Some(ELEVATED_CONFIG));
    assert_eq!(view.state.codex_windows_sandbox, None);
    assert!(runner.runs().iter().all(|(_, r, _)| r.windows_sandbox.is_none()));
}

#[test]
fn before_a_room_starts_the_manager_says_which_mode_codex_seats_would_run_under() {
    let storage = TempDir::new("gc-storage");
    let codex_home = TempDir::new("gc-codex-home");
    let path = codex_home.join("config.toml");
    let (rooms, _changes) = manager(&storage, agreeing(), &path);
    assert_eq!(rooms.codex_windows_sandbox(), None, "no file");
    std::fs::write(&path, ELEVATED_CONFIG).unwrap();
    assert_eq!(rooms.codex_windows_sandbox(), Some(WindowsSandbox::Elevated));
    std::fs::write(&path, "[windows]\nsandbox = \"unelevated\"\n").unwrap();
    assert_eq!(rooms.codex_windows_sandbox(), Some(WindowsSandbox::Unelevated), "read each time it is asked");
    let clock = Arc::new(AtomicI64::new(NOW));
    let (unconfigured, _) =
        watched_manager_over(&storage, agreeing(), Arc::new(move || clock.load(Ordering::SeqCst)), Arc::new(CleanTree));
    assert_eq!(unconfigured.codex_windows_sandbox(), None, "a manager with no Codex configuration");
}

#[test]
fn a_codex_synthesizer_alone_is_a_codex_seat() {
    let mut setup = claude_seats(2);
    setup.synthesizer = Some(SeatInput { cli: "codex".into(), ..Default::default() });
    let (view, _, _) = run_to_gate(&setup, Some(ELEVATED_CONFIG));
    assert_eq!(view.state.codex_windows_sandbox, Some(WindowsSandbox::Elevated));
}
