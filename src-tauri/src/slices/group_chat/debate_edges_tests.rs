//! The Debate when things go wrong or the operator steps in, through the room manager: sitting out
//! and benching, too few answers, interjections, the budget pause, Go to the gate now, Pause,
//! Resume, Stop, Quay stopping and the working-tree check. Built over a scripted fake seat runner,
//! a fake clock, a fake working-tree check and a temporary folder, and driven with the commands the
//! tab sends. No test starts a real CLI.
//!
//! Seat runs start in parallel, so no test assumes which seat's run starts first: a script answers
//! by what a run was asked and by the seat its prompt names.

use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use crate::slices::group_chat::adapters::ParsedReply;
use crate::slices::group_chat::debate::NO_PROPOSAL;
use crate::slices::group_chat::export::ExportKind;
use crate::slices::group_chat::gate_plan::PlanChoice;
use crate::slices::group_chat::room::{
    Entry, GateResult, PauseReason, Phase, RoomStatus, RoomView, SeatInput, SetupInput, TurnState,
};
use crate::slices::group_chat::seat_runner::{SeatRunRequest, SeatRunner};
use crate::slices::group_chat::store::STATE_FILE;
use crate::test_support::TempDir;

use super::test_fakes::{FakeTree, NOW};
use super::test_support::{claude_seats, wait_for, watched_manager_over, Asked, Scripted};
use super::RoomManager;

const SECOND: i64 = 1_000;

/// What Quay's corrective re-prompt starts with.
const REPROMPT: &str = "Quay couldn't read your last reply";

/// `count` Claude participants with the Debate round on and one round. The participant named in
/// `perspectives` gets that perspective, so its Proposals prompt can be told from the others'.
fn debating(count: usize, perspectives: &[(usize, &str)]) -> SetupInput {
    let mut setup = SetupInput { debate: true, round_cap: Some(serde_json::json!(1)), ..claude_seats(count) };
    for (at, perspective) in perspectives {
        setup.participants[*at] = SeatInput { cli: "claude".into(), perspective: Some((*perspective).to_string()), flags: None };
    }
    setup
}

/// A draft under the six headings, marked with its round.
fn draft(round: u32) -> String {
    format!(
        "## Problem\n\nx\n\n## Agreed approach\n\nDRAFT-ROUND-{round}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
         ## Open disagreements\n\nNone"
    )
}

/// The seats a Debate prompt lets its seat address, as the prompt lists them.
fn addressable(prompt: &str) -> Vec<&str> {
    let at = prompt.find("and no other: ").expect("a Debate prompt lists the seats it may address") + "and no other: ".len();
    let rest = &prompt[at..];
    rest[..rest.find('.').unwrap()].split(", ").flat_map(|part| part.split(" and ")).collect()
}

/// The seat name a prompt gives its seat.
fn own_name(prompt: &str) -> &str {
    let at = prompt.find("your name is ").expect("a prompt names its seat") + "your name is ".len();
    let rest = &prompt[at..];
    &rest[..rest.find(['.', ',']).unwrap()]
}

/// A Debate reply to the first seat `prompt` lets its seat address.
fn debate_reply(prompt: &str) -> String {
    format!("## To {}\n\n- Objection: OBJECTION-FROM-{}.", addressable(prompt)[0], own_name(prompt))
}

/// What a well-behaved seat answers. The scripted runner reads a corrective re-prompt as a
/// proposal, so a test that re-prompts scripts the answer itself.
fn good(what: Asked, n: usize, prompt: &str) -> String {
    match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Debate => debate_reply(prompt),
        Asked::Synthesis(1) if prompt.contains("Debate outcome") => {
            format!("{}\n\n## Debate outcome\n\nChanged the draft:\n- None\nStill unresolved:\n- None", draft(1))
        }
        Asked::Synthesis(round) => draft(round),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    }
}

