//! The Debate: the optional phase, round 0, between Proposals and Synthesis 1. Each participant
//! answers one or two other seats' proposals under `## To <seat>` headings, and only the
//! Synthesizer reads the replies. Pure functions for the Debate prompt, the check of a reply's
//! headings, and the replies as the first draft's prompt carries them.

use super::prompts::{labelled, read_only_rule, relayed_copy, your_name_and_perspective, Labelled, PROPOSAL_WORDS};
use super::replies::{DEBATE_OUTCOME_HEADING, DISAGREEMENTS_HEADING};
use super::room::Seat;

/// The most words a Debate reply should have, which the Debate prompt states. Quay passes a reply
/// on whole up to twice this, then cut.
pub const DEBATE_WORDS: usize = 300;

/// The most seats one Debate reply addresses.
pub const MAX_ADDRESSED: usize = 2;

/// What the Debate prompt tells a seat that made no proposal.
pub const NO_PROPOSAL: &str =
    "You made no proposal in Proposals, so you may only answer the other participants' proposals.";

/// What starts the heading of each section of a Debate reply, before the addressed seat's name.
pub const TO_HEADING: &str = "To ";

/// The format a Debate reply must have, as the Debate prompt and its corrective re-prompt state it.
pub fn reply_format(names: &[&str]) -> String {
    format!(
        "Address one or two of these seats, and no other: {}. Put what you say to each seat under its \
         own heading, `## To <seat name>`, with the seat's name exactly as written here, and address no \
         seat twice. Under each heading, write a list whose items each start with `Objection:`, \
         `Question:` or `Concession:`. Use at most {DEBATE_WORDS} words in all. Quay reads the headings \
         and drops anything before the first one.",
        in_a_list(names)
    )
}

/// What participant `seat` is asked in the Debate: its name and perspective, the read-only rule,
/// every other seat's proposal under its name, cut as Synthesis 1 cuts them, the seats it may
/// address, the reply format and its cap, and who reads the reply. `others` are the proposals of the
/// seats other than `seat`, so its own proposal, which its session already holds, isn't repeated.
/// A seat that made no proposal (`proposed` unset) is told so after its name. Every CLI gets the
/// same prompt but for the read-only rule, which says whether a seat on `seat.cli` can run commands.
pub fn debate_prompt(seat: &Seat, others: &[Labelled], proposed: bool) -> String {
    let names: Vec<&str> = others.iter().map(|answer| answer.seat).collect();
    let none = if proposed { String::new() } else { format!(" {NO_PROPOSAL}") };
    format!(
        "You are a participant in a Group chat. This is the Debate: before the Synthesizer writes its \
         first draft, each participant answers the other participants' proposals. {}{none}\n\n\
         {}\n\n\
         {}\n\n\
         The seats you address won't reply to you. The Synthesizer reads your reply when it merges the \
         proposals into its first draft.\n\n\
         The other participants' proposals, word for word:\n\n{}",
        your_name_and_perspective(seat),
        read_only_rule(seat.cli),
        reply_format(&names),
        labelled(others, PROPOSAL_WORDS, false),
    )
}

