use super::*;

#[test]
fn the_proposals_prompt_carries_the_problem_word_for_word() {
    let problem = "Why does the cache miss?\n\nIt fails on `run --fast` & only on Windows.";
    let prompt = proposals_prompt(problem, &generalist());
    assert!(prompt.ends_with(problem), "{prompt}");
}

#[test]
fn the_proposals_prompt_states_the_rules_of_the_phase() {
    let prompt = proposals_prompt("Pick a design.", &seat_on("Claude", Cli::Claude));
    for rule in [
        "read-only",
        "Do not create, change or delete any file",
        "tests, builds and grep",
        "at most 500 words",
        "without seeing the other participants' proposals",
    ] {
        assert!(prompt.contains(rule), "missing {rule:?} in {prompt}");
    }
}

/// Every prompt that states the read-only rule, as a seat on `cli` gets it.
fn prompts_on(cli: Cli) -> Vec<String> {
    let draft = Draft { plan: "## Problem\n\nP".into(), disagreements: String::new(), debate_outcome: String::new() };
    let (seat, synth) = (seat_on("Seat", cli), synthesizer_seat(cli));
    vec![
        proposals_prompt("P", &seat),
        debate_prompt(&seat, &[Labelled { seat: "Other", text: "O", verdict: None }], true),
        synthesis_prompt("P", 1, &[], &synth),
        synthesis_prompt("P", 2, &[], &synth),
        review_prompt(1, &draft, &[], 0, false, &seat),
        deadlock_prompt(1, &[], &[], &synth),
        extra_round_deadlock_prompt(2, &[], &[], &synth),
        gate_now_prompt(1, &[], &[], &synth),
        reprompt_prompt(Phase::Review, "No verdict.", cli),
    ]
}

#[test]
fn every_prompt_says_commands_are_disabled_to_a_seat_whose_cli_runs_none() {
    for cli in [Cli::Antigravity, Cli::OpenCode, Cli::Pig] {
        for prompt in prompts_on(cli) {
            assert!(prompt.contains("Shell commands are disabled"), "{cli:?}: {prompt}");
            assert!(!prompt.contains("tests, builds and grep"), "{cli:?}: {prompt}");
        }
    }
}

#[test]
fn every_prompt_allows_analysis_commands_to_a_seat_whose_cli_runs_them() {
    for cli in [Cli::Claude, Cli::Codex] {
        for prompt in prompts_on(cli) {
            assert!(prompt.contains("tests, builds and grep"), "{cli:?}: {prompt}");
            assert!(!prompt.contains("Shell commands are disabled"), "{cli:?}: {prompt}");
        }
    }
}

#[test]
fn two_participants_proposals_prompts_differ_only_in_the_seat_s_name() {
    let claude = proposals_prompt("A problem.", &participant("Claude", None));
    let codex = proposals_prompt("A problem.", &participant("Codex", None));
    assert_ne!(claude, codex);
    assert_eq!(claude.replace("Claude", "Codex"), codex);
}

use crate::slices::group_chat::replies::{Draft, Verdict};

#[test]
fn every_phase_prompt_states_its_reply_cap_in_words_and_that_deliberation_is_read_only() {
    let draft = Draft { plan: "## Problem\n\nP".into(), disagreements: String::new(), debate_outcome: String::new() };
    let table = [
        (proposals_prompt("P", &generalist()), "Use at most 500 words"),
        (synthesis_prompt("P", 1, &[], &synthesizer()), "Use at most 1,000 words"),
        (synthesis_prompt("P", 2, &[], &synthesizer()), "Use at most 1,000 words"),
        (review_prompt(1, &draft, &[], 0, false, &generalist()), "in at most 200 words"),
        (review_prompt(2, &draft, &[], 2, false, &generalist()), "in at most 200 words"),
    ];
    for (prompt, cap) in table {
        assert!(prompt.contains(cap), "missing {cap:?} in {prompt}");
        assert!(prompt.contains("This deliberation is read-only. Do not create, change or delete any file."), "{prompt}");
    }
}

#[test]
fn a_reply_within_twice_its_cap_is_relayed_whole() {
    let text = "one two\n\nthree  four";
    assert_eq!(relayed_copy(text, 2), text);
    assert_eq!(relayed_copy("", 2), "");
}

