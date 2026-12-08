//! The phase machine after Proposals: the Debate in a room that runs one, then rounds of Synthesis
//! and Review until a Review reaches consensus or the room has run its round cap, then the gate. A
//! room that reaches its round cap without consensus first runs one deadlock summary turn, then goes
//! to a No-consensus gate. Quay alone moves the room on; the Synthesizer only drafts and summarises,
//! and each participant only answers. At the gate the operator can grant one extra round at a time; `extra_round.rs` starts
//! it, and the room then returns to its gate after that round's Review instead of at its round cap.
//!
//! Where a phase ends with too little to go on (fewer than 2 participants answered, or the
//! Synthesizer's turn failed for good) the room pauses for the operator, and starts no turn.

use super::adapters::{ParsedReply, Usage};
use super::consensus::reaches_consensus;
use super::deadlock::{deadlock_prompt, extra_round_deadlock_prompt, parse_options, DeadlockOption, DeadlockSummary, Objection};
use super::debate::{debate_prompt, parse_debate_reply, with_debate_replies, Addressed};
use super::failed_turns::pause_stuck;
use super::gate_facts;
use super::gate_plan::PlanSource;
use super::manager::kept_reply;
use super::prompts::{review_prompt, synthesis_prompt, Labelled};
use super::replies::{parse_draft_with_outcome, parse_verdict, Verdict};
use super::reservations::{agree_reason, with_reservations, Reservation};
use super::run_failure::failure_notice;
use super::room::{
    Entry, Facts, Gate, GateResult, Phase, RoomState, RoomStatus, RoomView, Seat, SeatVerdict, Turn, TurnState,
    SYNTHESIZER_ID,
};
use super::seat_runner::SeatRunRequest;

/// The fewest participants who must answer a phase for the room to go on from it.
const FEWEST_ANSWERS: usize = 2;

/// A seat run to start: the seat's id and its request.
pub(super) type Run = (String, SeatRunRequest);

