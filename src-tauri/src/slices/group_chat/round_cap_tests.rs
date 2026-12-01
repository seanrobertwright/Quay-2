//! The round cap and the deadlock summary, through the room manager: built over a scripted fake
//! seat runner, a fake clock, a fake working-tree check and a temporary folder, and driven with the
//! commands the tab sends. No test starts a real CLI.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::slices::group_chat::adapters::{ParsedReply, Usage};
use crate::slices::group_chat::deadlock::{DeadlockOption, Objection};
use crate::slices::group_chat::replies::Verdict;
use crate::slices::group_chat::room::{
    Entry, GateResult, Phase, RoomStatus, RoomView, SeatInput, SetupInput, TurnState,
};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{wait_for, watched_manager};
use super::RoomManager;

const PROBLEM: &str = "Why is the build slow?";

/// What a run was asked for, read from Quay's prompt.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Asked {
    Proposal,
    Synthesis(u32),
    Review(u32),
    Deadlock,
}

fn asked(prompt: &str) -> Asked {
    let round = || {
        let at = prompt.find("This is round ").expect("a round prompt names its round") + "This is round ".len();
        prompt[at..].chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap()
    };
    if prompt.contains("this is your deadlock summary") {
        Asked::Deadlock
    } else if prompt.starts_with("You are the Synthesizer") {
        Asked::Synthesis(round())
    } else if prompt.contains("'s Review: answer") {
        Asked::Review(round())
    } else {
        Asked::Proposal
    }
}

type Script = dyn Fn(Asked, usize) -> String + Send + Sync;

/// A seat runner that answers each run with `script`, given what the run was asked and its place
/// among the runs of its room asked the same. An empty answer is a failed run.
struct Scripted {
    script: Box<Script>,
    runs: Mutex<Vec<(PathBuf, Asked)>>,
}

impl Scripted {
    fn new(script: impl Fn(Asked, usize) -> String + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Scripted { script: Box::new(script), runs: Mutex::new(Vec::new()) })
    }

    /// What each run of the room in `folder` was asked, in the order the runs started.
    fn asked_in(&self, folder: &Path) -> Vec<Asked> {
        self.runs.lock().unwrap().iter().filter(|(f, _)| f == folder).map(|(_, a)| *a).collect()
    }
}

impl SeatRunner for Scripted {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let what = asked(&request.prompt);
        let (n, session) = {
            let mut runs = self.runs.lock().unwrap();
            let n = runs.iter().filter(|(f, a)| *f == request.folder && *a == what).count();
            runs.push((request.folder.clone(), what));
            let session = request.resume.clone().unwrap_or_else(|| format!("{:08x}-0000-4000-8000-000000000000", runs.len()));
            (n, session)
        };
        let text = (self.script)(what, n);
        if text.is_empty() {
            return Err("The run failed.".to_string());
        }
        Ok(ParsedReply { text, session_id: session, usage: Usage { input_tokens: 10, output_tokens: 2, cost_usd: Some(0.01) } })
    }
}

fn manager(storage: &Path, runner: Arc<Scripted>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager(storage, runner, Arc::new(|| NOW))
}

fn claude_seats(count: usize, round_cap: Option<serde_json::Value>) -> SetupInput {
    SetupInput {
        problem: PROBLEM.to_string(),
        participants: (0..count).map(|_| SeatInput { cli: "claude".into() }).collect(),
        synthesizer: None,
        round_cap,
    }
}

/// A draft under the six headings, marked with its round.
fn draft(round: u32) -> String {
    format!(
        "## Problem\n\nx\n\n## Agreed approach\n\nDRAFT-ROUND-{round}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
         ## Open disagreements\n\n- Cache or rebuild?"
    )
}

/// The draft the room keeps for `draft(round)`.
fn kept_plan(round: u32) -> String {
    format!(
        "## Problem\n\n{PROBLEM}\n\n## Agreed approach\n\nDRAFT-ROUND-{round}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone"
    )
}

const SUMMARY: &str = "My summary.\n\n## Competing options\n\n### Option 1: Rebuild nightly\n\nRebuild once a day.\n\n\
                       Backed by: Claude 1\n\n### Option 2: Shard the cache\n\nSplit it.\n\nBacked by: Claude 2, Claude 1";

/// A room in which the first Review answer of each round objects and the rest agree, so it never
/// reaches consensus, and the Synthesizer's deadlock summary is `summary`.
fn split_room(summary: &'static str) -> Arc<Scripted> {
    Scripted::new(move |what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(round) if n == 0 => format!("OBJECTION-ROUND-{round}\nVERDICT: OBJECT"),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => summary.to_string(),
    })
}

fn at_the_gate(view: &RoomView) -> bool {
    view.state.status == RoomStatus::AtTheGate
}

