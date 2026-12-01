//! Synthesis, Review and the gate, through the room manager: built over a scripted fake seat
//! runner, a fake clock, a fake working-tree check and a temporary folder, and driven with the
//! commands the tab sends. No test starts a real CLI.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::slices::group_chat::adapters::{ParsedReply, Usage};
use crate::slices::group_chat::manager::RoomManager;
use crate::slices::group_chat::replies::Verdict;
use crate::slices::group_chat::room::{
    Entry, GateResult, Phase, RoomStatus, RoomView, SeatInput, SetupInput, TurnState,
};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::slices::group_chat::tree_check::{TreeSnapshot, WorkingTreeCheck};
use crate::test_support::TempDir;

/// 2026-11-30T00:00:00Z.
const NOW: i64 = 1_764_460_800_000;
const PROBLEM: &str = "Why is the build slow?";

/// Which phase a run was asked for, read from Quay's prompt.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Asked {
    Proposal,
    Synthesis(u32),
    Review(u32),
}

fn asked(prompt: &str) -> Asked {
    let round = || {
        let at = prompt.find("This is round ").expect("a round prompt names its round") + "This is round ".len();
        prompt[at..].chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap()
    };
    if prompt.starts_with("You are the Synthesizer") {
        Asked::Synthesis(round())
    } else if prompt.contains("'s Review: answer") {
        Asked::Review(round())
    } else {
        Asked::Proposal
    }
}

type Script = dyn Fn(Asked, usize) -> String + Send + Sync;

/// A seat runner that answers each run with `script`, given what the run was asked and its place
/// among that phase's runs. A first run gets a session of its own; a resumed run keeps its session.
struct Scripted {
    script: Box<Script>,
    runs: Mutex<Vec<(Asked, SeatRunRequest, String)>>,
    counts: Mutex<HashMap<Asked, usize>>,
}

impl Scripted {
    fn new(script: impl Fn(Asked, usize) -> String + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Scripted { script: Box::new(script), runs: Mutex::new(Vec::new()), counts: Mutex::new(HashMap::new()) })
    }

    /// Every run so far: what it was asked, its request and the session it answered in.
    fn runs(&self) -> Vec<(Asked, SeatRunRequest, String)> {
        self.runs.lock().unwrap().clone()
    }
}

impl SeatRunner for Scripted {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let what = asked(&request.prompt);
        let (n, session) = {
            let mut runs = self.runs.lock().unwrap();
            let mut counts = self.counts.lock().unwrap();
            let n = *counts.entry(what).and_modify(|c| *c += 1).or_insert(0);
            let session =
                request.resume.clone().unwrap_or_else(|| format!("{:08x}-0000-4000-8000-000000000000", runs.len() + 1));
            runs.push((what, request.clone(), session.clone()));
            (n, session)
        };
        let text = (self.script)(what, n);
        if text.is_empty() {
            return Err("The run failed.".to_string());
        }
        Ok(ParsedReply { text, session_id: session, usage: Usage { input_tokens: 10, output_tokens: 2, cost_usd: Some(0.01) } })
    }
}

struct CleanTree;

impl WorkingTreeCheck for CleanTree {
    fn snapshot(&self, _folder: &Path) -> Result<TreeSnapshot, String> {
        Ok(TreeSnapshot::default())
    }
}

/// A manager over `storage` whose clock reads `clock`, and the room changes it reports.
fn manager(storage: &Path, runner: Arc<Scripted>, clock: Arc<AtomicI64>) -> (RoomManager, Receiver<RoomView>) {
    let manager =
        RoomManager::new(storage.to_path_buf(), runner, Arc::new(move || clock.load(Ordering::SeqCst)), Arc::new(CleanTree));
    let (tx, rx) = channel();
    manager.on_change(move |view: &RoomView| {
        let _ = tx.send(view.clone());
    });
    (manager, rx)
}

fn claude_seats(count: usize) -> SetupInput {
    SetupInput {
        problem: PROBLEM.to_string(),
        participants: (0..count).map(|_| SeatInput { cli: "claude".into() }).collect(),
        synthesizer: None,
    }
}

fn wait_for(changes: &Receiver<RoomView>, done: impl Fn(&RoomView) -> bool) -> RoomView {
    loop {
        let view = changes.recv_timeout(Duration::from_secs(10)).expect("the room never got there");
        if done(&view) {
            return view;
        }
    }
}

