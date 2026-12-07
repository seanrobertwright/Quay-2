//! Antigravity seats through the room manager: a seat runs on Antigravity, its runs are tied to the
//! room's own storage folder, where the seat runner writes its deny settings, and its reply is
//! unpriced.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use super::test_fakes::NOW;
use super::test_support::{wait_for, watched_manager};
use crate::slices::group_chat::adapters::{Cli, ParsedReply, Usage};
use crate::slices::group_chat::room::{Entry, Phase, RoomView, SeatInput, SetupInput, TurnState};
use crate::slices::group_chat::run_tie::RunTie;
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::test_support::TempDir;

/// A seat runner that keeps each run's CLI and the room folder its tie named, and answers as the
/// seat's CLI would report it: Antigravity with tokens and no dollars, any other with both.
#[derive(Default)]
struct Recording {
    runs: Mutex<Vec<(Cli, Option<PathBuf>)>>,
}

impl SeatRunner for Recording {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        self.run_tied(request, &RunTie::new())
    }

    fn run_tied(&self, request: SeatRunRequest, tie: &RunTie) -> Result<ParsedReply, String> {
        let n = {
            let mut runs = self.runs.lock().unwrap();
            runs.push((request.cli, tie.room_dir().map(PathBuf::from)));
            runs.len()
        };
        let cost_usd = (request.cli != Cli::Antigravity).then_some(0.01);
        Ok(ParsedReply {
            text: format!("A reply from {}.", request.cli.adapter().display_name),
            session_id: format!("{n:08x}-0000-4000-8000-000000000000"),
            usage: Usage { input_tokens: 28718, output_tokens: 66, cost_usd },
        })
    }
}

fn proposals_in(view: &RoomView) -> bool {
    view.state.phase == Phase::Proposals && view.state.turns.iter().all(|t| t.state == TurnState::Answered)
}

#[test]
fn an_antigravity_seat_runs_tied_to_the_room_s_own_folder_and_reports_tokens_and_no_dollars() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Arc::new(Recording::default());
    let (rooms, changes) = watched_manager(&storage, runner.clone(), Arc::new(|| NOW));
    let setup = SetupInput {
        problem: "Pick a cache design.".to_string(),
        participants: vec![SeatInput { cli: "claude".into(), ..Default::default() }, SeatInput { cli: "antigravity".into(), ..Default::default() }],
        synthesizer: None,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
        debate: false,
    };

    let started = rooms.start(project.to_str().unwrap(), &setup).unwrap();
    let view = wait_for(&changes, proposals_in);

    let names: Vec<&str> = view.state.seats.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["Claude", "Antigravity"]);
    let seat = &view.state.seats[1];
    assert_eq!(seat.cli, Cli::Antigravity);
    assert!(seat.session_id.is_some(), "the Antigravity seat keeps its conversation for its next run");

    let room_dir = storage.join(started.state.id.to_string());
    let runs = runner.runs.lock().unwrap().clone();
    assert!(runs.iter().any(|(cli, _)| *cli == Cli::Antigravity));
    for (cli, dir) in &runs {
        assert_eq!(dir.as_deref(), Some(room_dir.as_path()), "a {cli:?} run is tied to the room's own folder");
    }
    assert!(!runs.iter().any(|(_, dir)| dir.as_deref().is_some_and(|d| d.starts_with(&*project))));

    let usage = view.transcript.iter().find_map(|e| match e {
        Entry::Reply { seat_id, usage, .. } if *seat_id == seat.id => Some(usage.clone()),
        _ => None,
    });
    assert_eq!(usage, Some(Usage { input_tokens: 28718, output_tokens: 66, cost_usd: None }));
    // An unpriced seat: its tokens are totalled, and it counts nothing against the room budget
    assert_eq!((seat.spend.input_tokens, seat.spend.cost_usd), (28718, None));
    assert_eq!(view.state.spent_usd(), 0.01, "the Claude seat's proposal alone");
}

/// A room whose seats, and Synthesizer, run on `participants` and `synthesizer`.
fn setup_on(participants: &[&str], synthesizer: Option<&str>) -> SetupInput {
    SetupInput {
        problem: "Pick a cache design.".to_string(),
        participants: participants.iter().map(|cli| SeatInput { cli: (*cli).into(), ..Default::default() }).collect(),
        synthesizer: synthesizer.map(|cli| SeatInput { cli: cli.into(), ..Default::default() }),
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
        debate: false,
    }
}

