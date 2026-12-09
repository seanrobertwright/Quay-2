//! The prompt builder: pure functions from a room's state to the prompt of each phase. Quay shows
//! each prompt in the stream word for word, as its moderator.

use super::adapters::Cli;
use super::deadlock::{BACKED_BY, OPTIONS_HEADING};
use super::debate::DEBATE_WORDS;
use super::replies::{Draft, Verdict, DEBATE_OUTCOME_HEADING, DISAGREEMENTS_HEADING, DRAFT_HEADINGS};
use super::room::{Phase, Seat};

/// The most words a Proposal should have, which the Proposals prompt states.
pub const PROPOSAL_WORDS: usize = 500;

/// What participant `seat` is asked in Proposals. It is built from the problem and the seat alone,
/// so no participant's prompt can carry another's reply: the phase is blind. It names the seat, and
/// a seat with a perspective gets it as its last line, so blind proposals don't all say the same
/// thing.
pub fn proposals_prompt(problem: &str, seat: &Seat) -> String {
    let prompt = format!(
        "You are a participant in a Group chat: several agents each propose an answer to the \
         problem below, and Quay moderates. {}\n\n\
         {}\n\n\
         Write your proposal: how you would solve the problem, and why. Use at most \
         {PROPOSAL_WORDS} words. You write it without seeing the other participants' proposals.\n\n\
         The problem:\n\n{problem}",
        your_name(seat),
        read_only_rule(seat.cli),
    );
    match seat.perspective.as_deref() {
        Some(perspective) => perspective_prompt(&prompt, perspective),
        None => prompt,
    }
}

/// The sentence that tells `seat` its name in the room, `Seat::name`, which the roster and the
/// stream show it under. The Proposals prompt uses it, since it gives the perspective on a line of
/// its own.
pub(super) fn your_name(seat: &Seat) -> String {
    name_sentence(seat, "")
}

/// [`your_name`], plus the seat's perspective when it has one.
pub(super) fn your_name_and_perspective(seat: &Seat) -> String {
    match seat.perspective.as_deref() {
        Some(perspective) => name_sentence(seat, &format!(", and your perspective is {perspective}")),
        None => your_name(seat),
    }
}

fn name_sentence(seat: &Seat, perspective: &str) -> String {
    let name = &seat.name;
    format!(
        "In this room your name is {name}{perspective}. The room shows what you write under that name; use it \
         whenever you name yourself."
    )
}

/// The most words a Review answer should have, which the Review prompt states.
pub const REVIEW_WORDS: usize = 200;
/// The most words a Synthesis draft should have, which the Synthesis prompt states. The Problem and
/// Reservations sections are copies and don't count.
pub const SYNTHESIS_WORDS: usize = 1_000;

/// A participant's reply as another seat's prompt carries it: word for word, under the seat's name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Labelled<'a> {
    pub seat: &'a str,
    pub text: &'a str,
    /// The verdict Quay read from the reply before any cut, for a Review answer.
    pub verdict: Option<Verdict>,
}

/// The copy of a reply that Quay relays to other agents: the reply whole when it is within twice
/// `cap` words, and otherwise its first twice-`cap` words and a marker that says Quay cut it.
pub fn relayed_copy(text: &str, cap: usize) -> String {
    let limit = cap * 2;
    let mut words = text.split_whitespace();
    let Some(last_kept) = words.nth(limit.saturating_sub(1)) else { return text.to_string() };
    if limit == 0 || words.next().is_none() {
        return text.to_string();
    }
    let end = last_kept.as_ptr() as usize - text.as_ptr() as usize + last_kept.len();
    format!(
        "{}\n\n[Quay cut this copy here: the reply ran over {} words, twice its cap of {}. The room's \
         stream shows it in full.]",
        &text[..end],
        in_words(limit),
        in_words(cap)
    )
}

/// `n` as a prompt states it, with a comma between thousands: 1,000.
fn in_words(n: usize) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