fn manager(storage: &Path, runner: Arc<dyn SeatRunner>, clock: Arc<AtomicI64>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager_over(storage, runner, Arc::new(move || clock.load(Ordering::SeqCst)), Arc::new(FakeTree::default()))
}

fn at_the_gate(view: &RoomView) -> bool {
    view.state.status == RoomStatus::AtTheGate
}

fn seat_named<'a>(view: &'a RoomView, name: &str) -> &'a str {
    &view.state.seats.iter().find(|s| s.name == name).expect("a seat of that name").id
}

/// The Debate prompts the stream shows, each with its seat's id.
fn debate_prompts(view: &RoomView) -> Vec<(String, String)> {
    view.transcript
        .iter()
        .filter_map(|entry| match entry {
            Entry::Prompt { phase: Phase::Debate, seat_id: Some(seat), text, .. } => Some((seat.clone(), text.clone())),
            _ => None,
        })
        .collect()
}

/// The seats whose Debate reply the stream shows.
fn debate_replies(view: &RoomView) -> Vec<String> {
    view.transcript
        .iter()
        .filter_map(|entry| match entry {
            Entry::Reply { phase: Phase::Debate, seat_id, .. } => Some(seat_id.clone()),
            _ => None,
        })
        .collect()
}

/// The first draft's prompt.
fn synthesis_1(view: &RoomView) -> String {
    view.transcript
        .iter()
        .find_map(|entry| match entry {
            Entry::Prompt { phase: Phase::Synthesis, round: 1, text, .. } => Some(text.clone()),
            _ => None,
        })
        .expect("a first draft was asked for")
}

fn sat_out(view: &RoomView, phase: Phase) -> Vec<String> {
    view.transcript
        .iter()
        .filter_map(|entry| match entry {
            Entry::SatOut { phase: p, seat_id, .. } if *p == phase => Some(seat_id.clone()),
            _ => None,
        })
        .collect()
}

fn failures(view: &RoomView) -> usize {
    view.transcript.iter().filter(|e| matches!(e, Entry::Failed { .. })).count()
}

fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

