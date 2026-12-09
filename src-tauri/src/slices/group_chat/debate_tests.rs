use super::*;
use crate::slices::group_chat::adapters::Cli;

fn seat(name: &str, perspective: Option<&str>) -> Seat {
    let mut seat = Seat::new("seat-1".into(), name.into(), Cli::Claude);
    seat.perspective = perspective.map(String::from);
    seat
}

fn proposal<'a>(seat: &'a str, text: &'a str) -> Labelled<'a> {
    Labelled { seat, text, verdict: None }
}

#[test]
fn the_debate_prompt_carries_the_seat_the_rules_the_other_proposals_and_who_reads_the_reply() {
    let others = [proposal("Bob", "BOB-PROPOSAL"), proposal("Carol", "CAROL-PROPOSAL")];
    let prompt = debate_prompt(&seat("Alice", Some("Security")), &others, true);
    for part in [
        "In this room your name is Alice, and your perspective is Security.",
        "Reading and analysis commands, such as tests, builds and grep, are allowed.",
        "### Bob\n\nBOB-PROPOSAL",
        "### Carol\n\nCAROL-PROPOSAL",
        "Address one or two of these seats, and no other: Bob and Carol.",
        "`## To <seat name>`",
        "`Objection:`, `Question:` or `Concession:`",
        "Use at most 300 words in all.",
        "The seats you address won't reply to you.",
        "The Synthesizer reads your reply when it merges the proposals into its first draft.",
    ] {
        assert!(prompt.contains(part), "missing {part:?} in {prompt}");
    }
    // The seat's own proposal is never in it: only the others' are passed in
    assert!(!prompt.contains("### Alice"), "{prompt}");
    assert!(!prompt.contains(NO_PROPOSAL), "{prompt}");
}

#[test]
fn a_seat_with_no_proposal_is_told_it_made_none_and_may_only_answer_the_others() {
    let others = [proposal("Bob", "BOB-PROPOSAL"), proposal("Carol", "CAROL-PROPOSAL")];
    let prompt = debate_prompt(&seat("Alice", None), &others, false);
    assert!(prompt.contains(NO_PROPOSAL), "{prompt}");
    // It comes with the seat's name, before the rules and the proposals
    let name_at = prompt.find("your name is Alice").unwrap();
    let told_at = prompt.find(NO_PROPOSAL).unwrap();
    assert!(name_at < told_at && told_at < prompt.find("This deliberation is read-only.").unwrap(), "{prompt}");
    assert!(prompt.contains("Address one or two of these seats, and no other: Bob and Carol."), "{prompt}");
}

#[test]
fn every_cli_gets_the_same_debate_prompt_but_for_whether_it_can_run_commands() {
    let others = [proposal("Bob", "B")];
    let on = |cli| {
        let mut seat = seat("Alice", None);
        seat.cli = cli;
        debate_prompt(&seat, &others, true)
    };
    let allowed = "Reading and analysis commands, such as tests, builds and grep, are allowed.";
    let disabled = "Shell commands are disabled in this run; inspect files with your file-reading tools instead.";
    let with_commands = on(Cli::Claude);
    assert!(with_commands.contains(allowed), "{with_commands}");
    assert_eq!(on(Cli::Codex), with_commands);
    for cli in [Cli::Antigravity, Cli::OpenCode, Cli::Pig] {
        assert_eq!(on(cli), with_commands.replace(allowed, disabled), "{cli:?}");
    }
}

#[test]
fn the_debate_prompt_cuts_each_proposal_as_synthesis_1_cuts_it() {
    let long = "word ".repeat(2 * PROPOSAL_WORDS + 5);
    let prompt = debate_prompt(&seat("Alice", None), &[proposal("Bob", &long)], true);
    assert!(prompt.contains("[Quay cut this copy here: the reply ran over 1,000 words, twice its cap of 500."), "{prompt}");
}

const SEATS: [&str; 4] = ["Alice", "Bob", "Carol", "Dan"];
/// Dan made no proposal.
const PROPOSED: [&str; 3] = ["Alice", "Bob", "Carol"];

fn read(reply: &str) -> Result<DebateReply, String> {
    parse_debate_reply(reply, "Alice", &SEATS, &PROPOSED)
}

#[test]
fn a_reply_with_one_or_two_valid_headings_is_read_with_its_targets_and_without_its_preamble() {
    let one = read("Here is my reply.\n\n## To Bob\n\n- Objection: too slow.\n").unwrap();
    assert_eq!(one, DebateReply { to: vec!["Bob".into()], text: "## To Bob\n\n- Objection: too slow.".into() });
    // Headings at another level, bold, with a colon or in another case still name the seat as the room names it
    let two = read("### to carol:\n\n- Question: why?\n\n## **To Bob**\n\n- Concession: fair.").unwrap();
    assert_eq!(two.to, ["Carol", "Bob"]);
    assert!(two.text.starts_with("### to carol:"), "{}", two.text);
    // Bullet labels are asked for but never checked
    assert_eq!(read("## To Bob\n\nI just disagree.").unwrap().to, ["Bob"]);
}

