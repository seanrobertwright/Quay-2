//! The Debate, through the room manager: built over a scripted fake seat runner, a fake clock, a
//! fake working-tree check and a temporary folder, and driven with the commands the tab sends. No
//! test starts a real CLI.

use std::path::Path;
use std::sync::mpsc::Receiver;
use std::sync::Arc;

use crate::slices::group_chat::room::{Entry, Phase, RoomStatus, RoomView, SetupInput};
use crate::test_support::TempDir;

use super::test_fakes::NOW;
use super::test_support::{claude_seats, wait_for, watched_manager, Asked, Scripted};
use super::RoomManager;

fn manager(storage: &Path, runner: Arc<Scripted>) -> (RoomManager, Receiver<RoomView>) {
    watched_manager(storage, runner, Arc::new(|| NOW))
}

/// `count` Claude participants with the Debate round on, and a round cap of `round_cap`.
fn debating(count: usize, round_cap: u32) -> SetupInput {
    SetupInput { debate: true, round_cap: Some(serde_json::json!(round_cap)), ..claude_seats(count) }
}

/// A draft under the six headings, marked with its round.
fn draft(round: u32) -> String {
    format!(
        "## Problem\n\nx\n\n## Agreed approach\n\nDRAFT-ROUND-{round}\n\n## Rationale\n\nr\n\n\
         ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nnone\n\n\
         ## Open disagreements\n\nNone"
    )
}

/// `draft(round)` followed by a `## Debate outcome` section.
fn draft_with_outcome(round: u32, outcome: &str) -> String {
    format!("{}\n\n## Debate outcome\n\n{outcome}", draft(round))
}

/// The first seat a Debate prompt lets its seat address, as the prompt lists them.
fn first_addressable(prompt: &str) -> &str {
    let at = prompt.find("and no other: ").expect("a Debate prompt lists the seats it may address") + "and no other: ".len();
    let rest = &prompt[at..];
    let end = [rest.find(','), rest.find(" and "), rest.find('.')].into_iter().flatten().min().unwrap();
    &rest[..end]
}

/// The seat name a prompt gives its seat.
fn own_name(prompt: &str) -> &str {
    let at = prompt.find("your name is ").expect("a prompt names its seat") + "your name is ".len();
    let rest = &prompt[at..];
    &rest[..rest.find(['.', ',']).unwrap()]
}

/// Every seat proposes, answers the Debate to the first seat it may address, after a preamble Quay
/// drops, and agrees with every draft.
fn agreeing() -> Arc<Scripted> {
    Scripted::reading(|what, n, prompt| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Debate => format!(
            "Here is my reply.\n\n## To {}\n\n- Objection: OBJECTION-FROM-{}.",
            first_addressable(prompt),
            own_name(prompt)
        ),
        Asked::Synthesis(1) if prompt.contains("Debate outcome") => {
            draft_with_outcome(1, "Changed the draft:\n- None\nStill unresolved:\n- None")
        }
        Asked::Synthesis(round) => draft(round),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    })
}

fn at_the_gate(view: &RoomView) -> bool {
    view.state.status == RoomStatus::AtTheGate
}