#[test]
fn a_reply_over_twice_its_cap_is_relayed_cut_with_a_marker_that_says_quay_cut_it() {
    let text = "one two\n\nthree  four five six";
    assert_eq!(
        relayed_copy(text, 2),
        "one two\n\nthree  four\n\n[Quay cut this copy here: the reply ran over 4 words, twice its cap of 2. \
         The room's stream shows it in full.]"
    );
    let long = "word ".repeat(1_500);
    let cut = relayed_copy(&long, 500);
    assert_eq!(cut.split_whitespace().filter(|w| *w == "word").count(), 1_000);
    assert!(cut.contains("over 1,000 words, twice its cap of 500"), "{cut}");
}

#[test]
fn the_synthesizer_gets_every_proposal_word_for_word_under_its_seats_name() {
    let answers = [
        Labelled { seat: "Security", text: "Hash the key.\n\n- with SHA-256", verdict: None },
        Labelled { seat: "Claude", text: "Normalise the path.", verdict: None },
    ];
    let prompt = synthesis_prompt("Why does the cache miss?", 1, &answers, &synthesizer());
    for part in [
        "You are the Synthesizer",
        "You make no proposal of your own and give no verdict.",
        "The problem:\n\nWhy does the cache miss?",
        "### Security\n\nHash the key.\n\n- with SHA-256",
        "### Claude\n\nNormalise the path.",
        "## Problem\n## Agreed approach\n## Rationale\n## Work breakdown\n## Risks and open questions\n## Reservations",
        "## Open disagreements",
        "Quay fills in Problem with the operator's problem statement word for word.",
    ] {
        assert!(prompt.contains(part), "missing {part:?} in {prompt}");
    }
    assert!(prompt.find("### Security").unwrap() < prompt.find("### Claude").unwrap());
}

#[test]
fn a_later_synthesis_gets_every_review_answer_with_its_verdict_and_not_the_problem_again() {
    let answers = [
        Labelled { seat: "Security", text: "Fine.\nVERDICT: AGREE", verdict: Some(Verdict::Agree) },
        Labelled { seat: "Testing", text: "No tests.\nVERDICT: OBJECT", verdict: Some(Verdict::Object) },
    ];
    let prompt = synthesis_prompt("THE-PROBLEM", 2, &answers, &synthesizer());
    for part in ["### Security (AGREE)\n\nFine.\nVERDICT: AGREE", "### Testing (OBJECT)\n\nNo tests.\nVERDICT: OBJECT", "round 2"] {
        assert!(prompt.contains(part), "missing {part:?} in {prompt}");
    }
    assert!(!prompt.contains("THE-PROBLEM"), "the Synthesizer's session already holds the problem");
}

#[test]
fn the_synthesizer_gets_proposals_and_answers_cut_at_twice_their_cap() {
    let long = "word ".repeat(1_200);
    let proposal = synthesis_prompt("P", 1, &[Labelled { seat: "A", text: &long, verdict: None }], &synthesizer());
    assert!(proposal.contains("twice its cap of 500"), "a proposal is cut at 1,000 words");
    let answer = format!("{}\nVERDICT: AGREE", "word ".repeat(500));
    let review = synthesis_prompt("P", 2, &[Labelled { seat: "A", text: &answer, verdict: Some(Verdict::Agree) }], &synthesizer());
    assert!(review.contains("### A (AGREE)"), "the verdict read before the cut is kept");
    assert!(review.contains("twice its cap of 200"), "a Review answer is cut at 400 words");
}

#[test]
fn a_review_prompt_carries_the_draft_the_disagreements_and_the_last_objections() {
    let plan = format!("## Problem\n\nP\n\n## Agreed approach\n\n{}", "plan ".repeat(3_000));
    let draft = Draft { plan: plan.clone(), disagreements: "- Hash or normalise?".into(), debate_outcome: String::new() };
    let objections = [Labelled { seat: "Testing", text: "No tests.\nVERDICT: OBJECT", verdict: Some(Verdict::Object) }];
    let prompt = review_prompt(2, &draft, &objections, 3, false, &generalist());
    for part in [
        "round 2",
        plan.as_str(),
        "The open disagreements:\n\n- Hash or normalise?",
        "In round 1's Review, 3 seats agreed.",
        "### Testing\n\nNo tests.\nVERDICT: OBJECT",
        "`VERDICT: AGREE` or `VERDICT: OBJECT`",
    ] {
        assert!(prompt.contains(part), "missing {:?} in the Review prompt", part.chars().take(60).collect::<String>());
    }
    assert!(!prompt.contains("Quay cut this copy"), "a draft is never cut");
}

