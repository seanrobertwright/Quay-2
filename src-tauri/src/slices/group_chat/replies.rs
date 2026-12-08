//! The reply parsers: pure functions that read what a seat's reply must hold in its phase. A
//! Review reply ends with its verdict line; a Synthesis reply holds a draft plan under six fixed
//! headings. A reply that lacks the shape is never guessed at.

use serde::{Deserialize, Serialize};

/// A participant's answer to a draft, from the last line of its Review reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Agree,
    Object,
}

/// The verdict a Review reply ends with: its last non-empty line, which must be exactly
/// `VERDICT: AGREE` or `VERDICT: OBJECT`. Any other ending is an unreadable turn, `None`.
pub fn parse_verdict(reply: &str) -> Option<Verdict> {
    match reply.lines().map(str::trim).rfind(|line| !line.is_empty())? {
        "VERDICT: AGREE" => Some(Verdict::Agree),
        "VERDICT: OBJECT" => Some(Verdict::Object),
        _ => None,
    }
}

/// The six headings of every draft plan, in the order a draft is kept in.
pub const DRAFT_HEADINGS: [&str; 6] =
    ["Problem", "Agreed approach", "Rationale", "Work breakdown", "Risks and open questions", "Reservations"];

/// The heading under which the Synthesizer lists the open disagreements, after the six sections.
/// It is not part of the draft plan.
pub const DISAGREEMENTS_HEADING: &str = "Open disagreements";

/// The heading under which the Synthesizer reports what the Debate changed and left unresolved,
/// after Open disagreements in a debate room's first draft. It is not part of the draft plan.
pub const DEBATE_OUTCOME_HEADING: &str = "Debate outcome";

/// A Synthesis reply read as a draft plan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    /// The draft plan in Markdown: the six sections in their fixed order, with Problem holding the
    /// operator's problem statement word for word.
    pub plan: String,
    /// What the Synthesizer listed under Open disagreements, or empty when it listed none.
    pub disagreements: String,
    /// What the Synthesizer listed under Debate outcome in a debate room's first draft, or empty.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub debate_outcome: String,
}

/// Reads a Synthesis reply as a draft plan. Each of the six headings must appear once, as a
/// Markdown heading; a draft with one missing or repeated is a failed turn, and the error says
/// which. Quay fills in Problem with `problem`, word for word, whatever the Synthesizer wrote there.
/// Text before the first heading is left out.
pub fn parse_draft(reply: &str, problem: &str) -> Result<Draft, String> {
    parse_draft_with_outcome(reply, problem, false)
}

/// [`parse_draft`], optionally requiring the `## Debate outcome` heading (checked on a debate room's
/// first draft before its corrective re-prompt; only the heading is checked, not its labels).
pub fn parse_draft_with_outcome(reply: &str, problem: &str, require_debate_outcome: bool) -> Result<Draft, String> {
    // The body of each heading found, by its index: the six headings, Open disagreements, then Debate outcome
    let mut bodies: [Option<Vec<&str>>; 8] = Default::default();
    let mut current: Option<usize> = None;
    for line in reply.lines() {
        if let Some(index) = known_heading(line) {
            if bodies[index].is_some() {
                return Err(format!("The draft has its {} heading more than once.", heading_name(index)));
            }
            bodies[index] = Some(Vec::new());
            current = Some(index);
        } else if let Some(body) = current.and_then(|index| bodies[index].as_mut()) {
            body.push(line);
        }
    }
    if let Some(index) = (0..DRAFT_HEADINGS.len()).find(|&index| bodies[index].is_none()) {
        return Err(format!("The draft has no {} heading.", heading_name(index)));
    }
    let outcome_index = DRAFT_HEADINGS.len() + 1;
    if require_debate_outcome && bodies[outcome_index].is_none() {
        return Err(format!("The draft has no {DEBATE_OUTCOME_HEADING} heading."));
    }
    let text = |index: usize| bodies[index].as_ref().map(|body| body.join("\n").trim().to_string()).unwrap_or_default();
    let plan = DRAFT_HEADINGS
        .iter()
        .enumerate()
        .map(|(index, heading)| {
            let body = if index == 0 { problem.to_string() } else { text(index) };
            format!("## {heading}\n\n{body}")
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    Ok(Draft { plan, disagreements: text(DRAFT_HEADINGS.len()), debate_outcome: text(outcome_index) })
}

fn heading_name(index: usize) -> &'static str {
    if let Some(heading) = DRAFT_HEADINGS.get(index) {
        heading
    } else if index == DRAFT_HEADINGS.len() {
        DISAGREEMENTS_HEADING
    } else {
        DEBATE_OUTCOME_HEADING
    }
}

/// Which of the six headings, Open disagreements, or Debate outcome `line` is: a Markdown heading
/// at any level, in any letter case, optionally numbered, bold or ending in a colon.
pub(super) fn known_heading(line: &str) -> Option<usize> {
    let line = line.trim();
    let rest = line.trim_start_matches('#');
    if rest.len() == line.len() || !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let mut name = rest.trim().trim_end_matches('#').trim();
    name = name.strip_prefix("**").and_then(|n| n.strip_suffix("**")).unwrap_or(name).trim();
    name = name.strip_suffix(':').unwrap_or(name).trim();
    let unnumbered = name.trim_start_matches(|c: char| c.is_ascii_digit());
    if unnumbered.len() < name.len() {
        if let Some(after) = unnumbered.strip_prefix('.') {
            name = after.trim();
        }
    }
    (0..=(DRAFT_HEADINGS.len() + 1)).find(|&index| heading_name(index).eq_ignore_ascii_case(name))
}

#[cfg(test)]
#[path = "replies_tests.rs"]
mod tests;