#[test]
fn a_reply_whose_headings_break_a_rule_is_refused_with_what_was_wrong() {
    let table = [
        ("No headings at all.", "The reply has no `## To <seat name>` heading."),
        ("## To Bob\n\nx\n\n## To Carol\n\ny\n\n## To Bob\n\nz", "The reply addresses Bob twice."),
        ("## To Bob\n\n## To Carol\n\n## To Dan", "The reply addresses Dan, which made no proposal."),
        (
            "## To Bob\n\nx\n\n## To Carol\n\ny\n\n### To Bob",
            "The reply addresses Bob twice.",
        ),
        ("## To Zed\n\nx", "The reply addresses \"Zed\", which is no seat in the room."),
        ("## To Alice\n\nx", "The reply addresses its own seat, Alice."),
        ("## To Dan\n\nx", "The reply addresses Dan, which made no proposal."),
    ];
    for (reply, why) in table {
        assert_eq!(read(reply).unwrap_err(), why, "{reply:?}");
    }
    let three = parse_debate_reply("## To Bob\n\n## To Carol\n\n## To Dan", "Alice", &SEATS, &SEATS).unwrap_err();
    assert_eq!(three, "The reply addresses 3 seats; it may address at most 2.");
}

#[test]
fn a_name_in_a_refusal_is_cut_to_80_characters() {
    let long = "Z".repeat(200);
    let why = read(&format!("## To {long}")).unwrap_err();
    assert_eq!(why, format!("The reply addresses \"{}\", which is no seat in the room.", "Z".repeat(80)));
}

#[test]
fn the_first_draft_s_prompt_carries_each_debate_reply_after_the_proposals_with_its_to_line_cut_at_600_words() {
    let to = vec!["Bob".to_string(), "Carol".to_string()];
    let long = "word ".repeat(2 * DEBATE_WORDS + 5);
    let replies =
        [Addressed { seat: "Alice", to: &to, text: "## To Bob\n\n- Objection: no." }, Addressed { seat: "Bob", to: &to[1..], text: &long }];
    let prompt = with_debate_replies("THE-SYNTHESIS-PROMPT", &replies, &[]);
    assert!(prompt.starts_with("THE-SYNTHESIS-PROMPT\n\n"), "{prompt}");
    assert!(prompt.contains("### Alice, to Bob and Carol\n\n## To Bob\n\n- Objection: no."), "{prompt}");
    assert!(prompt.contains("### Bob, to Carol\n\n"), "{prompt}");
    assert!(prompt.contains("[Quay cut this copy here: the reply ran over 600 words, twice its cap of 300."), "{prompt}");
    assert!(with_debate_replies("P", &[], &[]).ends_with("word for word:\n\n(none)"));
    assert!(!prompt.contains("silence"), "{prompt}");
}

#[test]
fn the_first_draft_s_prompt_names_the_seats_that_sent_no_debate_reply_and_says_silence_is_not_agreement() {
    let to = vec!["Bob".to_string()];
    let replies = [Addressed { seat: "Alice", to: &to, text: "## To Bob\n\n- Objection: no." }];
    let prompt = with_debate_replies("P", &replies, &["Carol", "Dan"]);
    let listed_at = prompt.find("### Alice, to Bob").unwrap();
    let named_at = prompt.find("No Debate reply came from Carol and Dan.").expect(&prompt);
    assert!(listed_at < named_at, "{prompt}");
    assert!(prompt.ends_with("Their silence is not agreement: don't read it as agreement with any proposal or reply."), "{prompt}");
    let none = with_debate_replies("P", &[], &["Alice"]);
    assert!(none.contains("word for word:\n\n(none)\n\nNo Debate reply came from Alice."), "{none}");
    assert!(!none.contains("Debate outcome"), "no Debate outcome is asked when no seat replied: {none}");
}

#[test]
fn the_first_draft_s_prompt_asks_for_debate_outcome_only_when_at_least_one_seat_replied() {
    let to = vec!["Bob".to_string()];
    let replies = [Addressed { seat: "Alice", to: &to, text: "## To Bob\n\n- Objection: no." }];
    let prompt = with_debate_replies("P", &replies, &[]);
    for part in ["`## Open disagreements`", "`## Debate outcome`", "`Changed the draft:`", "`Still unresolved:`", "Either list may say None."] {
        assert!(prompt.contains(part), "missing {part:?} in {prompt}");
    }
    assert!(!with_debate_replies("P", &[], &[]).contains("Debate outcome"));
}