fn debate_replies(view: &RoomView) -> Vec<(String, Vec<String>, String)> {
    view.transcript
        .iter()
        .filter_map(|entry| match entry {
            Entry::Reply { phase: Phase::Debate, round: 0, seat_id, to, text, .. } => {
                Some((seat_id.clone(), to.clone(), text.clone()))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn a_debate_room_goes_from_proposals_to_the_debate_to_synthesis_1_which_reads_the_replies() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = agreeing();
    let (rooms, changes) = manager(&storage, runner.clone());

    let started = rooms.start(project.to_str().unwrap(), &debating(3, 1)).unwrap();
    assert!(started.state.setup.debate);
    let view = wait_for(&changes, at_the_gate);

    // Proposals, then exactly one Debate turn per participant, then round 1
    let asked = runner.asked_in(&project);
    let first = |what: Asked| asked.iter().position(|a| *a == what).unwrap();
    let last = |what: Asked| asked.iter().rposition(|a| *a == what).unwrap();
    assert_eq!(asked.iter().filter(|a| **a == Asked::Debate).count(), 3, "{asked:?}");
    assert!(last(Asked::Proposal) < first(Asked::Debate), "{asked:?}");
    assert!(last(Asked::Debate) < first(Asked::Synthesis(1)), "{asked:?}");

    // Each seat's Debate prompt is its own: the other seats' proposals, never its own
    let prompts: Vec<(&str, &str)> = view
        .transcript
        .iter()
        .filter_map(|entry| match entry {
            Entry::Prompt { phase: Phase::Debate, round: 0, seat_id: Some(seat), text, .. } => Some((seat.as_str(), text.as_str())),
            _ => None,
        })
        .collect();
    assert_eq!(prompts.iter().map(|(seat, _)| *seat).collect::<Vec<_>>(), ["seat-1", "seat-2", "seat-3"]);
    for (seat, prompt) in &prompts {
        let own = view.state.seats.iter().find(|s| s.id == *seat).unwrap();
        assert!(!prompt.contains(&format!("### {}\n", own.name)), "{prompt}");
        for other in view.state.seats.iter().filter(|s| s.id != *seat) {
            assert!(prompt.contains(&format!("### {}\n\nPROPOSAL-", other.name)), "{prompt}");
        }
    }

    // Quay records whom each reply addressed, and keeps it from its first heading
    let replies = debate_replies(&view);
    assert_eq!(replies.len(), 3);
    for (seat, to, text) in &replies {
        let own = &view.state.seats.iter().find(|s| s.id == *seat).unwrap().name;
        assert_eq!(to.len(), 1);
        assert_ne!(&to[0], own);
        assert_eq!(text, &format!("## To {}\n\n- Objection: OBJECTION-FROM-{own}.", to[0]));
    }

    // Synthesis 1 reads the proposals, then each reply under its seat's name with its "to" line
    let synthesis = view
        .transcript
        .iter()
        .find_map(|entry| match entry {
            Entry::Prompt { phase: Phase::Synthesis, round: 1, text, .. } => Some(text.clone()),
            _ => None,
        })
        .unwrap();
    let proposals_at = synthesis.find("The proposals, word for word:").unwrap();
    let debate_at = synthesis.find("The Debate replies, word for word:").expect("Synthesis 1 reads the Debate");
    assert!(proposals_at < debate_at, "{synthesis}");
    for (seat, to, _) in &replies {
        let own = &view.state.seats.iter().find(|s| s.id == *seat).unwrap().name;
        assert!(synthesis.contains(&format!("### {own}, to {}\n\n## To {}", to[0], to[0])), "{synthesis}");
    }
}

#[test]
fn a_room_with_the_debate_off_goes_from_proposals_straight_to_synthesis_1() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = agreeing();
    let (rooms, changes) = manager(&storage, runner.clone());

    let started = rooms.start(project.to_str().unwrap(), &claude_seats(3)).unwrap();
    assert!(!started.state.setup.debate);
    let view = wait_for(&changes, at_the_gate);

    assert!(!runner.asked_in(&project).contains(&Asked::Debate));
    assert!(view.transcript.iter().all(|entry| !matches!(
        entry,
        Entry::Prompt { phase: Phase::Debate, .. } | Entry::Reply { phase: Phase::Debate, .. }
    )));
    let synthesis = view
        .transcript
        .iter()
        .find_map(|entry| match entry {
            Entry::Prompt { phase: Phase::Synthesis, round: 1, text, .. } => Some(text.clone()),
            _ => None,
        })
        .unwrap();
    assert!(!synthesis.contains("Debate"), "{synthesis}");
}

#[test]
fn another_round_and_send_to_review_never_reach_the_debate() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = agreeing();
    let (rooms, changes) = manager(&storage, runner.clone());
    let id = rooms.start(project.to_str().unwrap(), &debating(2, 1)).unwrap().state.id.to_string();
    wait_for(&changes, at_the_gate);

    rooms.another_round(&id, "Reconsider the cache.").unwrap();
    wait_for(&changes, |v| at_the_gate(v) && v.state.extra_rounds == 1);
    let plan = rooms.room(&id).unwrap().state.gate.unwrap().plan;
    rooms.save_plan_edit(&id, &plan.replace("DRAFT-ROUND-2", "OPERATOR-EDIT")).unwrap();
    rooms.send_to_review(&id).unwrap();
    let view = wait_for(&changes, |v| at_the_gate(v) && v.state.extra_rounds == 2);

    assert_eq!(runner.asked_in(&project).iter().filter(|a| **a == Asked::Debate).count(), 2);
    assert_eq!(debate_replies(&view).len(), 2);
}

#[test]
fn a_debate_reply_that_breaks_a_heading_rule_is_re_prompted_once_and_then_sits_out_while_bad_labels_are_accepted() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Claude 1 addresses itself every time; the others answer with no item labels at all
    let runner = Scripted::reading(|what, n, prompt| match what {
        Asked::Proposal if prompt.starts_with("Quay couldn't read") => "## To Claude 1\n\nStill me.".to_string(),
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Debate if own_name(prompt) == "Claude 1" => "## To Claude 1\n\n- Objection: me.".to_string(),
        Asked::Debate => format!("## To {}\n\nI just disagree.", first_addressable(prompt)),
        Asked::Synthesis(1) if prompt.contains("Debate outcome") => {
            draft_with_outcome(1, "Changed the draft:\n- None\nStill unresolved:\n- None")
        }
        Asked::Synthesis(round) => draft(round),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner.clone());
    rooms.start(project.to_str().unwrap(), &debating(3, 1)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    let reprompts: Vec<&str> = view
        .transcript
        .iter()
        .filter_map(|entry| match entry {
            Entry::Reprompt { phase: Phase::Debate, seat_id, text, .. } if seat_id == "seat-1" => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(reprompts.len(), 1, "one corrective re-prompt, no more");
    assert!(reprompts[0].starts_with("Quay couldn't read your last reply. The reply addresses its own seat, Claude 1."), "{}", reprompts[0]);
    assert!(reprompts[0].contains("`## To <seat"), "{}", reprompts[0]);
    assert!(view.transcript.iter().any(|e| matches!(e, Entry::SatOut { phase: Phase::Debate, seat_id, .. } if seat_id == "seat-1")));
    // The replies with no item labels were taken, and the room went on to its first draft
    // The seats answer in parallel, so either reply may be the first
    let mut replied: Vec<String> = debate_replies(&view).into_iter().map(|(seat, _, _)| seat).collect();
    replied.sort();
    assert_eq!(replied, ["seat-2", "seat-3"]);
    assert!(view.transcript.iter().any(|e| matches!(e, Entry::Draft { round: 1, .. })));
}

#[test]
fn debate_outcome_flows_from_synthesis_1_to_round_1_review_and_gate_facts_only() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let outcome = "Changed the draft:\n- Added retry (Claude 1)\nStill unresolved:\n- Cache size (Claude 2)";
    // Round 1 Review objects so round 2 runs; round 2 Review agrees
    let runner = Scripted::reading(move |what, n, prompt| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Debate => format!("## To {}\n\n- Objection: OBJECTION-{}.", first_addressable(prompt), own_name(prompt)),
        Asked::Synthesis(1) => draft_with_outcome(1, outcome),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(1) => "Not yet.\nVERDICT: OBJECT".to_string(),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner.clone());
    rooms.start(project.to_str().unwrap(), &debating(2, 2)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    // Synthesis 1 asks for Debate outcome; Synthesis 2 does not
    let synth_prompt = |r: u32| {
        view.transcript
            .iter()
            .find_map(|e| match e {
                Entry::Prompt { phase: Phase::Synthesis, round, text, .. } if *round == r => Some(text.clone()),
                _ => None,
            })
            .unwrap()
    };
    let s1 = synth_prompt(1);
    assert!(s1.contains("`## Debate outcome`") && s1.contains("`Changed the draft:`") && s1.contains("`Still unresolved:`"), "{s1}");
    let s2 = synth_prompt(2);
    assert!(!s2.contains("Debate outcome"), "{s2}");

    // Stored on Draft 1 outside the six-section plan; empty on Draft 2
    let draft_entry = |r: u32| {
        view.transcript
            .iter()
            .find_map(|e| match e {
                Entry::Draft { round, plan, debate_outcome, .. } if *round == r => Some((plan.clone(), debate_outcome.clone())),
                _ => None,
            })
            .unwrap()
    };
    let (plan1, out1) = draft_entry(1);
    assert_eq!(out1, outcome);
    assert!(!plan1.contains("Debate outcome"), "{plan1}");
    assert_eq!(draft_entry(2).1, "");

    // Round 1 Review carries Debate outcome after Open disagreements; round 2 Review does not
    let review_prompts = |r: u32| -> Vec<&str> {
        view.transcript
            .iter()
            .filter_map(|e| match e {
                Entry::Prompt { phase: Phase::Review, round, text, .. } if *round == r => Some(text.as_str()),
                _ => None,
            })
            .collect()
    };
    for p in review_prompts(1) {
        let dis_at = p.find("The open disagreements:").unwrap();
        let out_at = p.find(&format!("The Debate outcome:\n\n{outcome}")).expect(p);
        assert!(dis_at < out_at, "{p}");
    }
    for p in review_prompts(2) {
        assert!(!p.contains("The Debate outcome:"), "{p}");
        assert!(!p.contains("Added retry (Claude 1)"), "{p}");
    }

    // Gate facts hold round 1's Debate outcome while gate plan never carries it
    let gate = view.state.gate.as_ref().unwrap();
    assert!(!gate.plan.contains("Debate outcome"), "{}", gate.plan);
    let fact = gate.facts.debate_outcome.as_ref().expect("gate facts hold Debate outcome");
    assert_eq!(fact.text, outcome);
    assert!(fact.any_replied);
    assert!(fact.no_reply.is_empty());
}

#[test]
fn a_missing_debate_outcome_is_reprompted_once_and_then_accepted_empty() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    // Synthesizer omits Debate outcome both times; still has all six plan headings.
    // Scripted classifies a corrective re-prompt as Asked::Proposal, so match its opening.
    let runner = Scripted::reading(|what, n, prompt| match what {
        Asked::Proposal if prompt.starts_with("Quay couldn't read") => draft(1),
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Debate => format!("## To {}\n\n- Objection: slow.", first_addressable(prompt)),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner.clone());
    rooms.start(project.to_str().unwrap(), &debating(2, 1)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    let reprompts: Vec<&str> = view
        .transcript
        .iter()
        .filter_map(|e| match e {
            Entry::Reprompt { phase: Phase::Synthesis, round: 1, text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(reprompts.len(), 1, "one corrective re-prompt for missing Debate outcome");
    assert!(reprompts[0].contains("no Debate outcome heading"), "{}", reprompts[0]);
    assert!(reprompts[0].contains("`## Debate outcome`"), "{}", reprompts[0]);

    // Accepted with debate_outcome empty
    let saved = view
        .transcript
        .iter()
        .find_map(|e| match e {
            Entry::Draft { round: 1, debate_outcome, .. } => Some(debate_outcome.as_str()),
            _ => None,
        })
        .unwrap();
    assert_eq!(saved, "");
    let fact = view.state.gate.as_ref().unwrap().facts.debate_outcome.as_ref().unwrap();
    assert_eq!(fact.text, "");
    assert!(fact.any_replied);
}

#[test]
fn a_debate_outcome_heading_without_labels_is_accepted_without_reprompt() {
    let project = TempDir::new("gc-project");
    let storage = TempDir::new("gc-storage");
    let runner = Scripted::reading(|what, n, prompt| match what {
        Asked::Proposal => format!("PROPOSAL-{n}"),
        Asked::Debate => format!("## To {}\n\n- Objection: slow.", first_addressable(prompt)),
        Asked::Synthesis(1) => draft_with_outcome(1, "We kept Claude 1's cache key."),
        Asked::Synthesis(round) => draft(round),
        Asked::Review(_) => "Yes.\nVERDICT: AGREE".to_string(),
        Asked::Deadlock => "## Competing options\n\nNone.".to_string(),
    });
    let (rooms, changes) = manager(&storage, runner);
    rooms.start(project.to_str().unwrap(), &debating(2, 1)).unwrap();
    let view = wait_for(&changes, at_the_gate);

    assert!(view.transcript.iter().all(|e| !matches!(e, Entry::Reprompt { phase: Phase::Synthesis, .. })));
    let fact = view.state.gate.as_ref().unwrap().facts.debate_outcome.as_ref().unwrap();
    assert_eq!(fact.text, "We kept Claude 1's cache key.");
}