#[test]
fn a_seat_that_sat_out_proposals_answers_the_debate_told_it_made_no_proposal_and_no_seat_may_address_it() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Quiet fails both runs of its proposal
    let runner = Scripted::reading(|what, n, prompt| match what {
        Asked::Proposal if prompt.contains("Your perspective: Quiet") => String::new(),
        _ => good(what, n, prompt),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    rooms.start(project.to_str().unwrap(), &debating(3, &[(2, "Quiet")])).unwrap();
    wait_for(&changes, |v| failures(v) == 1);
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    let view = wait_for(&changes, at_the_gate);

    let quiet = seat_named(&view, "Quiet").to_string();
    assert_eq!(sat_out(&view, Phase::Proposals), std::slice::from_ref(&quiet));
    let prompts = debate_prompts(&view);
    assert_eq!(prompts.len(), 3, "the seat that sat out still gets a Debate turn");
    for (seat, prompt) in &prompts {
        assert!(!addressable(prompt).contains(&"Quiet"), "{prompt}");
        assert!(!prompt.contains("### Quiet"), "{prompt}");
        assert_eq!(prompt.contains(NO_PROPOSAL), *seat == quiet, "{prompt}");
    }
    let quiet_prompt = &prompts.iter().find(|(seat, _)| *seat == quiet).unwrap().1;
    assert_eq!(addressable(quiet_prompt), ["Claude 1", "Claude 2"]);
    assert_eq!(debate_replies(&view).len(), 3);
    let seat = view.state.seats.iter().find(|s| s.id == quiet).unwrap();
    assert!(!seat.benched && seat.sit_outs_in_a_row == 0, "answering the Debate ends its run of sit-outs");
}

#[test]
fn a_seat_that_sits_out_proposals_and_the_debate_is_benched_before_synthesis_1_which_names_it_as_silent() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Quiet fails every run of its proposal and of its Debate reply
    let runner = Scripted::reading(|what, n, prompt| match what {
        Asked::Proposal if prompt.contains("Your perspective: Quiet") => String::new(),
        Asked::Debate if prompt.contains(NO_PROPOSAL) => String::new(),
        _ => good(what, n, prompt),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    rooms.start(project.to_str().unwrap(), &debating(3, &[(2, "Quiet")])).unwrap();
    wait_for(&changes, |v| failures(v) == 1);
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    wait_for(&changes, |v| failures(v) == 3);
    clock.store(NOW + 60 * SECOND, Ordering::SeqCst);
    let view = wait_for(&changes, at_the_gate);

    let quiet = seat_named(&view, "Quiet").to_string();
    assert_eq!(sat_out(&view, Phase::Debate), std::slice::from_ref(&quiet));
    let benched = view.transcript.iter().position(|e| matches!(e, Entry::Benched { phase: Phase::Debate, seat_id, .. } if *seat_id == quiet));
    let drafted = view.transcript.iter().position(|e| matches!(e, Entry::Prompt { phase: Phase::Synthesis, round: 1, .. }));
    assert!(benched.unwrap() < drafted.unwrap(), "benched before Synthesis 1");
    let synthesis = synthesis_1(&view);
    assert!(synthesis.contains("No Debate reply came from Quiet."), "{synthesis}");
    assert!(synthesis.contains("Their silence is not agreement"), "{synthesis}");
    // The benched seat gets no Review turn either
    assert_eq!(runner.asked_in(&project).iter().filter(|a| **a == Asked::Review(1)).count(), 2);
}

#[test]
fn a_benched_seat_gets_no_debate_turn() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Late and Quiet fail their proposals, which pauses the room before the Debate. Nothing a
    // room does benches a seat before the Debate: Proposals is its first phase, and a sit-out
    // that Resume runs again isn't counted twice. So the test benches Quiet in the saved room
    let runner = Scripted::reading(|what, n, prompt| match what {
        Asked::Proposal if prompt.contains("Your perspective: Late") || prompt.contains("Your perspective: Quiet") => String::new(),
        _ => good(what, n, prompt),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (first, changes) = manager(&storage, runner, clock.clone());
    let id = first.start(project.to_str().unwrap(), &debating(3, &[(1, "Late"), (2, "Quiet")])).unwrap().state.id.to_string();
    wait_for(&changes, |v| failures(v) == 2);
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    let paused = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(paused.state.pause_reason, Some(PauseReason::TooFewAnswers));
    drop(first);
    let saved = storage.join(&id).join(STATE_FILE);
    let mut state: serde_json::Value = serde_json::from_slice(&std::fs::read(&saved).unwrap()).unwrap();
    state["seats"][2]["benched"] = true.into();
    std::fs::write(&saved, serde_json::to_vec(&state).unwrap()).unwrap();

    let runner = Scripted::reading(good);
    let (rooms, changes) = manager(&storage, runner.clone(), clock);
    rooms.resume(&id).unwrap();
    let view = wait_for(&changes, at_the_gate);

    let quiet = seat_named(&view, "Quiet").to_string();
    assert!(view.state.seats.iter().find(|s| s.id == quiet).unwrap().benched);
    let asked = runner.asked_in(&project);
    assert_eq!(asked.iter().filter(|a| **a == Asked::Proposal).count(), 1, "only Late's proposal ran again");
    assert_eq!(asked.iter().filter(|a| **a == Asked::Debate).count(), 2, "no Debate run for the benched seat");
    assert!(!debate_replies(&view).contains(&quiet));
    let synthesis = synthesis_1(&view);
    assert!(synthesis.contains("No Debate reply came from Quiet."), "{synthesis}");
}

#[test]
fn too_few_debate_answers_pause_the_room_and_resume_reruns_the_failed_debate_turns_with_no_more_than_p_debate_turns() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Before Resume, Claude 1's Debate reply addresses itself and so does its re-prompted reply,
    // and both runs of Claude 2's fail; Claude 3 answers. After Resume every seat answers
    let resumed = Arc::new(Mutex::new(false));
    let after = resumed.clone();
    let runner = Scripted::reading(move |what, n, prompt| {
        let resumed = *after.lock().unwrap();
        match what {
            Asked::Proposal if prompt.starts_with(REPROMPT) => "## To Claude 1\n\n- Objection: me.".to_string(),
            Asked::Debate if !resumed && own_name(prompt) == "Claude 1" => "## To Claude 1\n\n- Objection: me.".to_string(),
            Asked::Debate if !resumed && own_name(prompt) == "Claude 2" => String::new(),
            _ => good(what, n, prompt),
        }
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    let id = rooms.start(project.to_str().unwrap(), &debating(3, &[])).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.transcript.iter().any(|e| matches!(e, Entry::Failed { phase: Phase::Debate, retry_at_ms: Some(_), .. })));
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);

    let paused = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(paused.state.pause_reason, Some(PauseReason::TooFewAnswers));
    assert_eq!(paused.state.phase, Phase::Debate);
    assert!(paused.transcript.iter().any(|e| matches!(e, Entry::Paused { phase: Phase::Debate, reason: PauseReason::TooFewAnswers, .. })));
    sleep(150);
    assert!(!runner.asked_in(&project).contains(&Asked::Synthesis(1)), "a Debate with one answer went on");

    *resumed.lock().unwrap() = true;
    rooms.resume(&id).unwrap();
    let view = wait_for(&changes, at_the_gate);

    let one = seat_named(&view, "Claude 1").to_string();
    let two = seat_named(&view, "Claude 2").to_string();
    let mut replied = debate_replies(&view);
    replied.sort();
    assert_eq!(replied.len(), 3, "the failed Debate turns ran again and answered");
    assert!(replied.contains(&one) && replied.contains(&two));
    // One Debate turn per participant across the re-prompt, the retry and the Resume
    let prompts = debate_prompts(&view);
    assert_eq!(prompts.len(), 3, "{prompts:?}");
    let runs = runner.runs();
    let rerun: Vec<&SeatRunRequest> = runs.iter().filter(|(a, _, _)| *a == Asked::Debate).map(|(_, r, _)| r).collect();
    // Claude 1: its run and its rerun; Claude 2: its run, its retry and its rerun; Claude 3: its run
    assert_eq!(rerun.len(), 6);
    for (seat, prompt) in &prompts {
        let name = &view.state.seats.iter().find(|s| s.id == *seat).unwrap().name;
        let sent = rerun.iter().filter(|r| own_name(&r.prompt) == name.as_str()).count();
        assert!(sent <= 3, "{name} ran {sent} Debate runs");
        assert!(rerun.iter().filter(|r| own_name(&r.prompt) == name.as_str()).all(|r| r.prompt == *prompt), "a rerun sends the phase's own prompt");
    }
}

#[test]
fn an_interjection_sent_during_proposals_in_a_debate_room_starts_every_debate_prompt() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Slow's first proposal fails, which holds the room in Proposals until its retry
    let failed = Arc::new(Mutex::new(false));
    let runner = Scripted::reading(move |what, n, prompt| match what {
        Asked::Proposal if prompt.contains("Your perspective: Slow") && !std::mem::replace(&mut *failed.lock().unwrap(), true) => {
            String::new()
        }
        _ => good(what, n, prompt),
    });
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock.clone());
    let id = rooms.start(project.to_str().unwrap(), &debating(3, &[(2, "Slow")])).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.turns.iter().any(|t| t.state == TurnState::Retrying));
    let sent = rooms.interject(&id, "Mind the cache.").unwrap();
    assert!(sent.transcript.iter().any(|e| matches!(e, Entry::Interjection { phase: Phase::Debate, round: 0, .. })), "it joins the Debate");
    clock.store(NOW + 30 * SECOND, Ordering::SeqCst);
    let view = wait_for(&changes, at_the_gate);

    let start = "A message from the operator, word for word:\n\nMind the cache.\n\n---\n\n";
    let prompts = debate_prompts(&view);
    assert_eq!(prompts.len(), 3);
    assert!(prompts.iter().all(|(_, prompt)| prompt.starts_with(start)), "{prompts:?}");
    let runs = runner.runs();
    let sent: Vec<&SeatRunRequest> = runs.iter().filter(|(a, _, _)| *a == Asked::Debate).map(|(_, r, _)| r).collect();
    assert!(sent.iter().all(|r| r.prompt.starts_with(start)));
    assert!(!synthesis_1(&view).contains("Mind the cache."), "the Debate took the message");
}