fn at_rest(view: &RoomView) -> bool {
    view.state.turns.iter().all(|t| t.state != TurnState::Running)
}

/// A draft under the six headings, marked with its round.
fn draft(round: u32) -> String {
    format!(
        "## Problem\n\nThe Synthesizer's own words.\n\n## Agreed approach\n\nDRAFT-ROUND-{round}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
         ## Open disagreements\n\n- DISAGREEMENT-{round}"
    )
}

/// The draft the room keeps for `draft(round)`: Problem holds the operator's problem.
fn kept_plan(round: u32) -> String {
    format!(
        "## Problem\n\n{PROBLEM}\n\n## Agreed approach\n\nDRAFT-ROUND-{round}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone"
    )
}

/// Every seat proposes, the Synthesizer drafts, and each Review answer is `review(round, n)`.
fn room_script(review: impl Fn(u32, usize) -> String + Send + Sync + 'static) -> Arc<Scripted> {
    Scripted::new(move |what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(round) => review(round, n),
    })
}

fn at_the_gate(view: &RoomView) -> bool {
    view.state.status == RoomStatus::AtTheGate
}

fn no_more_runs_after(runner: &Scripted, count: usize) {
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(runner.runs().len(), count, "a run started after the room came to rest");
}

#[test]
fn a_room_whose_first_review_all_agrees_reaches_the_consensus_gate_with_the_draft_word_for_word() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = room_script(|_, n| format!("Looks right {n}.\nVERDICT: AGREE"));
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());

    rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    let gate = view.state.gate.clone().expect("the room at the gate has its gate");
    assert_eq!(gate.plan, kept_plan(1), "the gate plan is the agreed draft, word for word");
    assert_eq!(gate.facts.result, GateResult::Consensus);
    assert_eq!(gate.facts.rounds_run, 1);
    let verdicts: Vec<(String, Option<Verdict>)> =
        gate.facts.final_verdicts.iter().map(|v| (v.seat_id.clone(), v.verdict)).collect();
    assert_eq!(verdicts, [("seat-1".to_string(), Some(Verdict::Agree)), ("seat-2".to_string(), Some(Verdict::Agree))]);
    // Proposals, one Synthesis, one Review: no extra write-up turn, and no turn at the gate
    let asked: Vec<Asked> = runner.runs().iter().map(|r| r.0).collect();
    assert_eq!(asked.iter().filter(|a| **a == Asked::Proposal).count(), 2);
    assert_eq!(asked.iter().filter(|a| **a == Asked::Synthesis(1)).count(), 1);
    assert_eq!(asked.iter().filter(|a| **a == Asked::Review(1)).count(), 2);
    no_more_runs_after(&runner, 5);
    // The gate is saved with the room, as data no model touches
    let saved: serde_json::Value = serde_json::from_slice(
        &std::fs::read(storage.join(view.state.id.to_string()).join("state.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(saved["status"], "atTheGate");
    assert_eq!(saved["gate"]["plan"], kept_plan(1).as_str());
    assert_eq!(saved["gate"]["facts"]["result"], "consensus");
    assert_eq!(saved["gate"]["facts"]["roundsRun"], 1);
}

#[test]
fn the_synthesizer_runs_on_the_team_cli_gets_every_proposal_by_seat_name_and_gives_no_verdict() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = room_script(|_, _| "Yes.\nVERDICT: AGREE".to_string());
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));

    rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    assert_eq!(view.state.synthesizer.name, "Synthesizer");
    assert_eq!(view.state.synthesizer.cli, view.state.seats[0].cli);
    let runs = runner.runs();
    let (_, synthesis, _) = runs.iter().find(|r| r.0 == Asked::Synthesis(1)).unwrap();
    let proposals: HashMap<String, String> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Reply { phase: Phase::Proposals, seat_id, text, .. } => Some((seat_id.clone(), text.clone())),
            _ => None,
        })
        .collect();
    assert_eq!(proposals.len(), 2);
    for seat in &view.state.seats {
        let labelled = format!("### {}\n\n{}", seat.name, proposals[&seat.id]);
        assert!(synthesis.prompt.contains(&labelled), "missing {labelled:?}");
    }
    // The Synthesizer is no participant: it has no verdict and is in no Review
    assert!(view.state.gate.unwrap().facts.final_verdicts.iter().all(|v| v.seat_id != "synthesizer"));
    assert_eq!(runs.iter().filter(|r| matches!(r.0, Asked::Review(_))).count(), 2);
}