#[test]
fn a_room_with_an_antigravity_seat_is_refused_in_a_project_with_workspace_hooks() {
    let project = TempDir::new("gc-project");
    std::fs::create_dir(project.join(".agents")).unwrap();
    std::fs::write(project.join(".agents").join("hooks.json"), b"{}").unwrap();
    let storage = TempDir::new("gc-storage");
    let runner = Arc::new(Recording::default());
    let (rooms, _changes) = watched_manager(&storage, runner.clone(), Arc::new(|| NOW));

    let refused = rooms.start(project.to_str().unwrap(), &setup_on(&["claude", "antigravity"], None)).unwrap_err();

    assert!(refused.starts_with("Antigravity can't run a seat in this project"), "{refused}");
    assert!(refused.contains("workspace hooks (.agents/hooks.json)"), "{refused}");
    assert!(runner.runs.lock().unwrap().is_empty(), "no seat ran");
    assert!(rooms.rooms().is_empty(), "no room was made");
}

#[test]
fn a_room_with_an_antigravity_seat_is_refused_for_hooks_in_the_singular_agent_folder() {
    let project = TempDir::new("gc-project");
    std::fs::create_dir(project.join(".agent")).unwrap();
    std::fs::write(project.join(".agent").join("hooks.json"), b"{}").unwrap();
    let storage = TempDir::new("gc-storage");
    let runner = Arc::new(Recording::default());
    let (rooms, _changes) = watched_manager(&storage, runner.clone(), Arc::new(|| NOW));

    let refused = rooms.start(project.to_str().unwrap(), &setup_on(&["claude", "antigravity"], None)).unwrap_err();

    assert!(refused.contains("workspace hooks (.agent/hooks.json)"), "{refused}");
    assert!(runner.runs.lock().unwrap().is_empty(), "no seat ran");
    assert!(rooms.rooms().is_empty(), "no room was made");
}

#[test]
fn a_room_with_an_antigravity_synthesizer_is_refused_in_a_project_with_custom_agents() {
    let project = TempDir::new("gc-project");
    std::fs::create_dir_all(project.join(".agents").join("agents")).unwrap();
    std::fs::write(project.join(".agents").join("agents").join("reviewer.md"), b"# Reviewer").unwrap();
    let storage = TempDir::new("gc-storage");
    let runner = Arc::new(Recording::default());
    let (rooms, _changes) = watched_manager(&storage, runner.clone(), Arc::new(|| NOW));

    let refused =
        rooms.start(project.to_str().unwrap(), &setup_on(&["claude", "claude"], Some("antigravity"))).unwrap_err();

    assert!(refused.starts_with("Antigravity can't run a seat in this project"), "{refused}");
    assert!(refused.contains("custom agents (.agents/agents)"), "{refused}");
    assert!(!refused.contains("hooks"), "{refused}");
    assert!(runner.runs.lock().unwrap().is_empty(), "no seat ran");
}

#[test]
fn an_antigravity_room_starts_in_a_project_without_hooks_or_agents_and_other_clis_start_beside_them() {
    // An empty custom agents folder holds no agent
    let bare = TempDir::new("gc-project");
    std::fs::create_dir_all(bare.join(".agents").join("agents")).unwrap();
    std::fs::create_dir_all(bare.join(".agents").join("rules")).unwrap();
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = watched_manager(&storage, Arc::new(Recording::default()), Arc::new(|| NOW));
    rooms.start(bare.to_str().unwrap(), &setup_on(&["claude", "antigravity"], None)).unwrap();
    wait_for(&changes, proposals_in);

    // Claude seats are held to the project's instruction files their own way; hooks don't stop them
    let hooked = TempDir::new("gc-project");
    std::fs::create_dir(hooked.join(".agents")).unwrap();
    std::fs::write(hooked.join(".agents").join("hooks.json"), b"{}").unwrap();
    rooms.start(hooked.to_str().unwrap(), &setup_on(&["claude", "claude"], None)).unwrap();
}
