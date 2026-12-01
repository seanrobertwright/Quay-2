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