/// A seat runner that answers as `Scripted` does, at $1 a run, and holds each answer until the
/// test lets it through, in the order the runs started.
struct Gated {
    script: Arc<Scripted>,
    started: Mutex<usize>,
    open: Mutex<usize>,
    changed: Condvar,
}

impl Gated {
    fn new(script: Arc<Scripted>, open: usize) -> Arc<Self> {
        Arc::new(Gated { script, started: Mutex::new(0), open: Mutex::new(open), changed: Condvar::new() })
    }

    /// Lets the first `count` runs answer.
    fn let_through(&self, count: usize) {
        *self.open.lock().unwrap() = count;
        self.changed.notify_all();
    }

    fn started(&self) -> usize {
        *self.started.lock().unwrap()
    }

    fn wait_for_runs(&self, count: usize) {
        for _ in 0..500 {
            if self.started() >= count {
                return;
            }
            sleep(10);
        }
        panic!("only {} of {count} runs started", self.started());
    }

    fn no_more_runs_after(&self, count: usize) {
        sleep(150);
        assert_eq!(self.started(), count, "a run started while it shouldn't");
    }
}

impl SeatRunner for Gated {
    fn run(&self, request: SeatRunRequest) -> Result<ParsedReply, String> {
        let n = {
            let mut started = self.started.lock().unwrap();
            *started += 1;
            *started - 1
        };
        // Scripted reports each session's running total at $0.01 a run
        let reply = self.script.run(request).map(|mut reply| {
            reply.usage.cost_usd = reply.usage.cost_usd.map(|usd| (usd * 100.0).round());
            reply
        });
        let mut open = self.open.lock().unwrap();
        while n >= *open {
            open = self.changed.wait_timeout(open, Duration::from_millis(10)).unwrap().0;
        }
        reply
    }
}