/// Records how a run of `seat_id`'s turn in the room's current phase ended: the entry the stream
/// shows, how the run ended (Answered, Failed, or Unreadable) and its verdict. A Synthesis reply
/// must parse as a draft, a Debate reply addresses one or two other seats that made a proposal
/// (read against the room's `transcript`), a Review reply ends in a verdict line, and a deadlock
/// summary names its competing options; a reply that doesn't is Unreadable. The parse reads the
/// whole reply, before Quay keeps only part of a reply over 1 MB. What follows the run is
/// `failed_turns::settle`'s call.
pub(super) fn record_turn(
    state: &mut RoomState,
    transcript: &[Entry],
    at_ms: i64,
    seat_id: &str,
    result: Result<ParsedReply, String>,
) -> (Entry, TurnState, Option<Verdict>) {
    let (phase, round) = (state.phase, state.round);
    let failed = |reason: String| Entry::Failed { at_ms, phase, round, seat_id: seat_id.to_string(), reason, retry_at_ms: None };
    let reply = match result {
        Ok(reply) => reply,
        // What a CLI printed is untrusted and unbounded: the notice keeps plain text, cut
        Err(reason) => return (failed(failure_notice(&reason)), TurnState::Failed, None),
    };
    // The turn's own spend: a running total becomes its difference from the seat's last report
    let mut usage = reply.usage.clone();
    if let Some(seat) = state.seat_mut(seat_id) {
        usage = seat.spend.add_run(seat.cli, &reply.session_id, &reply.usage);
        seat.session_id = Some(reply.session_id.clone());
    }
    if phase == Phase::Synthesis {
        let reprompted = state.turns.iter().any(|t| t.seat_id == seat_id && t.reprompted);
        let require_outcome = expects_debate_outcome(round, transcript) && !reprompted;
        return match parse_draft_with_outcome(&reply.text, &state.setup.problem, require_outcome) {
            Ok(draft) => {
                let entry = Entry::Draft {
                    at_ms,
                    round,
                    seat_id: seat_id.to_string(),
                    plan: draft.plan.clone(),
                    disagreements: draft.disagreements.clone(),
                    debate_outcome: draft.debate_outcome.clone(),
                    usage,
                };
                state.draft = Some(draft);
                (entry, TurnState::Answered, None)
            }
            Err(reason) => (failed(reason), TurnState::Unreadable, None),
        };
    }
    if phase == Phase::Deadlock {
        return match parse_options(&reply.text, &state.seats) {
            Ok(options) => {
                let (text, truncated) = kept_reply(reply.text);
                let seat_id = seat_id.to_string();
                let entry = Entry::Deadlock { at_ms, round, seat_id, text, truncated, usage, options };
                (entry, TurnState::Answered, None)
            }
            Err(reason) => (failed(reason), TurnState::Unreadable, None),
        };
    }
    if phase == Phase::Debate {
        let seats: Vec<&str> = state.seats.iter().map(|s| s.name.as_str()).collect();
        let proposed: Vec<&str> =
            state.seats.iter().filter(|s| made_proposal(transcript, &s.id)).map(|s| s.name.as_str()).collect();
        let own = state.seat(seat_id).map(|s| s.name.as_str()).unwrap_or_default();
        return match parse_debate_reply(&reply.text, own, &seats, &proposed) {
            Ok(read) => {
                let (text, truncated) = kept_reply(read.text);
                let seat_id = seat_id.to_string();
                let entry = Entry::Reply { at_ms, phase, round, seat_id, text, truncated, usage, verdict: None, to: read.to };
                (entry, TurnState::Answered, None)
            }
            Err(reason) => (failed(reason), TurnState::Unreadable, None),
        };
    }
    let verdict = if phase == Phase::Review { parse_verdict(&reply.text) } else { None };
    let turn_state = if phase == Phase::Review && verdict.is_none() { TurnState::Unreadable } else { TurnState::Answered };
    let (text, truncated) = kept_reply(reply.text);
    let entry = Entry::Reply { at_ms, phase, round, seat_id: seat_id.to_string(), text, truncated, usage, verdict, to: Vec::new() };
    (entry, turn_state, verdict)
}

/// Whether round `round`'s Synthesis expects a `## Debate outcome` heading: only round 1 in a room
/// where at least one seat sent a Debate reply.
pub(super) fn expects_debate_outcome(round: u32, transcript: &[Entry]) -> bool {
    round <= 1 && transcript.iter().any(|entry| matches!(entry, Entry::Reply { phase: Phase::Debate, .. }))
}

/// Whether `seat_id` made a proposal: `transcript` holds its Proposals reply.
fn made_proposal(transcript: &[Entry], seat_id: &str) -> bool {
    transcript
        .iter()
        .any(|entry| matches!(entry, Entry::Reply { phase: Phase::Proposals, seat_id: s, .. } if s == seat_id))
}

/// Counts what a run of `seat_id` that failed spent, as its CLI reported it, toward the seat and
/// the room. The seat's session is kept: a failed run reports no session to resume.
pub(super) fn count_failed_run(state: &mut RoomState, seat_id: &str, usage: &Usage) {
    if let Some(seat) = state.seat_mut(seat_id) {
        let session = seat.session_id.clone().unwrap_or_default();
        seat.spend.add_run(seat.cli, &session, usage);
    }
}