#[test]
fn a_first_review_has_no_last_objections_and_says_when_none_are_listed() {
    let draft = Draft { plan: "## Problem\n\nP".into(), disagreements: String::new(), debate_outcome: String::new() };
    let first = review_prompt(1, &draft, &[], 0, false, &generalist());
    assert!(!first.contains("Review, "), "{first}");
    assert!(first.contains("The open disagreements:\n\nNone listed."), "{first}");
    let one = review_prompt(2, &draft, &[], 1, false, &generalist());
    assert!(one.contains("In round 1's Review, 1 seat agreed. No seat objected."), "{one}");
}

#[test]
fn a_seat_that_objected_gets_only_the_other_seats_objections_since_its_session_holds_its_own() {
    let draft = Draft { plan: "## Problem\n\nP".into(), disagreements: String::new(), debate_outcome: String::new() };
    let others = [Labelled { seat: "Testing", text: "No tests.\nVERDICT: OBJECT", verdict: Some(Verdict::Object) }];
    let table = [
        (
            review_prompt(2, &draft, &[], 1, true, &generalist()),
            "In round 1's Review, 1 seat agreed. Your own objection is in your session. No other seat objected.",
        ),
        (
            review_prompt(2, &draft, &others, 0, true, &generalist()),
            "In round 1's Review, 0 seats agreed. Your own objection is in your session. The other seats' \
             objections, word for word:\n\n### Testing\n\nNo tests.",
        ),
    ];
    for (prompt, part) in table {
        assert!(prompt.contains(part), "missing {part:?} in {prompt}");
    }
}

#[test]
fn a_reprompt_says_why_quay_couldnt_read_the_reply_and_the_shape_the_phase_needs() {
    let table: [(Phase, &str, &[&str]); 3] = [
        (
            Phase::Review,
            "The reply didn't end with a verdict line.",
            &["exactly `VERDICT: AGREE` or `VERDICT: OBJECT`, with nothing after it."],
        ),
        (
            Phase::Synthesis,
            "The draft has no Rationale heading.",
            &[
                "under exactly these six headings, each once and in this order: `## Problem`, `## Agreed approach`, \
                 `## Rationale`, `## Work breakdown`, `## Risks and open questions`, `## Reservations`.",
                "`## Open disagreements`",
            ],
        ),
        (
            Phase::Deadlock,
            "The deadlock summary has no Competing options heading.",
            &["the heading `## Competing options`", "`### Option N: <a short title>`", "starts `Backed by:`"],
        ),
    ];
    for (phase, reason, parts) in table {
        for cli in [Cli::Claude, Cli::Antigravity] {
            let prompt = reprompt_prompt(phase, reason, cli);
            assert!(prompt.starts_with(&format!("Quay couldn't read your last reply. {reason}\n\n")), "{prompt}");
            assert!(prompt.contains(read_only_rule(cli)), "{prompt}");
            assert!(prompt.ends_with("Quay asks only this once."), "{prompt}");
            assert!(!prompt.contains("  "), "a run of spaces in {prompt:?}");
            for part in parts {
                assert!(prompt.contains(part), "missing {part:?} in {prompt}");
            }
        }
    }
}

#[test]
fn the_perspective_prompt_adds_one_sentence_after_the_shared_prompt() {
    let prompt = perspective_prompt("The shared prompt.", "Security");
    assert_eq!(
        prompt,
        "The shared prompt.\n\nYour perspective: Security. Propose from that point of view; the other participants \
         each have their own."
    );
}

use crate::slices::group_chat::deadlock::{deadlock_prompt, extra_round_deadlock_prompt, gate_now_prompt};
use crate::slices::group_chat::debate::debate_prompt;
use crate::slices::group_chat::room::{synthesizer_seat, Cli, Seat, SYNTHESIZER_ID};