#[test]
fn each_later_run_resumes_the_seats_own_session_and_is_not_sent_its_own_history_again() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Round 1 has an objection, so the room runs a second round
    let runner = room_script(|round, n| match (round, n) {
        (1, 0) => "Missing tests.\nVERDICT: OBJECT".to_string(),
        _ => "Yes.\nVERDICT: AGREE".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));

    rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();
    let view = wait_for(&changes, at_the_gate);
    assert_eq!(view.state.gate.as_ref().unwrap().facts.rounds_run, 2);

    let runs = runner.runs();
    let first_sessions: Vec<&String> = runs.iter().filter(|r| r.1.resume.is_none()).map(|r| &r.2).collect();
    // Two proposals and the Synthesizer's first draft start sessions; nothing else does
    assert_eq!(first_sessions.len(), 3);
    for (what, request, _) in runs.iter().filter(|r| r.1.resume.is_some()) {
        let resumed = request.resume.as_ref().unwrap();
        assert!(first_sessions.contains(&resumed), "{what:?} resumed a session no seat had");
        match what {
            Asked::Synthesis(_) => assert_eq!(Some(resumed), view.state.synthesizer.session_id.as_ref()),
            _ => assert!(view.state.seats.iter().any(|s| s.session_id.as_ref() == Some(resumed))),
        }
    }
    for (what, request, _) in &runs {
        match what {
            Asked::Review(_) => assert!(!request.prompt.contains("PROPOSAL-"), "a Review was sent the proposals"),
            Asked::Synthesis(2) => {
                assert!(!request.prompt.contains("DRAFT-ROUND-1"), "the Synthesizer was sent its own draft");
                assert!(!request.prompt.contains("PROPOSAL-"), "the Synthesizer was sent the proposals again");
            }
            _ => {}
        }
    }
}

#[test]
fn a_review_prompt_carries_the_draft_and_the_other_seats_last_objections_by_seat_name() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = room_script(|round, n| match (round, n) {
        (1, 0) => "OBJECTION-TEXT\nVERDICT: OBJECT".to_string(),
        _ => "AGREEMENT-TEXT\nVERDICT: AGREE".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));

    rooms.start(project.to_str().unwrap(), &claude_seats(3)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    let objector = view
        .transcript
        .iter()
        .find_map(|e| match e {
            Entry::Reply { phase: Phase::Review, round: 1, verdict: Some(Verdict::Object), seat_id, .. } => Some(seat_id.clone()),
            _ => None,
        })
        .unwrap();
    let seat = view.state.seats.iter().find(|s| s.id == objector).unwrap();
    let name = &seat.name;
    let runs = runner.runs();
    let review_2: Vec<&SeatRunRequest> = runs.iter().filter(|r| r.0 == Asked::Review(2)).map(|r| &r.1).collect();
    assert_eq!(review_2.len(), 3);
    for request in &review_2 {
        assert!(request.prompt.contains(&kept_plan(2)), "the Review carries the current draft");
        assert!(request.prompt.contains("The open disagreements:\n\n- DISAGREEMENT-2"));
        assert!(request.prompt.contains("In round 1's Review, 2 seats agreed."));
        assert!(!request.prompt.contains("AGREEMENT-TEXT"), "agreements are a count");
        let own = request.resume == seat.session_id;
        let carries_objection = request.prompt.contains(&format!("### {name}\n\nOBJECTION-TEXT\nVERDICT: OBJECT"));
        assert_eq!(carries_objection, !own, "only the other seats get the objection; its own session holds it");
        if own {
            assert!(request.prompt.contains("No other seat objected."), "{}", request.prompt);
        }
    }
    // The stream shows every prompt Quay sent word for word: the room's, and the objector's own
    let prompts: Vec<(&Option<String>, &String)> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Prompt { phase: Phase::Review, round: 2, seat_id, text, .. } => Some((seat_id, text)),
            _ => None,
        })
        .collect();
    assert_eq!(prompts.len(), 2);
    assert!(prompts.iter().any(|(to, text)| to.is_none() && text.contains("OBJECTION-TEXT")));
    assert!(prompts.iter().any(|(to, text)| **to == Some(objector.clone()) && !text.contains("OBJECTION-TEXT")));
    let (_, synthesis_2, _) = runs.iter().find(|r| r.0 == Asked::Synthesis(2)).unwrap();
    assert!(synthesis_2.prompt.contains(&format!("### {name} (OBJECT)\n\nOBJECTION-TEXT")));
    assert_eq!(synthesis_2.prompt.matches("AGREEMENT-TEXT").count(), 2, "the Synthesizer gets every answer");
}

