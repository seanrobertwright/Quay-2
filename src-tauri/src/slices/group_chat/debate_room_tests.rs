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
    let replies = debate_replies(&view);
    assert_eq!(replies.iter().map(|(seat, _, _)| seat.as_str()).collect::<Vec<_>>(), ["seat-2", "seat-3"]);
    assert!(view.transcript.iter().any(|e| matches!(e, Entry::Draft { round: 1, .. })));
}