/// The seat whose Review answer in `round` objected.
fn objector(view: &RoomView, round: u32) -> String {
    view.transcript
        .iter()
        .find_map(|e| match e {
            Entry::Reply { phase: Phase::Review, round: r, verdict: Some(Verdict::Object), seat_id, .. } if *r == round => {
                Some(seat_id.clone())
            }
            _ => None,
        })
        .expect("a seat objected")
}

/// Spec criterion 5, word for word: A room that reaches its round cap runs one deadlock summary
/// turn and reaches a No-consensus gate.
#[test]
fn criterion_5_a_room_that_reaches_its_round_cap_runs_one_deadlock_summary_turn_and_reaches_a_no_consensus_gate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = split_room(SUMMARY);
    let (rooms, changes) = manager(&storage, runner.clone());

    rooms.start(project.to_str().unwrap(), &claude_seats(2, None)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    let asked = runner.asked_in(&project);
    assert_eq!(asked.iter().filter(|a| **a == Asked::Deadlock).count(), 1, "one deadlock summary turn");
    assert_eq!(asked.last(), Some(&Asked::Deadlock), "it is the last turn, after Review 3");
    assert!(!asked.contains(&Asked::Synthesis(4)), "the default round cap is 3");
    let gate = view.state.gate.clone().unwrap();
    assert_eq!(gate.facts.result, GateResult::NoConsensus);
    assert_eq!(gate.facts.rounds_run, 3);
    // The final verdicts are the last Review's, not the deadlock summary turn's
    let mut verdicts: Vec<Option<Verdict>> = gate.facts.final_verdicts.iter().map(|v| v.verdict).collect();
    verdicts.sort_by_key(|v| format!("{v:?}"));
    assert_eq!(verdicts, [Some(Verdict::Agree), Some(Verdict::Object)]);
    // The stream shows Quay's prompt and the Synthesizer's summary in full
    assert!(view.transcript.iter().any(|e| matches!(e, Entry::Prompt { phase: Phase::Deadlock, round: 3, .. })));
    assert!(view.transcript.iter().any(
        |e| matches!(e, Entry::Deadlock { round: 3, seat_id, text, .. } if seat_id == "synthesizer" && text == SUMMARY)
    ));
    // No turn runs while the room waits at the gate
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(runner.asked_in(&project).len(), asked.len(), "a run started at the gate");
    let now = rooms.room(&view.state.id.to_string()).unwrap();
    assert_eq!(now.state.status, RoomStatus::AtTheGate);
    assert!(now.state.turns.iter().all(|t| !matches!(t.state, TurnState::Queued | TurnState::Running)));
}

#[test]
fn the_deadlock_summary_holds_the_leading_draft_the_options_with_their_backers_and_the_open_objections_word_for_word() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let (rooms, changes) = manager(&storage, split_room(SUMMARY));

    rooms.start(project.to_str().unwrap(), &claude_seats(2, None)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    let gate = view.state.gate.clone().unwrap();
    let summary = gate.deadlock.clone().expect("a No-consensus gate has its deadlock summary");
    assert_eq!(summary.leading_draft, kept_plan(3), "the leading draft is the last draft, word for word");
    assert_eq!(gate.plan, kept_plan(3));
    let option = |number, title: &str, text: &str, backers: &[&str]| DeadlockOption {
        number,
        title: title.to_string(),
        text: text.to_string(),
        backers: backers.iter().map(|b| b.to_string()).collect(),
    };
    assert_eq!(
        summary.options,
        [
            option(1, "Rebuild nightly", "Rebuild once a day.", &["seat-1"]),
            option(2, "Shard the cache", "Split it.", &["seat-2", "seat-1"]),
        ]
    );
    assert_eq!(
        summary.objections,
        [Objection { seat_id: objector(&view, 3), text: "OBJECTION-ROUND-3\nVERDICT: OBJECT".to_string() }],
        "only the final round's objections, word for word"
    );
    // Saved with the room
    let saved: serde_json::Value = serde_json::from_slice(
        &std::fs::read(storage.join(view.state.id.to_string()).join("state.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(saved["gate"]["facts"]["result"], "noConsensus");
    assert_eq!(saved["gate"]["deadlock"]["leadingDraft"], kept_plan(3).as_str());
    assert_eq!(saved["gate"]["deadlock"]["options"][1]["backers"][0], "seat-2");
    assert_eq!(saved["gate"]["deadlock"]["objections"][0]["text"], "OBJECTION-ROUND-3\nVERDICT: OBJECT");
}

#[test]
fn a_consensus_gate_has_no_deadlock_summary_and_runs_no_summary_turn() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round),
        _ => "Yes.\nVERDICT: AGREE".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner.clone());
    rooms.start(project.to_str().unwrap(), &claude_seats(2, Some(serde_json::json!(1)))).unwrap();
    let view = wait_for(&changes, at_the_gate);
    let gate = view.state.gate.unwrap();
    assert_eq!(gate.facts.result, GateResult::Consensus);
    assert_eq!(gate.deadlock, None);
    std::thread::sleep(Duration::from_millis(100));
    assert!(!runner.asked_in(&project).contains(&Asked::Deadlock));
}