/// Spec criterion 4, word for word: Review 1 with every answer AGREE and at least two-thirds
/// answering reaches a Consensus gate. The same answers below quorum don't.
#[test]
fn criterion_4_review_1_all_agree_with_two_thirds_answering_reaches_consensus_and_below_quorum_does_not() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Two AGREE answers and one unreadable turn: 2 of 3 answered, which is the quorum
    let runner = room_script(|_, n| if n == 0 { "I think so.".to_string() } else { "Yes.\nVERDICT: AGREE".to_string() });
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    rooms.start(project.to_str().unwrap(), &claude_seats(3)).unwrap();
    let view = wait_for(&changes, at_the_gate);
    let facts = view.state.gate.unwrap().facts;
    assert_eq!((facts.result, facts.rounds_run), (GateResult::Consensus, 1));
    assert_eq!(facts.final_verdicts.iter().filter(|v| v.verdict.is_none()).count(), 1, "the unreadable turn is no answer");

    // The same two AGREE answers in a room of 4: 2 of 4 answered, below the quorum of 3
    let project = TempDir::new("gc-project");
    let below = room_script(|round, n| match (round, n) {
        (1, 0 | 1) => "I think so.".to_string(),
        _ => "Yes.\nVERDICT: AGREE".to_string(),
    });
    let (rooms, changes) = manager(&storage, below.clone(), Arc::new(AtomicI64::new(NOW)));
    rooms.start(project.to_str().unwrap(), &claude_seats(4)).unwrap();
    let after_review_1 = wait_for(&changes, |v| v.state.phase == Phase::Synthesis && v.state.round == 2);
    assert_eq!(after_review_1.state.status, RoomStatus::Running, "below quorum the room goes on to another round");
    assert!(after_review_1.state.gate.is_none());
    let view = wait_for(&changes, at_the_gate);
    assert_eq!(view.state.gate.unwrap().facts.rounds_run, 2);
}

#[test]
fn a_review_reply_without_its_verdict_line_is_an_unreadable_turn_shown_in_full() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = room_script(|_, n| if n == 0 { "VERDICT: AGREE\nThanks!".to_string() } else { "Yes.\nVERDICT: AGREE".to_string() });
    let (rooms, changes) = manager(&storage, runner, Arc::new(AtomicI64::new(NOW)));
    rooms.start(project.to_str().unwrap(), &claude_seats(3)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    let unreadable: Vec<(String, Option<Verdict>)> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Reply { phase: Phase::Review, text, verdict, .. } if text.ends_with("Thanks!") => Some((text.clone(), *verdict)),
            _ => None,
        })
        .collect();
    assert_eq!(unreadable, [("VERDICT: AGREE\nThanks!".to_string(), None)]);
}

#[test]
fn a_room_that_has_not_agreed_after_3_rounds_goes_to_the_gate_marked_no_consensus_with_its_last_draft() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = room_script(|_, n| if n == 0 { "No.\nVERDICT: OBJECT".to_string() } else { "Yes.\nVERDICT: AGREE".to_string() });
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    let gate = view.state.gate.unwrap();
    assert_eq!(gate.facts.result, GateResult::NoConsensus);
    assert_eq!(gate.facts.rounds_run, 3);
    assert_eq!(gate.plan, kept_plan(3));
    let mut verdicts: Vec<Option<Verdict>> = gate.facts.final_verdicts.iter().map(|v| v.verdict).collect();
    verdicts.sort_by_key(|v| format!("{v:?}"));
    assert_eq!(verdicts, [Some(Verdict::Agree), Some(Verdict::Object)]);
    // 2 proposals, then a Synthesis and 2 Reviews in each of 3 rounds; no further turn
    no_more_runs_after(&runner, 2 + 3 * 3);
}

#[test]
fn a_draft_with_a_heading_missing_is_a_failed_turn_and_no_review_starts() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Synthesis(round) => draft(round).replace("## Rationale", "Rationale"),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();
    let view = wait_for(&changes, |v| v.state.phase == Phase::Synthesis && at_rest(v));

    assert_eq!(view.state.turns.iter().map(|t| t.state).collect::<Vec<_>>(), [TurnState::Failed]);
    let reasons: Vec<&String> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Failed { phase: Phase::Synthesis, reason, .. } => Some(reason),
            _ => None,
        })
        .collect();
    assert_eq!(reasons.len(), 1);
    assert!(reasons[0].contains("no Rationale heading"), "{}", reasons[0]);
    assert!(view.state.draft.is_none());
    no_more_runs_after(&runner, 3);
}