/// Six seats, so that five Debate runs take the pool's slots and one waits for a slot, and a
/// budget of `budget` dollars, against $1 a run.
fn six_debating(budget: f64) -> SetupInput {
    SetupInput { budget: Some(serde_json::json!(budget)), ..debating(6, &[]) }
}

/// Starts a six-seat debate room whose proposals all answer and whose Debate runs wait, and
/// returns its id once five Debate runs are under way.
fn mid_debate(rooms: &RoomManager, project: &Path, runner: &Gated, budget: f64) -> String {
    runner.let_through(6);
    let id = rooms.start(project.to_str().unwrap(), &six_debating(budget)).unwrap().state.id.to_string();
    runner.wait_for_runs(11);
    runner.no_more_runs_after(11);
    id
}

fn is_paused_at_budget(view: &RoomView) -> bool {
    view.state.status == RoomStatus::Paused && view.state.pause_reason == Some(PauseReason::Budget)
}

#[test]
fn the_budget_reached_mid_debate_lets_running_turns_finish_and_holds_the_queued_one() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new(Scripted::reading(good), 0);
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock);
    mid_debate(&rooms, &project, &runner, 6.5);

    runner.let_through(12);
    let paused = wait_for(&changes, is_paused_at_budget);
    assert_eq!(paused.state.phase, Phase::Debate);
    runner.let_through(usize::MAX);
    let view = wait_for(&changes, |v| v.state.turns.iter().filter(|t| t.state == TurnState::Answered).count() == 5);

    assert!(is_paused_at_budget(&view));
    assert_eq!(view.state.turns.iter().filter(|t| t.state == TurnState::Queued).count(), 1, "held, never started");
    runner.no_more_runs_after(11);
    assert_eq!(debate_replies(&view).len(), 5, "the running turns finished and kept their replies");
}