#[test]
fn the_round_cap_is_set_per_room_when_it_starts_and_saved_with_it() {
    let storage = TempDir::new("gc-storage");
    let runner = split_room(SUMMARY);
    let (rooms, changes) = manager(&storage, runner.clone());
    for cap in [1u32, 5] {
        let project = TempDir::new("gc-project");
        let started = rooms.start(project.to_str().unwrap(), &claude_seats(2, Some(serde_json::json!(cap)))).unwrap();
        assert_eq!(started.state.setup.round_cap, cap);
        let id = started.state.id;
        let view = wait_for(&changes, |v| v.state.id == id && at_the_gate(v));
        assert_eq!(view.state.gate.as_ref().unwrap().facts.rounds_run, cap);
        let asked = runner.asked_in(&project);
        assert!(asked.contains(&Asked::Review(cap)) && !asked.contains(&Asked::Synthesis(cap + 1)));
        assert_eq!(asked.last(), Some(&Asked::Deadlock));
        let saved: serde_json::Value =
            serde_json::from_slice(&std::fs::read(storage.join(id.to_string()).join("state.json")).unwrap()).unwrap();
        assert_eq!(saved["setup"]["roundCap"], cap);
    }
}

#[test]
fn a_round_cap_out_of_its_range_is_refused_and_starts_no_room() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = split_room(SUMMARY);
    let (rooms, _changes) = manager(&storage, runner.clone());
    for bad in [serde_json::json!(0), serde_json::json!(6), serde_json::json!("3")] {
        let err = rooms.start(project.to_str().unwrap(), &claude_seats(2, Some(bad))).unwrap_err();
        assert!(err.contains("round cap is a whole number of rounds from 1 to 5"), "{err}");
    }
    std::thread::sleep(Duration::from_millis(50));
    assert!(runner.asked_in(&project).is_empty());
    assert!(rooms.rooms().is_empty());
    assert_eq!(std::fs::read_dir(&*storage).map(|d| d.count()).unwrap_or(0), 0);
}

#[test]
fn a_deadlock_summary_without_its_shape_is_a_failed_turn_and_the_room_does_not_reach_the_gate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = split_room("Everyone disagrees.");
    let (rooms, changes) = manager(&storage, runner.clone());
    rooms.start(project.to_str().unwrap(), &claude_seats(2, Some(serde_json::json!(1)))).unwrap();
    let view = wait_for(&changes, |v| {
        v.state.phase == Phase::Deadlock && v.state.turns.iter().all(|t| t.state == TurnState::Failed)
    });

    assert_eq!(view.state.status, RoomStatus::Running);
    assert!(view.state.gate.is_none());
    let reasons: Vec<&String> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Failed { phase: Phase::Deadlock, reason, .. } => Some(reason),
            _ => None,
        })
        .collect();
    assert_eq!(reasons.len(), 1);
    assert!(reasons[0].contains("no Competing options heading"), "{}", reasons[0]);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(runner.asked_in(&project).iter().filter(|a| **a == Asked::Deadlock).count(), 1);
}

/// Spec criterion 1, word for word: A room of `p` participants and round cap `r` never runs more
/// than `p + r × (p + 1) + 1` turns before the gate, for every `p` from 2 to 9 and `r` from 1 to 5.
#[test]
fn criterion_1_a_room_of_p_participants_and_round_cap_r_never_runs_more_than_p_plus_r_times_p_plus_1_plus_1_turns() {
    let storage = TempDir::new("gc-storage");
    // Every Review answer objects, so no room ever reaches consensus and each runs its most turns
    let runner = Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(_) => "No.\nVERDICT: OBJECT".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner.clone());
    let mut started: HashMap<String, (TempDir, usize, u32)> = HashMap::new();
    for p in 2..=9usize {
        for r in 1..=5u32 {
            let project = TempDir::new("gc-project");
            let view = rooms.start(project.to_str().unwrap(), &claude_seats(p, Some(serde_json::json!(r)))).unwrap();
            started.insert(view.state.id.to_string(), (project, p, r));
        }
    }
    let mut at_gate = std::collections::HashSet::new();
    while at_gate.len() < started.len() {
        let view = changes.recv_timeout(Duration::from_secs(30)).expect("every room reaches its gate");
        if at_the_gate(&view) {
            at_gate.insert(view.state.id.to_string());
        }
    }
    std::thread::sleep(Duration::from_millis(150));
    for (project, p, r) in started.values() {
        let turns = runner.asked_in(project).len();
        let most = p + *r as usize * (p + 1) + 1;
        assert!(turns <= most, "p = {p}, r = {r}: {turns} turns, more than {most}");
        assert_eq!(turns, most, "p = {p}, r = {r}: a room that never agrees runs every turn the bound allows");
    }
}