#[test]
fn a_reply_over_its_cap_is_shown_in_full_relayed_cut_and_its_verdict_read_before_the_cut() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let long_proposal = "word ".repeat(1_200);
    let long_answer = format!("{}\nVERDICT: AGREE", "reason ".repeat(450));
    let long_draft = draft(1).replace("DRAFT-ROUND-1", &"plan ".repeat(2_500));
    let (proposal, answer, plan) = (long_proposal.clone(), long_answer.clone(), long_draft.clone());
    let runner = Scripted::new(move |what, _| match what {
        Asked::Proposal => proposal.clone(),
        Asked::Synthesis(_) => plan.clone(),
        Asked::Review(_) => answer.clone(),
    });
    let (rooms, changes) = manager(&storage, runner.clone(), Arc::new(AtomicI64::new(NOW)));
    rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    // The stream keeps every reply whole
    let shown: Vec<&String> = view.transcript.iter().filter_map(|e| match e { Entry::Reply { text, .. } => Some(text), _ => None }).collect();
    assert!(shown.iter().filter(|t| **t == &long_proposal).count() == 2 && shown.iter().filter(|t| **t == &long_answer).count() == 2);
    // The verdict was read before any cut: both answers count and the room agreed
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::Consensus);
    // The Synthesizer got each proposal cut at 1,000 words with Quay's marker
    let runs = runner.runs();
    let synthesis = &runs.iter().find(|r| r.0 == Asked::Synthesis(1)).unwrap().1.prompt;
    assert_eq!(synthesis.matches("[Quay cut this copy here").count(), 2);
    assert!(!synthesis.contains(&long_proposal));
    // A Synthesis draft is never cut
    let review = &runs.iter().find(|r| r.0 == Asked::Review(1)).unwrap().1.prompt;
    assert!(review.contains(&view.state.gate.unwrap().plan));
    assert!(!review.contains("[Quay cut this copy here"));
}

#[test]
fn discard_ends_the_room_as_discarded_and_keeps_the_transcript_and_the_plan() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = room_script(|_, _| "Yes.\nVERDICT: AGREE".to_string());
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    let started = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap();
    let id = started.state.id.to_string();
    let at_gate = wait_for(&changes, at_the_gate);

    clock.store(NOW + 60_000, Ordering::SeqCst);
    let discarded = rooms.discard(&id).unwrap();
    assert_eq!(discarded.state.status, RoomStatus::Discarded);
    assert_eq!(discarded.state.status_since_ms, NOW + 60_000);
    assert_eq!(discarded.state.gate, at_gate.state.gate, "the plan and the facts are kept");
    assert_eq!(discarded.transcript, at_gate.transcript, "the transcript is kept");
    assert_eq!(wait_for(&changes, |v| v.state.status == RoomStatus::Discarded), discarded, "the change is reported");
    assert_eq!(rooms.room(&id).unwrap(), discarded);

    let folder = storage.join(&id);
    let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("state.json")).unwrap()).unwrap();
    assert_eq!(saved["status"], "discarded");
    assert_eq!(saved["gate"]["plan"], kept_plan(1).as_str());
    assert!(folder.join("transcript.jsonl").is_file());

    // Discarded is final, and no run starts
    assert!(rooms.discard(&id).unwrap_err().contains("only at the gate"));
    no_more_runs_after(&runner, 5);
}

#[test]
fn discard_is_refused_before_the_gate_and_for_an_id_quay_did_not_make() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // The Synthesizer fails, so the room rests in Synthesis, short of the gate
    let runner = Scripted::new(|what, n| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        _ => String::new(),
    });
    let (rooms, changes) = manager(&storage, runner, Arc::new(AtomicI64::new(NOW)));
    let id = rooms.start(project.to_str().unwrap(), &claude_seats(2)).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.phase == Phase::Synthesis && at_rest(v));

    assert!(rooms.discard(&id).unwrap_err().contains("only at the gate"));
    assert_eq!(rooms.room(&id).unwrap().state.status, RoomStatus::Running);
    assert!(rooms.discard("../x").unwrap_err().contains("is not a Group chat room id"));
}
