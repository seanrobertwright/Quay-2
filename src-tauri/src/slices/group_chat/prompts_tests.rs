use super::*;

#[test]
fn the_proposals_prompt_carries_the_problem_word_for_word() {
    let problem = "Why does the cache miss?\n\nIt fails on `run --fast` & only on Windows.";
    let prompt = proposals_prompt(problem);
    assert!(prompt.ends_with(problem), "{prompt}");
}

#[test]
fn the_proposals_prompt_states_the_rules_of_the_phase() {
    let prompt = proposals_prompt("Pick a design.");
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

#[test]
fn every_participant_gets_the_same_proposals_prompt() {
    assert_eq!(proposals_prompt("A problem."), proposals_prompt("A problem."));
}
