use super::*;

#[test]
fn only_the_last_non_empty_line_is_read_as_the_verdict() {
    let table: [(&str, Option<Verdict>); 14] = [
        ("I agree.\nVERDICT: AGREE", Some(Verdict::Agree)),
        ("Too risky.\n\nVERDICT: OBJECT", Some(Verdict::Object)),
        ("Fine.\r\nVERDICT: AGREE\r\n\r\n  \n", Some(Verdict::Agree)),
        ("VERDICT: AGREE", Some(Verdict::Agree)),
        ("  VERDICT: OBJECT  ", Some(Verdict::Object)),
        // The verdict must be the last line, not an earlier one
        ("VERDICT: AGREE\nbut on reflection, no.", None),
        ("VERDICT: OBJECT\nVERDICT: AGREE\nThanks.", None),
        ("verdict: agree", None),
        ("VERDICT: Agree", None),
        ("**VERDICT: AGREE**", None),
        ("VERDICT: AGREE.", None),
        ("VERDICT:AGREE", None),
        ("VERDICT: ABSTAIN", None),
        ("", None),
    ];
    for (reply, want) in table {
        assert_eq!(parse_verdict(reply), want, "{reply:?}");
    }
}

const PROBLEM: &str = "Why does the cache miss?\n\nOnly on Windows & only with `--fast`.";

/// A draft with every heading, the Synthesizer's own Problem text, and a preamble.
const DRAFT: &str = "Here is my draft.\n\n\
## Problem\n\nThe cache misses.\n\n\
## Agreed approach\n\nKey the cache on the normalised path.\n\n\
## Rationale\n\nWindows paths differ in case.\n\n\
## Work breakdown\n\n1. Normalise paths.\n2. Add a test.\n\n### Detail\n\nA sub-heading stays in its section.\n\n\
## Risks and open questions\n\nNone known.\n\n\
## Reservations\n\nClaude 2: \"I'd rather hash.\"\n\n\
## Open disagreements\n\n- Hash or normalise?\n";

const PLAN: &str = "## Problem\n\nWhy does the cache miss?\n\nOnly on Windows & only with `--fast`.\n\n\
## Agreed approach\n\nKey the cache on the normalised path.\n\n\
## Rationale\n\nWindows paths differ in case.\n\n\
## Work breakdown\n\n1. Normalise paths.\n2. Add a test.\n\n### Detail\n\nA sub-heading stays in its section.\n\n\
## Risks and open questions\n\nNone known.\n\n\
## Reservations\n\nClaude 2: \"I'd rather hash.\"";

#[test]
fn a_draft_is_kept_in_its_six_sections_with_the_problem_word_for_word() {
    let draft = parse_draft(DRAFT, PROBLEM).unwrap();
    assert_eq!(draft.plan, PLAN);
    assert_eq!(draft.disagreements, "- Hash or normalise?");
}

#[test]
fn headings_are_read_at_any_level_in_any_order_and_in_any_letter_case() {
    let reply = "# 1. PROBLEM\nx\n### Reservations:\nnone\n## agreed approach\na\n## Rationale\nr\n\
                 ## **Work breakdown**\n1. t\n## Risks and open questions ##\nk";
    let draft = parse_draft(reply, "P").unwrap();
    assert_eq!(
        draft.plan,
        "## Problem\n\nP\n\n## Agreed approach\n\na\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. t\n\n\
         ## Risks and open questions\n\nk\n\n## Reservations\n\nnone"
    );
    assert_eq!(draft.disagreements, "", "no Open disagreements heading lists none");
}

#[test]
fn a_draft_with_a_heading_missing_or_repeated_is_refused_naming_it() {
    let table = [
        (DRAFT.replace("## Rationale", "Rationale"), "no Rationale heading"),
        (DRAFT.replace("## Problem\n\nThe cache misses.\n\n", ""), "no Problem heading"),
        (DRAFT.replace("## Reservations", "Reservations:"), "no Reservations heading"),
        (format!("{DRAFT}\n## Agreed approach\n\nAgain."), "Agreed approach heading more than once"),
        ("No headings at all.".to_string(), "no Problem heading"),
        (String::new(), "no Problem heading"),
    ];
    for (reply, says) in table {
        let err = parse_draft(&reply, PROBLEM).unwrap_err();
        assert!(err.contains(says), "{err:?} lacks {says:?}");
    }
}

#[test]
fn debate_outcome_is_parsed_outside_the_six_section_plan_and_checked_only_by_heading() {
    let outcome = "Changed the draft:\n- Added retry (Alice)\nStill unresolved:\n- None";
    let with_outcome = format!("{DRAFT}\n## Debate outcome\n\n{outcome}\n");
    let parsed = parse_draft_with_outcome(&with_outcome, PROBLEM, true).unwrap();
    assert_eq!(parsed.plan, PLAN);
    assert_eq!(parsed.disagreements, "- Hash or normalise?");
    assert_eq!(parsed.debate_outcome, outcome);

    // Only the heading is checked, not the two labels
    let unlabelled = format!("{DRAFT}\n### debate outcome:\n\nAlice's point changed the cache key.");
    let parsed_unlabelled = parse_draft_with_outcome(&unlabelled, PROBLEM, true).unwrap();
    assert_eq!(parsed_unlabelled.debate_outcome, "Alice's point changed the cache key.");

    // Missing Debate outcome fails when required, and succeeds empty when not required
    let err = parse_draft_with_outcome(DRAFT, PROBLEM, true).unwrap_err();
    assert!(err.contains("no Debate outcome heading"), "{err}");
    let optional = parse_draft_with_outcome(DRAFT, PROBLEM, false).unwrap();
    assert_eq!(optional.debate_outcome, "");

    // Repeated Debate outcome heading is refused
    let repeated = format!("{with_outcome}\n## Debate outcome\n\nAgain.");
    assert!(parse_draft_with_outcome(&repeated, PROBLEM, true).unwrap_err().contains("Debate outcome heading more than once"));

    // Old Draft JSON without debateOutcome parses with it empty
    let old: Draft = serde_json::from_str(r#"{"plan":"p","disagreements":"d"}"#).unwrap();
    assert_eq!(old.debate_outcome, "");
}
