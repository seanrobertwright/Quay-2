//! The deadlock summary: what a room that reached its round cap, or an extra round the operator
//! granted at the gate, without consensus, or that the operator sent to the gate from its budget
//! pause, takes to its No-consensus gate. The
//! Synthesizer's one closing turn names the competing options and the seats that back each; Quay
//! adds the leading draft and the final round's open objections word for word from its own record,
//! so no model can reword either.

use serde::{Deserialize, Serialize};

use super::prompts::{labelled, read_only_rule, your_name_and_perspective, Labelled, REVIEW_WORDS};
use super::room::Seat;

/// The most competing options a deadlock summary lists.
pub const MAX_OPTIONS: usize = 3;

/// The heading the Synthesizer lists the competing options under.
pub const OPTIONS_HEADING: &str = "Competing options";

/// What ends each option: the names of the seats that back it.
pub const BACKED_BY: &str = "Backed by:";

/// One competing option as the Synthesizer described it, with the participant seats that back it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockOption {
    /// The option's number, from 1, in the order the Synthesizer listed it.
    pub number: u32,
    pub title: String,
    pub text: String,
    /// The ids of the participant seats that back it, in the order the Synthesizer named them.
    pub backers: Vec<String>,
}

#[cfg(test)]
impl DeadlockOption {
    /// Option `number`, titled `title`, backed by the seats with ids `backers`.
    pub(crate) fn new(number: u32, title: &str, text: &str, backers: &[&str]) -> Self {
        DeadlockOption {
            number,
            title: title.to_string(),
            text: text.to_string(),
            backers: backers.iter().map(|b| b.to_string()).collect(),
        }
    }
}

/// One participant's objection in the final round's Review, word for word.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Objection {
    pub seat_id: String,
    pub text: String,
}

/// What a No-consensus gate shows besides its facts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlockSummary {
    /// The room's latest draft plan, word for word.
    pub leading_draft: String,
    /// At most `MAX_OPTIONS`.
    pub options: Vec<DeadlockOption>,
    /// The final round's objections, in seat order.
    pub objections: Vec<Objection>,
}

/// What the Synthesizer is asked for the deadlock summary, after the room ran `rounds` rounds.
/// `answers` are the final Review's answers that gave a verdict, and `seats` the participants whose
/// names an option may give as its backers.
pub fn deadlock_prompt(rounds: u32, answers: &[Labelled], seats: &[Seat], synthesizer: &Seat) -> String {
    let rounds_word = if rounds == 1 { "round" } else { "rounds" };
    let why = format!("The room has run its round cap of {rounds} {rounds_word} without consensus");
    summary_prompt(&why, &format!("The answers to your draft in round {rounds}'s Review"), answers, seats, synthesizer)
}

/// What the Synthesizer is asked for the deadlock summary after the extra round the operator granted
/// at the gate, round `round`, ended without consensus. `answers` are that round's Review answers
/// that gave a verdict.
pub fn extra_round_deadlock_prompt(round: u32, answers: &[Labelled], seats: &[Seat], synthesizer: &Seat) -> String {
    let why = "The room has run the extra round the operator asked for at the gate without consensus";
    summary_prompt(why, &format!("The answers to the draft in round {round}'s Review"), answers, seats, synthesizer)
}

/// What the Synthesizer is asked for the deadlock summary when the room reached its budget and the
/// operator chose Go to the gate now. `round` is the round of the latest draft, and `answers` are
/// its Review's answers so far that gave a verdict, which may be none.
pub fn gate_now_prompt(round: u32, answers: &[Labelled], seats: &[Seat], synthesizer: &Seat) -> String {
    let why = "The room reached its budget, and the operator chose to go to the gate now without consensus";
    let heading = if answers.is_empty() {
        format!("Your draft in round {round} has had no Review answers yet. The answers so far")
    } else {
        format!("The answers so far to your draft in round {round}'s Review")
    };
    summary_prompt(why, &heading, answers, seats, synthesizer)
}

/// The deadlock summary prompt: the Synthesizer's name, `why` the room is at its end, the task,
/// then `answers` under `answers_heading`.
fn summary_prompt(why: &str, answers_heading: &str, answers: &[Labelled], seats: &[Seat], synthesizer: &Seat) -> String {
    let names: Vec<&str> = seats.iter().map(|s| s.name.as_str()).collect();
    format!(
        "You are the Synthesizer in a Group chat. {} {why}, so this is your deadlock summary, the last \
         turn before the operator decides.\n\n\
         {}\n\n\
         Quay shows the operator your latest draft plan as the leading draft, and the final \
         round's objections word for word. Don't repeat either. Your task is to list the competing \
         options: the distinct approaches, other than the leading draft as it stands, that some \
         seats back. List at most {MAX_OPTIONS}.\n\n\
         Write the heading `## {OPTIONS_HEADING}`. Under it, give each option a heading \
         `### Option N: <a short title>`, describe the option, and end it with one line that \
         starts `{BACKED_BY}` followed by the names of the seats that back it, separated by \
         commas. Use only these seat names: {}. If no seat backs any option other than the \
         leading draft, write None under the heading. Write nothing after the options.\n\n\
         {answers_heading}, word for word:\n\n{}",
        your_name_and_perspective(synthesizer),
        read_only_rule(synthesizer.cli),
        names.join(", "),
        labelled(answers, REVIEW_WORDS, true),
    )
}