#[test]
fn go_to_the_gate_now_mid_debate_drops_the_queued_turn_and_drafts_from_the_replies_that_arrived() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new(Scripted::reading(good), 0);
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock);
    let id = mid_debate(&rooms, &project, &runner, 6.5);
    runner.let_through(12);
    wait_for(&changes, is_paused_at_budget);

    // Four Debate turns are still running when the operator goes to the gate
    rooms.go_to_gate_now(&id).unwrap();
    runner.let_through(usize::MAX);
    let view = wait_for(&changes, at_the_gate);

    assert_eq!(runner.started(), 12, "six proposals, five Debate replies and the closing turn");
    let replied = debate_replies(&view);
    assert_eq!(replied.len(), 5);
    let dropped: Vec<&str> =
        view.state.seats.iter().filter(|s| !replied.contains(&s.id)).map(|s| s.name.as_str()).collect();
    assert_eq!(dropped.len(), 1);
    let synthesis = synthesis_1(&view);
    assert!(synthesis.contains("The Debate replies, word for word:"), "{synthesis}");
    assert_eq!(synthesis.matches("- Objection: OBJECTION-FROM-").count(), 5, "{synthesis}");
    assert!(synthesis.contains(&format!("No Debate reply came from {}.", dropped[0])), "{synthesis}");
    assert!(synthesis.contains("`## Debate outcome`"), "{synthesis}");
    let gate = view.state.gate.as_ref().unwrap();
    assert_eq!(gate.facts.result, GateResult::NoConsensus);
    assert_eq!(gate.facts.rounds_run, 0);
    assert!(gate.plan.contains("DRAFT-ROUND-1"));
    assert!(!gate.plan.contains("Debate outcome"));
    let outcome = gate.facts.debate_outcome.as_ref().expect("gate facts hold Debate outcome");
    assert!(outcome.any_replied);
    assert_eq!(outcome.no_reply.len(), 1);
}

/// The transcript export of a room that went to its gate from the Debate, whose operator then sent
/// `edit` of the first draft to Review: both drafts are round 1's.
fn export_after_sending_to_review(edit: &str) -> String {
    let project = TempDir::new("gc-project");
    let elsewhere = TempDir::new("gc-elsewhere");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new(Scripted::reading(good), 0);
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock);
    let id = mid_debate(&rooms, &project, &runner, 6.5);
    runner.let_through(12);
    wait_for(&changes, is_paused_at_budget);
    rooms.go_to_gate_now(&id).unwrap();
    runner.let_through(usize::MAX);
    wait_for(&changes, at_the_gate);

    rooms.set_budget(&id, None).unwrap();
    rooms.choose_plan(&id, PlanChoice::LeadingDraft).unwrap();
    rooms.save_plan_edit(&id, edit).unwrap();
    rooms.send_to_review(&id).unwrap();
    let view = wait_for(&changes, |v| at_the_gate(v) && v.state.extra_rounds == 1);
    let drafts = view.transcript.iter().filter(|e| matches!(e, Entry::Draft { round: 1, .. })).count();
    assert_eq!(drafts, 2, "the Synthesizer's draft and the operator's are both round 1's");

    let file = elsewhere.join("transcript.md");
    rooms.export_to(&id, ExportKind::Transcript, &file).unwrap();
    std::fs::read_to_string(&file).unwrap()
}

