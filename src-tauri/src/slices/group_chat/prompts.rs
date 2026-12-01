//! The prompt builder: pure functions from a room's state to the prompt of each phase. Quay shows
//! each prompt in the stream word for word, as its moderator.

/// The most words a Proposal should have, which the Proposals prompt states.
pub const PROPOSAL_WORDS: usize = 500;

/// What every participant is asked in Proposals. It is built from the problem alone, so no
/// participant's prompt can carry another's reply: the phase is blind.
pub fn proposals_prompt(problem: &str) -> String {
    format!(
        "You are a participant in a Group chat: several agents each propose an answer to the \
         problem below, and Quay moderates.\n\n\
         This deliberation is read-only. Do not create, change or delete any file. Reading and \
         analysis commands, such as tests, builds and grep, are allowed.\n\n\
         Write your proposal: how you would solve the problem, and why. Use at most \
         {PROPOSAL_WORDS} words. You write it without seeing the other participants' proposals.\n\n\
         The problem:\n\n{problem}"
    )
}

#[cfg(test)]
#[path = "prompts_tests.rs"]
mod tests;