/// A participant seat as the room's roster names it, on `cli`.
fn seat_on(name: &str, cli: Cli) -> Seat {
    Seat::new("seat-2".into(), name.into(), cli)
}

/// A participant seat as the room's roster names it, with `perspective` when it has one.
fn participant(name: &str, perspective: Option<&str>) -> Seat {
    let mut seat = seat_on(name, Cli::OpenCode);
    seat.perspective = perspective.map(String::from);
    seat
}

#[test]
fn every_phase_prompt_names_the_seat_it_is_sent_to_as_the_roster_does_with_its_perspective_when_it_has_one() {
    let draft = Draft { plan: "## Problem\n\nP".into(), disagreements: String::new(), debate_outcome: String::new() };
    let security = participant("Security 2", Some("Security"));
    let generalist = participant("OpenCode", None);
    let table = [
        (proposals_prompt("P", &generalist), "In this room your name is OpenCode."),
        (proposals_prompt("P", &security), "In this room your name is Security 2."),
        (review_prompt(1, &draft, &[], 0, false, &generalist), "In this room your name is OpenCode."),
        (review_prompt(2, &draft, &[], 1, true, &security), "In this room your name is Security 2, and your perspective is Security."),
    ];
    for (prompt, named) in table {
        assert!(prompt.starts_with("You are a participant in a Group chat"), "{prompt}");
        let line = format!("{named} The room shows what you write under that name; use it whenever you name yourself.");
        assert!(prompt.contains(&line), "missing {line:?} in {prompt}");
    }
    assert!(proposals_prompt("P", &security).ends_with(
        "Your perspective: Security. Propose from that point of view; the other participants each have their own."
    ));
}

#[test]
fn round_1_review_carries_the_debate_outcome_after_open_disagreements_and_round_2_does_not() {
    let draft = Draft {
        plan: "## Problem\n\nP".into(),
        disagreements: "- Cache TTL?".into(),
        debate_outcome: "Changed the draft:\n- Added retry (Alice)\nStill unresolved:\n- None".into(),
    };
    let round1 = review_prompt(1, &draft, &[], 0, false, &generalist());
    let dis_at = round1.find("The open disagreements:\n\n- Cache TTL?").unwrap();
    let out_at = round1
        .find("The Debate outcome:\n\nChanged the draft:\n- Added retry (Alice)\nStill unresolved:\n- None")
        .expect(&round1);
    assert!(dis_at < out_at, "{round1}");

    let round2 = review_prompt(2, &draft, &[], 1, false, &generalist());
    assert!(!round2.contains("The Debate outcome:"), "{round2}");
    assert!(!round2.contains("Added retry (Alice)"), "{round2}");
}

#[test]
fn a_synthesis_reprompt_names_debate_outcome_only_when_asked_for_it() {
    let with_outcome = reprompt_prompt_for(Phase::Synthesis, "The draft has no Debate outcome heading.", Cli::Claude, true);
    for part in ["`## Debate outcome`", "`Changed the draft:`", "`Still unresolved:`"] {
        assert!(with_outcome.contains(part), "missing {part:?} in {with_outcome}");
    }
    let without = reprompt_prompt_for(Phase::Synthesis, "The draft has no Rationale heading.", Cli::Claude, false);
    assert!(!without.contains("Debate outcome"), "{without}");
}

#[test]
fn the_synthesizer_s_prompts_name_it_as_the_roster_does() {
    let synthesizer = synthesizer_seat(Cli::Claude);
    assert_eq!(synthesizer.id, SYNTHESIZER_ID);
    let line = "In this room your name is Synthesizer. The room shows what you write under that name; use it whenever you name yourself.";
    for prompt in [synthesis_prompt("P", 1, &[], &synthesizer), synthesis_prompt("P", 2, &[], &synthesizer)] {
        assert!(prompt.starts_with("You are the Synthesizer in a Group chat"), "{prompt}");
        assert!(prompt.contains(line), "missing {line:?} in {prompt}");
    }
}

/// A generalist participant, as most tests address their prompts.
fn generalist() -> Seat {
    participant("Claude", None)
}

/// The room's Synthesizer.
fn synthesizer() -> Seat {
    synthesizer_seat(Cli::Claude)
}