/// `names` as a sentence lists them: "A", "A and B", "A, B and C".
fn in_a_list(names: &[&str]) -> String {
    match names {
        [] => "(none)".to_string(),
        [one] => one.to_string(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

/// A Debate reply as Quay read it: the seats it addresses, by their names in the room, in the order
/// of its headings, and its text from its first heading on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DebateReply {
    pub to: Vec<String>,
    pub text: String,
}

/// Reads `reply`, the Debate reply of the seat named `own`, against the room's participant `seats`
/// and those of them that made a proposal, `proposed`. Its `## To <seat>` headings (at any heading
/// level, in any letter case) must be one or two, each naming another seat that made a proposal,
/// with no seat named twice; the error says what was wrong. Only the headings are checked, not the
/// items under them. Text before the first heading is dropped.
pub fn parse_debate_reply(reply: &str, own: &str, seats: &[&str], proposed: &[&str]) -> Result<DebateReply, String> {
    let mut to: Vec<String> = Vec::new();
    let mut start: Option<usize> = None;
    let mut offset = 0;
    for line in reply.split_inclusive('\n') {
        if let Some(name) = to_heading(line) {
            start.get_or_insert(offset);
            let shown: String = name.chars().take(80).collect();
            let Some(seat) = seats.iter().find(|seat| seat.eq_ignore_ascii_case(name)) else {
                return Err(format!("The reply addresses \"{shown}\", which is no seat in the room."));
            };
            if seat.eq_ignore_ascii_case(own) {
                return Err(format!("The reply addresses its own seat, {seat}."));
            }
            if !proposed.contains(seat) {
                return Err(format!("The reply addresses {seat}, which made no proposal."));
            }
            if to.iter().any(|named| named == seat) {
                return Err(format!("The reply addresses {seat} twice."));
            }
            to.push(seat.to_string());
        }
        offset += line.len();
    }
    match (start, to.len()) {
        (None, _) => Err("The reply has no `## To <seat name>` heading.".to_string()),
        (Some(_), count) if count > MAX_ADDRESSED => {
            Err(format!("The reply addresses {count} seats; it may address at most {MAX_ADDRESSED}."))
        }
        (Some(start), _) => Ok(DebateReply { to, text: reply[start..].trim_end().to_string() }),
    }
}

/// The seat name a `## To <seat>` heading names, or none for any other line: a Markdown heading at
/// any level, optionally bold or ending in a colon, whose text starts with "To ".
fn to_heading(line: &str) -> Option<&str> {
    let line = line.trim();
    let rest = line.trim_start_matches('#');
    if rest.len() == line.len() || !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let mut text = rest.trim().trim_end_matches('#').trim();
    text = text.strip_prefix("**").and_then(|t| t.strip_suffix("**")).unwrap_or(text).trim();
    text = text.strip_suffix(':').unwrap_or(text).trim();
    let prefix = text.get(..TO_HEADING.len())?;
    prefix.eq_ignore_ascii_case(TO_HEADING).then(|| text[TO_HEADING.len()..].trim())
}

/// One Debate reply as the first draft's prompt carries it: its seat's name, the seats it
/// addressed, and its text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Addressed<'a> {
    pub seat: &'a str,
    pub to: &'a [String],
    pub text: &'a str,
}

/// `prompt`, the Synthesizer's round 1 prompt in a debate room, with the Debate replies after the
/// proposals: each under its seat's name with its "to" line, cut at twice `DEBATE_WORDS` words.
/// When at least one seat replied, it asks for `## Debate outcome` after Open disagreements, with
/// `Changed the draft:` and `Still unresolved:` lists; when no seat replied, it doesn't. Then,
/// when there are any, the `silent` participant seats that sent no Debate reply, named so the
/// Synthesizer doesn't take their silence for agreement.
pub fn with_debate_replies(prompt: &str, replies: &[Addressed], silent: &[&str]) -> String {
    let outcome = if replies.is_empty() {
        String::new()
    } else {
        format!(
            " After `## {DISAGREEMENTS_HEADING}`, add the heading `## {DEBATE_OUTCOME_HEADING}` with \
             two labelled lists: `Changed the draft:` (each objection, the seat that raised it, and \
             what changed) and `Still unresolved:` (each objection and the seat that raised it). \
             Either list may say None."
        )
    };
    let listed = if replies.is_empty() {
        "(none)".to_string()
    } else {
        replies
            .iter()
            .map(|reply| {
                let to: Vec<&str> = reply.to.iter().map(String::as_str).collect();
                format!("### {}, to {}\n\n{}", reply.seat, in_a_list(&to), relayed_copy(reply.text, DEBATE_WORDS))
            })
            .collect::<Vec<_>>()
            .join("\n\n")
    };
    let silence = if silent.is_empty() {
        String::new()
    } else {
        format!(
            "\n\nNo Debate reply came from {}. Their silence is not agreement: don't read it as agreement \
             with any proposal or reply.",
            in_a_list(silent)
        )
    };
    format!(
        "{prompt}\n\nThis room ran a Debate after Proposals: each participant answered one or two other \
         seats' proposals. Weigh these replies when you merge the proposals.{outcome} The Debate replies, word for \
         word:\n\n{listed}{silence}"
    )
}

#[cfg(test)]
#[path = "debate_tests.rs"]
mod tests;