#[test]
fn the_export_gives_an_operators_round_1_draft_no_debate_outcome_of_quays_own() {
    let markdown = export_after_sending_to_review(&draft(1).replace("DRAFT-ROUND-1", "OPERATOR-EDIT"));

    let (before, operators) = markdown.split_once("### The operator: draft").expect("the operator's draft is exported");
    assert!(before.contains("#### Debate outcome\n\nChanged the draft:\n- None\nStill unresolved:\n- None\n\nNo Debate reply from "), "{before}");
    assert!(operators.contains("OPERATOR-EDIT"), "{operators}");
    assert!(!operators.contains("Debate outcome"), "{operators}");
    assert!(!markdown.contains("The Synthesizer gave no debate outcome."), "{markdown}");
}

#[test]
fn the_export_keeps_a_debate_outcome_the_operator_wrote_in_the_edit_as_it_is() {
    let edit = format!("{}\n\n## Debate outcome\n\nOPERATORS-OWN-OUTCOME", draft(1));
    let markdown = export_after_sending_to_review(&edit);

    let (_, operators) = markdown.split_once("### The operator: draft").expect("the operator's draft is exported");
    assert!(operators.contains("#### Debate outcome\n\nOPERATORS-OWN-OUTCOME\n\n"), "{operators}");
    assert!(!operators.contains("No Debate reply from"), "Quay's line belongs to the Synthesizer's report: {operators}");
}

#[test]
fn go_to_the_gate_now_mid_debate_with_no_debate_replies_does_not_ask_for_or_reprompt_debate_outcome() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Every Debate reply is unreadable so its spend crosses the budget while recording zero Debate replies
    let runner = Gated::new(
        Scripted::reading(|what, n, _prompt| match what {
            Asked::Proposal => format!("PROPOSAL-{n}"),
            Asked::Debate => "No heading at all.".to_string(),
            Asked::Synthesis(round) => draft(round),
            Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
            Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
        }),
        0,
    );
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock);
    let id = mid_debate(&rooms, &project, &runner, 6.5);
    runner.let_through(7);
    wait_for(&changes, is_paused_at_budget);

    rooms.go_to_gate_now(&id).unwrap();
    runner.let_through(usize::MAX);
    let view = wait_for(&changes, at_the_gate);

    assert!(debate_replies(&view).is_empty());
    let synthesis = synthesis_1(&view);
    assert!(!synthesis.contains("Debate outcome"), "must not ask for Debate outcome when no seat replied: {synthesis}");
    assert!(
        view.transcript.iter().all(|e| !matches!(e, Entry::Reprompt { phase: Phase::Synthesis, .. })),
        "must not re-prompt for Debate outcome when no seat replied"
    );
    let outcome = view.state.gate.as_ref().unwrap().facts.debate_outcome.as_ref().unwrap();
    assert_eq!(outcome.text, "");
    assert!(!outcome.any_replied);
    assert_eq!(outcome.no_reply.len(), 6);
}

#[test]
fn pause_mid_debate_holds_the_queued_turn_and_resume_runs_it() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new(Scripted::reading(good), 0);
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock);
    let id = mid_debate(&rooms, &project, &runner, 100.0);

    rooms.pause(&id).unwrap();
    runner.let_through(usize::MAX);
    wait_for(&changes, |v| v.state.turns.iter().filter(|t| t.state == TurnState::Answered).count() == 5);
    runner.no_more_runs_after(11);
    rooms.resume(&id).unwrap();
    let view = wait_for(&changes, at_the_gate);
    assert_eq!(debate_replies(&view).len(), 6);
}

#[test]
fn stop_mid_debate_ends_the_room_and_starts_no_turn() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new(Scripted::reading(good), 0);
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock);
    let id = mid_debate(&rooms, &project, &runner, 100.0);

    rooms.stop(&id).unwrap();
    let view = wait_for(&changes, |v| v.state.status == RoomStatus::Stopped);
    assert_eq!(view.state.phase, Phase::Debate);
    runner.let_through(usize::MAX);
    runner.no_more_runs_after(11);
    assert!(debate_replies(&rooms.room(&id).unwrap()).is_empty(), "killed runs' replies are thrown away");
}