/// What every phase prompt says about writing and shell commands for a seat on `cli`.
pub(super) fn read_only_rule(cli: Cli) -> &'static str {
    // The first two sentences are the same for every CLI
    if cli.adapter().runs_commands {
        "This deliberation is read-only. Do not create, change or delete any file. Reading and \
         analysis commands, such as tests, builds and grep, are allowed."
    } else {
        "This deliberation is read-only. Do not create, change or delete any file. Shell \
         commands are disabled in this run; inspect files with your file-reading tools instead."
    }
}

/// `answers` under their seats' names, each cut as Quay relays it at twice `cap` words, with its
/// verdict beside the name when `with_verdicts` is set.
pub(super) fn labelled(answers: &[Labelled], cap: usize, with_verdicts: bool) -> String {
    if answers.is_empty() {
        return "(none)".to_string();
    }
    answers
        .iter()
        .map(|answer| {
            let verdict = match answer.verdict {
                Some(Verdict::Agree) if with_verdicts => " (AGREE)",
                Some(Verdict::Object) if with_verdicts => " (OBJECT)",
                _ => "",
            };
            format!("### {}{verdict}\n\n{}", answer.seat, relayed_copy(answer.text, cap))
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// What the Synthesizer, `synthesizer`, is asked in round `round`, its name included. In round 1
/// `answers` are the proposals, and the prompt carries the problem, since the Synthesizer's session
/// starts there; in a later round they are the last Review's answers, and the Synthesizer's own
/// session already holds the rest.
pub fn synthesis_prompt(problem: &str, round: u32, answers: &[Labelled], synthesizer: &Seat) -> String {
    let headings: Vec<String> = DRAFT_HEADINGS.iter().map(|h| format!("## {h}")).collect();
    let (task, material) = if round <= 1 {
        (
            "This is round 1. Merge the participants' proposals below into one draft plan.".to_string(),
            format!(
                "The problem:\n\n{problem}\n\nThe proposals, word for word:\n\n{}",
                labelled(answers, PROPOSAL_WORDS, false)
            ),
        )
    } else {
        (
            format!("This is round {round}. Revise your draft plan from the participants' answers to it below."),
            format!(
                "The answers to your draft in round {}'s Review, word for word:\n\n{}",
                round - 1,
                labelled(answers, REVIEW_WORDS, true)
            ),
        )
    };
    format!(
        "You are the Synthesizer in a Group chat: the participants propose and review, Quay moderates, \
         and you merge their work into one draft plan. You make no proposal of your own and give no \
         verdict. {}\n\n\
         {}\n\n\
         {task}\n\n\
         Write the draft in Markdown under exactly these six headings, in this order:\n\n{}\n\n\
         Quay fills in Problem with the operator's problem statement word for word. Under Work \
         breakdown, write a numbered list of tasks. Under Reservations, copy word for word, with the \
         seat's name, each reason a seat gave alongside an AGREE. Use at most {} words; the Problem \
         and Reservations sections don't count.\n\n\
         After the six sections, add the heading `## {DISAGREEMENTS_HEADING}` and list the points the \
         participants still disagree on, or write None.\n\n\
         {material}",
        your_name_and_perspective(synthesizer),
        read_only_rule(synthesizer.cli),
        headings.join("\n"),
        in_words(SYNTHESIS_WORDS),
    )
}

/// What participant `seat` is asked in round `round`'s Review: its name and perspective, the
/// current draft, its open disagreements and, after round 1, the last Review's objections word for
/// word with the number of seats that agreed. A seat that objected in that Review (`objected`) is
/// given only the other seats' objections, since its resumed session already holds its own, and the
/// prompt says so.
pub fn review_prompt(
    round: u32,
    draft: &Draft,
    objections: &[Labelled],
    agreements: usize,
    objected: bool,
    seat: &Seat,
) -> String {
    let disagreements = if draft.disagreements.trim().is_empty() { "None listed." } else { &draft.disagreements };
    let debate_outcome = if round <= 1 && !draft.debate_outcome.trim().is_empty() {
        format!("\n\nThe Debate outcome:\n\n{}", draft.debate_outcome.trim())
    } else {
        String::new()
    };
    let last_round = if round <= 1 {
        String::new()
    } else {
        let seats = if agreements == 1 { "seat" } else { "seats" };
        let (own, none, these) = if objected {
            (" Your own objection is in your session.", "No other seat objected.", "The other seats' objections")
        } else {
            ("", "No seat objected.", "The objections")
        };
        let listed = if objections.is_empty() {
            none.to_string()
        } else {
            format!("{these}, word for word:\n\n{}", labelled(objections, REVIEW_WORDS, false))
        };
        format!("\n\nIn round {}'s Review, {agreements} {seats} agreed.{own} {listed}", round - 1)
    };
    format!(
        "You are a participant in a Group chat. This is round {round}'s Review: answer the \
         Synthesizer's draft plan below. {}\n\n\
         {}\n\n\
         Say whether you agree with the draft, and why, in at most {} words. If you agree with a \
         reservation, give it as your reason. End your reply with one last line that is exactly \
         `VERDICT: AGREE` or `VERDICT: OBJECT`, with nothing after it. Quay reads only that line, and \
         a reply that ends any other way counts as no answer.\n\n\
         The draft plan:\n\n{}\n\n\
         The open disagreements:\n\n{disagreements}{debate_outcome}{last_round}",
        your_name_and_perspective(seat),
        read_only_rule(seat.cli),
        in_words(REVIEW_WORDS),
        draft.plan,
    )
}

/// How every corrective re-prompt starts.
pub const REPROMPT_OPENING: &str = "Quay couldn't read your last reply.";

/// What a seat is asked, once, in the same session, when Quay couldn't read its reply in `phase`:
/// why, given as `reason`, and the shape a reply must have for Quay to read it.
pub fn reprompt_prompt(phase: Phase, reason: &str, cli: Cli) -> String {
    reprompt_prompt_for(phase, reason, cli, false)
}

/// [`reprompt_prompt`], with `debate_outcome` set for a debate room's first draft when at least one
/// seat replied in the Debate, so the Synthesis re-prompt names `## Debate outcome` too.
pub fn reprompt_prompt_for(phase: Phase, reason: &str, cli: Cli, debate_outcome: bool) -> String {
    let ask = match phase {
        Phase::Review => "Answer again in full: give your reason, then end your reply with one last line that is \
                          exactly `VERDICT: AGREE` or `VERDICT: OBJECT`, with nothing after it."
            .to_string(),
        Phase::Synthesis => {
            let headings: Vec<String> = DRAFT_HEADINGS.iter().map(|h| format!("`## {h}`")).collect();
            let outcome = if debate_outcome {
                format!(
                    " After that, add the heading `## {DEBATE_OUTCOME_HEADING}` with `Changed the draft:` \
                     and `Still unresolved:` lists."
                )
            } else {
                String::new()
            };
            format!(
                "Write the whole draft plan again in Markdown under exactly these six headings, each once and \
                 in this order: {}. After them, add the heading `## {DISAGREEMENTS_HEADING}` and list the \
                 points the participants still disagree on, or write None.{outcome}",
                headings.join(", ")
            )
        }
        Phase::Deadlock => format!(
            "Write the deadlock summary again: the heading `## {OPTIONS_HEADING}`, then each option under a \
             heading `### Option N: <a short title>`, each ending with one line that starts `{BACKED_BY}` \
             followed by the names of the seats that back it. If no seat backs any option, write None under \
             the heading."
        ),
        Phase::Debate => format!(
            "Write your Debate reply again in full: one or two sections, each under a heading `## To <seat \
             name>` that names another seat that made a proposal, with no seat named twice. Under each \
             heading, write a list whose items each start with `Objection:`, `Question:` or `Concession:`. \
             Use at most {DEBATE_WORDS} words in all."
        ),
        Phase::Opening | Phase::Proposals => "Answer the last prompt again in full.".to_string(),
    };
    format!("{REPROMPT_OPENING} {reason}\n\n{}\n\n{ask} Quay asks only this once.", read_only_rule(cli))
}

/// The Proposals prompt `shared` as a participant with `perspective` gets it: the same prompt, then
/// the seat's one-line point of view.
fn perspective_prompt(shared: &str, perspective: &str) -> String {
    format!(
        "{shared}\n\nYour perspective: {perspective}. Propose from that point of view; the other participants \
         each have their own."
    )
}

#[cfg(test)]
#[path = "prompts_tests.rs"]
mod tests;