/// Moves a room whose phase has ended on to what follows, and returns the new transcript entries
/// and the runs to queue for the worker pool, each new turn Queued. A room at the gate gets
/// neither; a room that can't go on is paused, with the entry that says why.
pub(super) fn advance(view: &mut RoomView, at_ms: i64) -> (Vec<Entry>, Vec<Run>) {
    // A room the operator sent to the gate early takes its own way there
    if let Some(step) = gate_now::step(view, at_ms) {
        return step;
    }
    let state = &view.state;
    let answered = state.turns.iter().filter(|t| t.state == TurnState::Answered).count();
    match state.phase {
        Phase::Proposals if answered >= FEWEST_ANSWERS && state.setup.debate => start_debate(view, at_ms),
        Phase::Proposals | Phase::Debate if answered >= FEWEST_ANSWERS => start_synthesis(view, 1, None, at_ms),
        Phase::Synthesis if answered == 1 && state.draft.is_some() => start_review(view, at_ms),
        Phase::Review if answered >= FEWEST_ANSWERS => {
            let answers: Vec<Option<Verdict>> = state.turns.iter().map(|t| t.verdict).collect();
            if reaches_consensus(&answers, state.seats.len()) {
                go_to_consensus_gate(view, at_ms);
            } else if state.round >= state.last_round() {
                return start_deadlock(view, at_ms);
            } else {
                let next = state.round + 1;
                return start_synthesis(view, next, None, at_ms);
            }
            (Vec::new(), Vec::new())
        }
        Phase::Deadlock if answered == 1 => {
            go_to_no_consensus_gate(view, at_ms);
            (Vec::new(), Vec::new())
        }
        _ => (vec![pause_stuck(&mut view.state, at_ms)], Vec::new()),
    }
}

/// Whether the phase `view` has just ended leads straight to the room's gate or to a closing turn,
/// with no other turn on the way. A phase that ends with too few answers, or with the Synthesizer's
/// turn failed, leads to neither: the room pauses for it, so it never closes next.
///
/// When a phase ends with more than one reason to pause, the room pauses for one at a time, in
/// this order: a working-tree change, then the budget, then too few answers. The one exception is
/// a capped Review that ends with too few answers (`stuck_at_cap`): with enough answers it would
/// have gone to a closing turn, which the budget never holds, so it pauses for too few answers
/// before the budget, which then holds its failed turns once Resume asks them to run again.
pub(super) fn closes_next(view: &RoomView) -> bool {
    let mut probe = view.clone();
    probe.state.going_to_gate = None;
    advance(&mut probe, 0);
    probe.state.status == RoomStatus::AtTheGate || probe.state.phase == Phase::Deadlock
}

/// Whether the room's phase is the Review of its capped round and has ended with fewer than 2
/// participants answering.
pub(super) fn stuck_at_cap(view: &RoomView) -> bool {
    let state = &view.state;
    let answered = state.turns.iter().filter(|t| t.state == TurnState::Answered).count();
    state.phase == Phase::Review && state.round >= state.setup.round_cap && state.phase_over() && answered < FEWEST_ANSWERS
}

/// The replies of `phase` in `round`, in seat order, each with its seat's id and under its seat's
/// name.
fn replies_of<'a>(view: &'a RoomView, phase: Phase, round: u32) -> Vec<(&'a str, Labelled<'a>)> {
    view.state
        .seats
        .iter()
        .filter_map(|seat| {
            view.transcript.iter().find_map(|entry| match entry {
                Entry::Reply { phase: p, round: r, seat_id, text, verdict, .. }
                    if *p == phase && *r == round && *seat_id == seat.id =>
                {
                    Some((seat.id.as_str(), Labelled { seat: &seat.name, text, verdict: *verdict }))
                }
                _ => None,
            })
        })
        .collect()
}

/// The Debate replies in the room's transcript, in seat order, each under its seat's name with the
/// seats it addressed.
fn debate_replies(view: &RoomView) -> Vec<Addressed<'_>> {
    view.state
        .seats
        .iter()
        .filter_map(|seat| {
            view.transcript.iter().find_map(|entry| match entry {
                Entry::Reply { phase: Phase::Debate, seat_id, text, to, .. } if *seat_id == seat.id => {
                    Some(Addressed { seat: &seat.name, to, text })
                }
                _ => None,
            })
        })
        .collect()
}