#[test]
fn quay_stopping_mid_debate_brings_the_room_back_interrupted_and_resume_reruns_the_cut_off_debate_turns() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let clock = Arc::new(AtomicI64::new(NOW));
    // The first manager's Debate runs never answer, as Quay stopping leaves them
    let hanging = Gated::new(Scripted::reading(good), 3);
    let (first, changes) = manager(&storage, hanging.clone(), clock.clone());
    let id = first.start(project.to_str().unwrap(), &debating(3, &[])).unwrap().state.id.to_string();
    wait_for(&changes, |v| v.state.phase == Phase::Debate && v.state.turns.iter().all(|t| t.state == TurnState::Running));
    std::mem::forget(first);

    let runner = Scripted::reading(good);
    let (rooms, changes) = manager(&storage, runner.clone(), clock);
    let back = rooms.room(&id).expect("the room comes back");
    assert_eq!(back.state.pause_reason, Some(PauseReason::Interrupted));
    assert_eq!(back.state.phase, Phase::Debate);
    assert_eq!(back.state.cut_off_seat_ids.len(), 3);

    rooms.resume(&id).unwrap();
    let view = wait_for(&changes, at_the_gate);
    assert_eq!(runner.asked_in(&project).iter().filter(|a| **a == Asked::Debate).count(), 3, "only the cut-off Debate turns ran again");
    assert_eq!(debate_prompts(&view).len(), 3, "no new Debate turn started");
    assert_eq!(debate_replies(&view).len(), 3);
}

#[test]
fn a_tree_change_during_the_debate_pauses_the_room_after_the_debate_and_names_its_seats() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let tree = Arc::new(FakeTree::default());
    let written = tree.clone();
    let runner = Scripted::reading(move |what, n, prompt| {
        if what == Asked::Debate && own_name(prompt) == "Claude 2" {
            written.write("src/cache.rs");
        }
        good(what, n, prompt)
    });
    let (rooms, changes) = watched_manager_over(&storage, runner.clone(), Arc::new(|| NOW), tree);
    let id = rooms.start(project.to_str().unwrap(), &debating(2, &[])).unwrap().state.id.to_string();

    let paused = wait_for(&changes, |v| v.state.status == RoomStatus::Paused);
    assert_eq!(paused.state.pause_reason, Some(PauseReason::TreeChange));
    let change = paused.state.tree_change.as_ref().unwrap();
    assert_eq!(change.phase, Phase::Debate);
    let mut seats = change.seat_ids.clone();
    seats.sort();
    assert_eq!(seats, ["seat-1", "seat-2"]);
    assert!(!runner.asked_in(&project).contains(&Asked::Synthesis(1)));

    rooms.resume(&id).unwrap();
    wait_for(&changes, at_the_gate);
}

#[test]
fn go_to_the_gate_now_during_proposals_in_a_debate_room_drafts_with_no_word_of_a_debate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Gated::new(Scripted::reading(good), 0);
    let clock = Arc::new(AtomicI64::new(NOW));
    let (rooms, changes) = manager(&storage, runner.clone(), clock);
    // Five proposals run and one waits for a slot; the first answer reaches the budget
    let id = rooms.start(project.to_str().unwrap(), &six_debating(0.5)).unwrap().state.id.to_string();
    runner.wait_for_runs(5);
    runner.let_through(1);
    let paused = wait_for(&changes, is_paused_at_budget);
    assert_eq!(paused.state.phase, Phase::Proposals);

    rooms.go_to_gate_now(&id).unwrap();
    runner.let_through(usize::MAX);
    let view = wait_for(&changes, at_the_gate);

    assert!(debate_prompts(&view).is_empty(), "the Debate never started");
    let synthesis = synthesis_1(&view);
    assert!(!synthesis.contains("Debate"), "{synthesis}");
    assert_eq!(view.state.gate.as_ref().unwrap().facts.result, GateResult::NoConsensus);
}
