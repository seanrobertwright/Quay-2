use super::*;
use crate::slices::group_chat::deadlock::{DeadlockOption, DeadlockSummary};
use crate::slices::group_chat::room::Facts;

fn plan(approach: &str) -> String {
    format!(
        "## Problem\n\nWhy?\n\n## Agreed approach\n\n{approach}\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. Do it.\n\n\
         ## Risks and open questions\n\nk\n\n## Reservations\n\nnone"
    )
}

fn gate(result: GateResult, source: Option<PlanSource>) -> Gate {
    Gate {
        plan: plan("Cache the index."),
        facts: Facts {
            result,
            rounds_run: 3,
            final_verdicts: Vec::new(),
            benched: Vec::new(),
            cut_off_turns: 0,
            plan: source,
            sat_out: None,
            interjections: None,
            spend: None,
            debate_outcome: None,
        },
        deadlock: (result == GateResult::NoConsensus).then(|| DeadlockSummary {
            leading_draft: plan("Cache the index."),
            options: vec![
                DeadlockOption::new(1, "Rebuild nightly", "Rebuild once a day.", &["seat-1"]),
                DeadlockOption::new(2, "Shard the cache", "Split it\n\nin two.", &["seat-2"]),
            ],
            objections: Vec::new(),
        }),
    }
}

#[test]
fn the_plan_the_actions_apply_to_follows_the_gate_and_the_operators_pick() {
    let table: [(GateResult, Option<PlanSource>, Option<String>); 6] = [
        (GateResult::Consensus, Some(PlanSource::AsAgreed), Some(plan("Cache the index."))),
        // A room saved before the facts named the plan's source reads back as agreed
        (GateResult::Consensus, None, Some(plan("Cache the index."))),
        (GateResult::NoConsensus, None, None),
        (GateResult::NoConsensus, Some(PlanSource::LeadingDraft), Some(plan("Cache the index."))),
        (
            GateResult::NoConsensus,
            Some(PlanSource::Option { number: 2 }),
            Some(plan("**Option 2: Shard the cache**\n\nSplit it\n\nin two.")),
        ),
        (GateResult::NoConsensus, Some(PlanSource::Option { number: 7 }), None),
    ];
    for (result, source, expected) in table {
        assert_eq!(chosen_plan(&gate(result, source)), expected, "{result:?} {source:?}");
    }
}

#[test]
fn an_approved_edit_is_the_gate_plan_itself() {
    let mut edited = gate(GateResult::NoConsensus, Some(PlanSource::EditedByOperator));
    edited.plan = plan("Mine.");
    assert_eq!(chosen_plan(&edited), Some(plan("Mine.")));
}

#[test]
fn only_a_no_consensus_gate_takes_a_pick_and_only_of_an_option_it_lists() {
    let open = gate(GateResult::NoConsensus, None);
    assert_eq!(choose(&open, PlanChoice::LeadingDraft), Ok(PlanSource::LeadingDraft));
    assert_eq!(choose(&open, PlanChoice::Option { number: 1 }), Ok(PlanSource::Option { number: 1 }));
    assert_eq!(choose(&open, PlanChoice::Option { number: 3 }), Err("The deadlock summary has no option 3.".to_string()));
    let agreed = gate(GateResult::Consensus, Some(PlanSource::AsAgreed));
    assert!(choose(&agreed, PlanChoice::LeadingDraft).unwrap_err().contains("Only a No-consensus gate"));
}

#[test]
fn a_plan_edit_is_kept_word_for_word_up_to_its_length() {
    assert_eq!(parse_plan_edit("  ## Problem\n\n<b>x</b>  ").unwrap(), "  ## Problem\n\n<b>x</b>  ");
    assert_eq!(parse_plan_edit("").unwrap(), "");
    assert!(parse_plan_edit(&"é".repeat(MAX_PLAN_EDIT_CHARS)).is_ok());
    let err = parse_plan_edit(&"é".repeat(MAX_PLAN_EDIT_CHARS + 1)).unwrap_err();
    assert_eq!(err, "The edited plan is 100001 characters long; a room keeps at most 100000.");
}