/// The Debate, round 0, after Proposals in a debate room: one turn per participant, from the only
/// path that starts Debate turns. Each seat's prompt carries the other seats' proposals word for
/// word, and names it, so each is its own, and the stream shows it under its seat. A seat that sat
/// out Proposals still answers the others, and its prompt says it made no proposal; the room
/// manager drops a benched seat's run.
fn start_debate(view: &mut RoomView, at_ms: i64) -> (Vec<Entry>, Vec<Run>) {
    let proposals = replies_of(view, Phase::Proposals, 0);
    let prompts: Vec<String> = view
        .state
        .seats
        .iter()
        .map(|seat| {
            let others: Vec<Labelled> = proposals.iter().filter(|(id, _)| *id != seat.id).map(|(_, a)| *a).collect();
            let proposed = proposals.iter().any(|(id, _)| *id == seat.id);
            debate_prompt(seat, &others, proposed)
        })
        .collect();
    let entries = view
        .state
        .seats
        .iter()
        .zip(&prompts)
        .map(|(seat, text)| Entry::Prompt { at_ms, phase: Phase::Debate, round: 0, seat_id: Some(seat.id.clone()), text: text.clone() })
        .collect();
    let state = &mut view.state;
    state.phase = Phase::Debate;
    state.round = 0;
    state.turns = state.seats.iter().map(|s| Turn::queued(&s.id)).collect();
    let runs = state.seats.iter().zip(&prompts).map(|(s, text)| (s.id.clone(), request(state, s, text))).collect();
    (entries, runs)
}

/// Round `round`'s Synthesis: the Synthesizer gets every proposal, or every answer of the last
/// Review that gave a verdict, word for word. In a room whose Debate started, round 1's prompt
/// carries every Debate reply after the proposals, and names the participant seats that sent none. `note`, when
/// there is one, ends the prompt: the prompt the stream shows and the one the Synthesizer is sent
/// are the same text.
fn start_synthesis(view: &mut RoomView, round: u32, note: Option<&str>, at_ms: i64) -> (Vec<Entry>, Vec<Run>) {
    let answers: Vec<Labelled> = if round <= 1 {
        replies_of(view, Phase::Proposals, 0).into_iter().map(|(_, a)| a).collect()
    } else {
        replies_of(view, Phase::Review, round - 1).into_iter().map(|(_, a)| a).filter(|a| a.verdict.is_some()).collect()
    };
    let mut prompt = synthesis_prompt(&view.state.setup.problem, round, &answers, &view.state.synthesizer);
    // A debate room sent to its gate during Proposals drafts with no Debate behind it
    let debated = view.transcript.iter().any(|entry| matches!(entry, Entry::Prompt { phase: Phase::Debate, .. }));
    if round <= 1 && debated {
        let replies = debate_replies(view);
        let silent: Vec<&str> = view
            .state
            .seats
            .iter()
            .map(|seat| seat.name.as_str())
            .filter(|name| !replies.iter().any(|reply| reply.seat == *name))
            .collect();
        prompt = with_debate_replies(&prompt, &replies, &silent);
    }
    if let Some(note) = note {
        prompt.push_str("\n\n");
        prompt.push_str(note);
    }
    let state = &mut view.state;
    state.phase = Phase::Synthesis;
    state.round = round;
    state.turns = vec![Turn::queued(SYNTHESIZER_ID)];
    let synthesizer = &state.synthesizer;
    let run = request(state, synthesizer, &prompt);
    let entry = Entry::Prompt { at_ms, phase: Phase::Synthesis, round, seat_id: None, text: prompt };
    (vec![entry], vec![(SYNTHESIZER_ID.to_string(), run)])
}