/// Reads the Synthesizer's deadlock summary reply as its competing options. The reply must have the
/// Competing options heading; under it, each option heading starts with Option and each option
/// ends with a Backed by line naming at least one of `seats`. Under the heading, None, or nothing,
/// means no option. A reply that lacks the shape is a failed turn, and the error says why.
pub fn parse_options(reply: &str, seats: &[Seat]) -> Result<Vec<DeadlockOption>, String> {
    let mut lines = reply.lines();
    if !lines.by_ref().any(|line| heading(line).is_some_and(|h| h.eq_ignore_ascii_case(OPTIONS_HEADING))) {
        return Err(format!("The deadlock summary has no {OPTIONS_HEADING} heading."));
    }
    // The text above the first option, and each option's title and lines
    let mut preamble: Vec<&str> = Vec::new();
    let mut found: Vec<(String, Vec<&str>)> = Vec::new();
    for line in lines {
        match heading(line) {
            Some(h) => match option_title(h) {
                Some(title) => found.push((title, Vec::new())),
                // Any other heading ends the options
                None => break,
            },
            None => match found.last_mut() {
                Some((_, body)) => body.push(line),
                None => preamble.push(line),
            },
        }
    }
    if found.is_empty() {
        let said = preamble.join("\n");
        let said = said.trim().trim_end_matches('.');
        if said.is_empty() || said.eq_ignore_ascii_case("none") {
            return Ok(Vec::new());
        }
        return Err("The deadlock summary lists no option under an Option heading, and doesn't say None.".to_string());
    }
    if found.len() > MAX_OPTIONS {
        return Err(format!("The deadlock summary lists {} options; it may list at most {MAX_OPTIONS}.", found.len()));
    }
    found
        .into_iter()
        .zip(1u32..)
        .map(|((title, body), number)| {
            let title = if title.is_empty() { format!("Option {number}") } else { title };
            let last = body.iter().rposition(|line| !line.trim().is_empty());
            let backed = last.and_then(|at| strip_prefix_ignore_case(body[at].trim(), BACKED_BY).map(|rest| (at, rest)));
            let Some((at, rest)) = backed else {
                return Err(format!("Option {number} doesn't end with a line that names the seats that back it."));
            };
            let backers = parse_backers(rest, seats).map_err(|e| format!("Option {number}: {e}"))?;
            let text = body[..at].join("\n").trim().to_string();
            Ok(DeadlockOption { number, title, text, backers })
        })
        .collect()
}

/// The ids of the seats `names` lists, read as seat names separated by commas, semicolons or
/// "and". A name is matched whole and in any letter case, longest first, so a seat name may itself
/// hold a comma. An unknown name is refused, and at least one seat must be named.
fn parse_backers(names: &str, seats: &[Seat]) -> Result<Vec<String>, String> {
    let mut by_length: Vec<&Seat> = seats.iter().collect();
    by_length.sort_by_key(|s| std::cmp::Reverse(s.name.len()));
    let is_separator = |c: char| c == ',' || c == ';' || c == '.' || c == '&' || c == '*' || c.is_whitespace();
    let mut rest = names;
    let mut backers: Vec<String> = Vec::new();
    loop {
        rest = rest.trim_start_matches(is_separator);
        if let Some(after) = strip_prefix_ignore_case(rest, "and") {
            if after.is_empty() || after.starts_with(is_separator) {
                rest = after.trim_start_matches(is_separator);
            }
        }
        if rest.is_empty() {
            break;
        }
        let seat = by_length.iter().find(|seat| {
            strip_prefix_ignore_case(rest, &seat.name).is_some_and(|after| after.is_empty() || after.starts_with(is_separator))
        });
        let Some(seat) = seat else {
            let unknown: String = rest.split([',', ';']).next().unwrap_or(rest).trim().chars().take(40).collect();
            return Err(format!("\"{unknown}\" is no participant seat in this room."));
        };
        rest = &rest[seat.name.len()..];
        if !backers.contains(&seat.id) {
            backers.push(seat.id.clone());
        }
    }
    if backers.is_empty() {
        return Err("it names no seat that backs it.".to_string());
    }
    Ok(backers)
}

/// `text` without `prefix`, matched in any letter case.
fn strip_prefix_ignore_case<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let head = text.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix).then(|| &text[prefix.len()..])
}

/// The name of the Markdown heading `line` is, at any level, without bold markers or a final colon.
fn heading(line: &str) -> Option<&str> {
    let line = line.trim();
    let rest = line.trim_start_matches('#');
    if rest.len() == line.len() || !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let mut name = rest.trim().trim_end_matches('#').trim();
    name = name.strip_prefix("**").and_then(|n| n.strip_suffix("**")).unwrap_or(name).trim();
    Some(name.strip_suffix(':').unwrap_or(name).trim())
}

/// The title of an option heading, "Option 2: Shard the cache", or `None` for a heading that is
/// no option. A heading with no title gives an empty one.
fn option_title(name: &str) -> Option<String> {
    let rest = strip_prefix_ignore_case(name, "Option")?;
    let rest = rest.trim_start();
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let title = rest[digits..].trim_start_matches(|c: char| c == ':' || c == '.' || c == '-' || c == '–' || c == '—' || c.is_whitespace());
    Some(title.trim().to_string())
}

#[cfg(test)]
#[path = "deadlock_tests.rs"]
mod tests;
