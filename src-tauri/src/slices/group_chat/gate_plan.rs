//! The plan the gate's actions apply to: pure functions over a room's gate. At a Consensus gate it
//! is the agreed plan. At a No-consensus gate the operator first picks the leading draft or one of
//! the competing options, and the actions apply to that choice. The facts panel records where the
//! plan came from: as agreed, the leading draft, an option, or edited by the operator.

use serde::{Deserialize, Serialize};

use super::room::{Gate, GateResult};

/// Where the plan the gate's actions apply to came from, as the facts panel records it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PlanSource {
    /// The plan the seats agreed to at a Consensus gate, word for word.
    AsAgreed,
    /// Picked at a No-consensus gate: the leading draft as it stands.
    LeadingDraft,
    /// Picked at a No-consensus gate: competing option `number`.
    Option { number: u32 },
    /// The operator edited the plan and approved the edit without a Review.
    EditedByOperator,
}

/// What the operator can pick at a No-consensus gate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PlanChoice {
    LeadingDraft,
    Option { number: u32 },
}

/// The longest plan edit a room keeps, in characters.
pub const MAX_PLAN_EDIT_CHARS: usize = 100_000;

/// Why a gate action is off at a No-consensus gate before the operator picks.
pub const PICK_FIRST: &str = "Pick the leading draft or one of the competing options first.";

/// The plan the gate's actions apply to: the agreed plan, the operator's approved edit, the
/// leading draft, or the chosen option written into the leading draft. None at a No-consensus
/// gate until the operator picks.
pub fn chosen_plan(gate: &Gate) -> Option<String> {
    match gate.facts.plan {
        None if gate.facts.result == GateResult::NoConsensus => None,
        None | Some(PlanSource::AsAgreed) | Some(PlanSource::EditedByOperator) => Some(gate.plan.clone()),
        Some(PlanSource::LeadingDraft) => {
            Some(gate.deadlock.as_ref().map_or_else(|| gate.plan.clone(), |d| d.leading_draft.clone()))
        }
        Some(PlanSource::Option { number }) => {
            let deadlock = gate.deadlock.as_ref()?;
            let option = deadlock.options.iter().find(|o| o.number == number)?;
            let approach = format!("**Option {number}: {}**\n\n{}", option.title, option.text);
            Some(with_agreed_approach(&deadlock.leading_draft, &approach))
        }
    }
}

/// The source `choice` makes of the plan, when `gate` has that choice: the leading draft, or an
/// option it lists. A Consensus gate has nothing to pick.
pub fn choose(gate: &Gate, choice: PlanChoice) -> Result<PlanSource, String> {
    let Some(deadlock) = gate.deadlock.as_ref().filter(|_| gate.facts.result == GateResult::NoConsensus) else {
        return Err("Only a No-consensus gate has a draft or an option to pick.".to_string());
    };
    match choice {
        PlanChoice::LeadingDraft => Ok(PlanSource::LeadingDraft),
        PlanChoice::Option { number } if deadlock.options.iter().any(|o| o.number == number) => {
            Ok(PlanSource::Option { number })
        }
        PlanChoice::Option { number } => Err(format!("The deadlock summary has no option {number}.")),
    }
}

/// `plan`, a draft under the six headings, with the body of its Agreed approach section replaced by
/// `approach`. A plan without that section gets the approach after it.
fn with_agreed_approach(plan: &str, approach: &str) -> String {
    const HEADING: &str = "## Agreed approach\n\n";
    let Some(start) = plan.find(HEADING).map(|at| at + HEADING.len()) else {
        return format!("{plan}\n\n{HEADING}{approach}");
    };
    let end = plan[start..].find("\n\n## ").map_or(plan.len(), |at| start + at);
    format!("{}{approach}{}", &plan[..start], &plan[end..])
}

/// Reads the operator's plan edit as the tab sends it: kept word for word, and not too long.
pub fn parse_plan_edit(text: &str) -> Result<String, String> {
    let chars = text.chars().count();
    if chars > MAX_PLAN_EDIT_CHARS {
        return Err(format!("The edited plan is {chars} characters long; a room keeps at most {MAX_PLAN_EDIT_CHARS}."));
    }
    Ok(text.to_string())
}

#[cfg(test)]
#[path = "gate_plan_tests.rs"]
mod tests;