/// The current round's Review: every participant gets the draft, its open disagreements, and the
/// last Review's objections word for word, with its agreements as a count. A seat that objected
/// is not sent its own objection again. Each seat's prompt names it, so each is its own, and the
/// stream shows it under its seat.
fn start_review(view: &mut RoomView, at_ms: i64) -> (Vec<Entry>, Vec<Run>) {
    let round = view.state.round;
    let last = if round > 1 { replies_of(view, Phase::Review, round - 1) } else { Vec::new() };
    let objections: Vec<(&str, Labelled)> =
        last.iter().copied().filter(|(_, a)| a.verdict == Some(Verdict::Object)).collect();
    let agreements = last.iter().filter(|(_, a)| a.verdict == Some(Verdict::Agree)).count();
    let Some(draft) = view.state.draft.as_ref() else { return (Vec::new(), Vec::new()) };
    let all: Vec<Labelled> = objections.iter().map(|(_, a)| *a).collect();
    // A seat that objected gets the other seats' objections only
    let own: Vec<String> = view
        .state
        .seats
        .iter()
        .map(|seat| {
            if objections.iter().any(|(id, _)| *id == seat.id) {
                let others: Vec<Labelled> =
                    objections.iter().filter(|(id, _)| *id != seat.id).map(|(_, a)| *a).collect();
                review_prompt(round, draft, &others, agreements, true, seat)
            } else {
                review_prompt(round, draft, &all, agreements, false, seat)
            }
        })
        .collect();
    let entries = view
        .state
        .seats
        .iter()
        .zip(&own)
        .map(|(seat, text)| Entry::Prompt { at_ms, phase: Phase::Review, round, seat_id: Some(seat.id.clone()), text: text.clone() })
        .collect();
    let state = &mut view.state;
    state.phase = Phase::Review;
    state.turns = state
        .seats
        .iter()
        .map(|s| Turn::queued(&s.id))
        .collect();
    let runs = state
        .seats
        .iter()
        .zip(&own)
        .map(|(s, text)| (s.id.clone(), request(state, s, text)))
        .collect();
    (entries, runs)
}

/// Takes a room whose Review reached consensus to its gate, with the final verdicts from that
/// Review's turns. The gate plan's Reservations section is Quay's: the reasons seats gave with
/// their Agree in that Review, word for word under each seat's name, in seat order.
fn go_to_consensus_gate(view: &mut RoomView, at_ms: i64) {
    let reasons: Vec<Reservation> = replies_of(view, Phase::Review, view.state.round)
        .into_iter()
        .filter(|(_, answer)| answer.verdict == Some(Verdict::Agree))
        .filter_map(|(_, answer)| agree_reason(answer.text).map(|reason| Reservation { seat: answer.seat.to_string(), reason }))
        .collect();
    let state = &mut view.state;
    let final_verdicts = state
        .seats
        .iter()
        .map(|seat| SeatVerdict {
            seat_id: seat.id.clone(),
            verdict: state.turns.iter().find(|t| t.seat_id == seat.id).and_then(|t| t.verdict),
        })
        .collect();
    open_gate(state, &view.transcript, final_verdicts, None, at_ms);
    if let Some(gate) = state.gate.as_mut() {
        gate.plan = with_reservations(&gate.plan, &reasons);
    }
}

/// Takes the room to its gate with the latest draft as the gate plan, word for word (a Consensus
/// gate then has Quay fill its Reservations section), and the facts Quay writes from the room's
/// own record: its state and `transcript`. A room that brings its competing options and open
/// objections gets a No-consensus gate whose deadlock summary leads with that same draft; any other
/// gets a Consensus gate. No turn runs at the gate.
fn open_gate(
    state: &mut RoomState,
    transcript: &[Entry],
    final_verdicts: Vec<SeatVerdict>,
    deadlock: Option<(Vec<DeadlockOption>, Vec<Objection>)>,
    at_ms: i64,
) {
    let Some(draft) = state.draft.as_ref() else { return };
    let result = if deadlock.is_some() { GateResult::NoConsensus } else { GateResult::Consensus };
    let deadlock = deadlock.map(|(options, objections)| DeadlockSummary {
        leading_draft: draft.plan.clone(),
        options,
        objections,
    });
    state.gate = Some(Gate {
        plan: draft.plan.clone(),
        facts: Facts {
            result,
            rounds_run: state.round,
            final_verdicts,
            benched: state.benched(),
            cut_off_turns: state.cut_off_turns,
            // The agreed plan as it stands; at a No-consensus gate the operator picks first
            plan: (result == GateResult::Consensus).then_some(PlanSource::AsAgreed),
            sat_out: Some(gate_facts::sat_out(&state.seats, transcript)),
            interjections: Some(gate_facts::interjections(transcript)),
            spend: Some(gate_facts::spend_totals(state.seats.iter().chain([&state.synthesizer]))),
            debate_outcome: gate_facts::debate_outcome(&state.seats, transcript),
        },
        deadlock,
    });
    state.status = RoomStatus::AtTheGate;
    state.status_since_ms = at_ms;
}

/// The deadlock summary turn of a room that ran its round cap, or the extra round the operator
/// granted, without consensus: the Synthesizer
/// gets the final Review's answers word for word and names the competing options.
fn start_deadlock(view: &mut RoomView, at_ms: i64) -> (Vec<Entry>, Vec<Run>) {
    let round = view.state.round;
    let answers: Vec<Labelled> =
        replies_of(view, Phase::Review, round).into_iter().map(|(_, a)| a).filter(|a| a.verdict.is_some()).collect();
    // A room past an extra round the operator granted at the gate didn't stop at its round cap
    let prompt = match view.state.round_limit {
        Some(_) => extra_round_deadlock_prompt(round, &answers, &view.state.seats, &view.state.synthesizer),
        None => deadlock_prompt(round, &answers, &view.state.seats, &view.state.synthesizer),
    };
    let state = &mut view.state;
    state.phase = Phase::Deadlock;
    state.turns = vec![Turn::queued(SYNTHESIZER_ID)];
    let synthesizer = &state.synthesizer;
    let run = request(state, synthesizer, &prompt);
    let entry = Entry::Prompt { at_ms, phase: Phase::Deadlock, round, seat_id: None, text: prompt };
    (vec![entry], vec![(SYNTHESIZER_ID.to_string(), run)])
}

/// Takes a room whose deadlock summary is in to its No-consensus gate. The gate plan and the
/// summary's leading draft are the latest draft, word for word; the options are the ones Quay read
/// from the summary, and the final verdicts and open objections are the final Review's, from the
/// room's own record.
fn go_to_no_consensus_gate(view: &mut RoomView, at_ms: i64) {
    let round = view.state.round;
    let last = replies_of(view, Phase::Review, round);
    let final_verdicts = view
        .state
        .seats
        .iter()
        .map(|seat| SeatVerdict {
            seat_id: seat.id.clone(),
            verdict: last.iter().find(|(id, _)| *id == seat.id).and_then(|(_, a)| a.verdict),
        })
        .collect();
    let objections = last
        .iter()
        .filter(|(_, a)| a.verdict == Some(Verdict::Object))
        .map(|(id, a)| Objection { seat_id: id.to_string(), text: a.text.to_string() })
        .collect();
    let options = view
        .transcript
        .iter()
        .rev()
        .find_map(|entry| match entry {
            Entry::Deadlock { round: r, options, .. } if *r == round => Some(options.clone()),
            _ => None,
        })
        .unwrap_or_default();
    open_gate(&mut view.state, &view.transcript, final_verdicts, Some((options, objections)), at_ms);
}

/// The run of `seat` in the room: every request the room makes is built here, so the seat's own
/// flags and a room-wide run setting, such as its Codex seats' Windows sandbox mode, reach every run.
pub(super) fn request(state: &RoomState, seat: &Seat, prompt: &str) -> SeatRunRequest {
    SeatRunRequest {
        cli: seat.cli,
        folder: state.folder.clone().into(),
        prompt: prompt.to_string(),
        resume: seat.session_id.clone(),
        flags: seat.flags.clone(),
        windows_sandbox: state.codex_windows_sandbox,
    }
}

#[path = "gate_now.rs"]
mod gate_now;

#[path = "extra_round.rs"]
pub(super) mod extra_round;
