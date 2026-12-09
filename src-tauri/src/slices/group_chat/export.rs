//! Markdown export: pure functions that render a room's plan and its whole transcript as Markdown,
//! and the file name a save dialog suggests for them. Nothing here touches the disk.
//!
//! What a seat or the operator wrote (the plan, replies, interjections) goes in word for word, as
//! the Markdown it is. Every short value Quay places inside its own lines, such as a seat's name, a
//! failure's reason or the folder, is escaped, so it can't open a link or a heading of its own.

use super::adapters::Usage;
use super::replies::Verdict;
use super::gate_facts::{SatOutSeat, SpendTotals};
use super::gate_plan::{chosen_plan, PlanSource};
use super::rounds::extra_round::OPERATOR_ID;
use super::room::{Entry, ExtraRoundAction, Gate, GateResult, PauseReason, Phase, RoomStatus, RoomView};
use crate::dates::{day_to_string, format_timestamp};

/// What an export makes: the room's plan, or its whole transcript.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportKind {
    Plan,
    Transcript,
}

/// How many of the problem statement's words a suggested file name takes.
const NAME_WORDS: usize = 6;
/// The longest the words part of a suggested file name gets, in bytes.
const MAX_NAME_WORDS_BYTES: usize = 60;

/// The name a save dialog suggests for an export of `kind` of the room on `problem`, on `day` (a
/// day number from the project's date helper, the operator's local day): that date, then the problem's first words in lower case, joined by hyphens, and for a
/// transcript `-transcript`, so the transcript never suggests the plan's name. Only letters and
/// digits are kept, so the name is safe on every file system and can't name a folder.
pub fn suggested_file_name(problem: &str, kind: ExportKind, day: i64) -> String {
    let words: Vec<String> = problem
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(NAME_WORDS)
        .map(str::to_lowercase)
        .collect();
    let mut words = words.join("-");
    if words.len() > MAX_NAME_WORDS_BYTES {
        let mut end = MAX_NAME_WORDS_BYTES;
        while !words.is_char_boundary(end) {
            end -= 1;
        }
        words.truncate(end);
        words.truncate(words.trim_end_matches('-').len());
    }
    let date = day_to_string(day);
    let suffix = match kind {
        ExportKind::Plan => "",
        ExportKind::Transcript => "-transcript",
    };
    if words.is_empty() {
        format!("{date}{suffix}.md")
    } else {
        format!("{date}-{words}{suffix}.md")
    }
}

/// The room's plan as Markdown, or none while it has no draft: a header Quay writes, the plan with
/// its six sections word for word, the open objections at a No-consensus gate, and the facts.
/// The plan is the gate plan once the room reached its gate, before that its latest draft.
pub fn plan_markdown(view: &RoomView, now_ms: i64) -> Option<String> {
    let plan = latest_plan(view)?;
    let mut out = String::from("# Group chat plan\n\n");
    out.push_str(&header(view, now_ms));
    out.push('\n');
    out.push_str(&plan);
    out.push_str("\n\n");
    out.push_str(&objections(view));
    out.push_str("## Facts\n\n");
    out.push_str(&facts(view));
    Some(out)
}

/// The room's whole transcript as Markdown: the problem statement, the seats with their CLIs,
/// every phase's replies in the order they arrived with each Review's verdict, the operator's
/// interjections and Quay's notices between them, each seat's spend, and at the end the plan and
/// the facts. Quay's phase prompts are left out: they are its fixed text, not the room's.
pub fn transcript_markdown(view: &RoomView, now_ms: i64) -> String {
    let state = &view.state;
    let mut out = String::from("# Group chat transcript\n\n");
    out.push_str(&format!(
        "- **Status:** {}\n- **Folder:** {}\n- **Started:** {}\n- **Exported:** {}\n\n",
        status_words(state.status),
        code(&state.folder),
        format_timestamp(state.created_at_ms),
        format_timestamp(now_ms)
    ));
    out.push_str(&format!("## Problem\n\n{}\n\n", state.setup.problem.trim_end()));
    out.push_str("## Seats\n\n");
    for seat in &state.seats {
        out.push_str(&format!("- **{}:** participant on {}\n", inline(&seat.name), seat.cli.adapter().display_name));
    }
    let synthesizer = &state.synthesizer;
    out.push_str(&format!("- **{}:** Synthesizer on {}\n\n", inline(&synthesizer.name), synthesizer.cli.adapter().display_name));
    let mut section: Option<(Phase, u32)> = None;
    for entry in &view.transcript {
        if let Some(at) = entry_phase(entry).filter(|at| section != Some(*at)) {
            section = Some(at);
            out.push_str(&format!("## {}\n\n", phase_label(at.0, at.1)));
        }
        if let Some(block) = entry_block(view, entry) {
            out.push_str(&block);
            out.push_str("\n\n");
        }
    }
    out.push_str(&spend_table(view));
    out.push_str("## Plan\n\n");
    match latest_plan(view) {
        Some(plan) => {
            out.push_str(&format!("- **Provenance:** {}\n\n{plan}\n\n", provenance(view)));
            out.push_str(&objections(view));
        }
        None => out.push_str("The Synthesizer wrote no draft.\n\n"),
    }
    out.push_str("## Facts\n\n");
    out.push_str(&facts(view));
    out
}

/// The phase and round a transcript entry opens or belongs to, for the section it goes under: a
/// phase's prompts, whether to every seat or to one, and the replies. Interjections and notices go under the section
/// they arrived in.
fn entry_phase(entry: &Entry) -> Option<(Phase, u32)> {
    match entry {
        Entry::Prompt { phase, round, .. } | Entry::Reply { phase, round, .. } => Some((*phase, *round)),
        Entry::Draft { round, .. } => Some((Phase::Synthesis, *round)),
        Entry::Deadlock { round, .. } => Some((Phase::Deadlock, *round)),
        _ => None,
    }
}

/// How one transcript entry reads in the export, or none for an entry it leaves out: the problem,
/// which has its own section, and Quay's prompts, whose phase only opens a section.
fn entry_block(view: &RoomView, entry: &Entry) -> Option<String> {
    let name = |seat_id: &str| inline(&seat_name(view, seat_id));
    let block = match entry {
        Entry::Problem { .. } | Entry::Prompt { .. } => return None,
        Entry::Reply { phase, seat_id, text, verdict, to, .. } => {
            let heading = match (phase, verdict) {
                (Phase::Review, Some(verdict)) => format!("{}: {}", name(seat_id), verdict_words(Some(*verdict))),
                (Phase::Review, None) => format!("{}: no verdict line", name(seat_id)),
                _ => name(seat_id),
            };
            if *phase == Phase::Debate && !to.is_empty() {
                let addressed: Vec<String> = to.iter().map(|seat| inline(seat)).collect();
                format!("### {heading}\n\nto {}\n\n{}", addressed.join(", "), text.trim_end())
            } else {
                format!("### {heading}\n\n{}", text.trim_end())
            }
        }
        Entry::Draft { round, seat_id, plan, disagreements, debate_outcome, .. } => {
            let mut block = format!("### {}: draft\n\n{}", name(seat_id), plan.trim_end());
            if !disagreements.trim().is_empty() {
                block.push_str(&format!("\n\n#### Open disagreements\n\n{}", disagreements.trim_end()));
            }
            // The operator's draft reports no Debate, so it carries only what the operator wrote there.
            // It can be round 1's, after Go to the gate now and Send to Review.
            let outcome = if seat_id == OPERATOR_ID {
                Some(debate_outcome.trim().to_string()).filter(|text| !text.is_empty())
            } else if *round == 1 {
                debate_outcome_block(view, debate_outcome)
            } else {
                None
            };
            if let Some(outcome) = outcome {
                block.push_str(&format!("\n\n#### Debate outcome\n\n{outcome}"));
            }
            block
        }
        Entry::Deadlock { seat_id, text, .. } => format!("### {}: deadlock summary\n\n{}", name(seat_id), text.trim_end()),
        Entry::Interjection { phase, round, text, .. } => quote(&format!(
            "**Interjection from the operator, for {}**\n\n{}",
            phase_label(*phase, *round),
            text.trim_end()
        )),
        Entry::Failed { phase, round, seat_id, reason, retry_at_ms, .. } => {
            let retry = retry_at_ms.map(|at| format!(" Quay retries it at {}.", format_timestamp(at))).unwrap_or_default();
            notice(&format!(
                "{}'s run in {} failed: {}{retry}",
                name(seat_id),
                phase_label(*phase, *round),
                sentence(reason)
            ))
        }
        Entry::Reprompt { phase, round, seat_id, text, .. } => quote(&format!(
            "**Notice:** Quay couldn't read {}'s reply in {} and asked once more:\n\n{}",
            name(seat_id),
            phase_label(*phase, *round),
            text.trim_end()
        )),
        Entry::SatOut { phase, round, seat_id, reason, .. } => notice(&format!(
            "{} sat out {}: {}",
            name(seat_id),
            phase_label(*phase, *round),
            sentence(reason)
        )),
        Entry::Benched { phase, round, seat_id, .. } => notice(&format!(
            "{} is benched after sitting out two phases in a row, the second {}.",
            name(seat_id),
            phase_label(*phase, *round)
        )),
        Entry::Paused { phase, round, reason, .. } => notice(&format!(
            "Quay paused the room after {}: {}",
            phase_label(*phase, *round),
            pause_words(*reason)
        )),
        Entry::BudgetNotice { spent_usd, budget_usd, .. } => notice(&format!(
            "Spend reached 80% of the budget: {} of {}.",
            dollars(*spent_usd),
            dollars(*budget_usd)
        )),
        Entry::BudgetReached { spent_usd, budget_usd, .. } => notice(&format!(
            "The budget was reached, and Quay paused the room: {} of {}.",
            dollars(*spent_usd),
            dollars(*budget_usd)
        )),
        Entry::BudgetSet { budget_usd: Some(budget), .. } => notice(&format!("The operator set the budget to {}.", dollars(*budget))),
        Entry::BudgetSet { budget_usd: None, .. } => notice("The operator cleared the budget."),
        Entry::GoingToGate { .. } => notice("The operator chose Go to the gate now."),
        Entry::ExtraRound { round, action: ExtraRoundAction::AnotherRound, .. } => {
            notice(&format!("At the gate, the operator asked for another round: round {round}."))
        }
        Entry::ExtraRound { round, action: ExtraRoundAction::SendToReview, .. } => {
            notice(&format!("At the gate, the operator sent an edited plan to Review: round {round}."))
        }
        Entry::TreeChange { change, .. } => {
            let mut lines = vec![format!(
                "**Notice:** The working tree changed during {}, and Quay paused the room.",
                phase_label(change.phase, change.round)
            )];
            if change.head_moved {
                lines.push("- HEAD names another commit.".to_string());
            }
            lines.extend(change.files.iter().map(|file| format!("- {}", code(file))));
            if change.more_files > 0 {
                lines.push(format!("- and {} more", change.more_files));
            }
            if let Some(error) = &change.error {
                lines.push(format!("- The tree couldn't be checked: {}", sentence(error)));
            }
            quote(&lines.join("\n"))
        }
    };
    Some(block)
}

/// The body of the `#### Debate outcome` block of a round 1 draft the Synthesizer wrote, or none when
/// the room ran no Debate.
/// Includes Quay's no-reply line from its own record of Debate turns, or "No seat sent a Debate
/// reply." in the outcome's place when none replied.
fn debate_outcome_block(view: &RoomView, debate_outcome: &str) -> Option<String> {
    let debated = view
        .transcript
        .iter()
        .any(|entry| matches!(entry, Entry::Prompt { phase: Phase::Debate, .. } | Entry::Reply { phase: Phase::Debate, .. }));
    if !debated {
        return None;
    }
    let replied = |seat_id: &str| {
        view.transcript
            .iter()
            .any(|entry| matches!(entry, Entry::Reply { phase: Phase::Debate, seat_id: s, .. } if s == seat_id))
    };
    let any_replied = view.transcript.iter().any(|entry| matches!(entry, Entry::Reply { phase: Phase::Debate, .. }));
    if !any_replied {
        return Some("No seat sent a Debate reply.".to_string());
    }
    let body = if debate_outcome.trim().is_empty() {
        "The Synthesizer gave no debate outcome."
    } else {
        debate_outcome.trim()
    };
    let silent: Vec<String> = view
        .state
        .seats
        .iter()
        .filter(|seat| !replied(&seat.id))
        .map(|seat| inline(&seat.name))
        .collect();
    if silent.is_empty() {
        Some(body.to_string())
    } else {
        Some(format!("{body}\n\nNo Debate reply from {}.", silent.join(", ")))
    }
}

/// Each seat's spend as a table, participants first, then the Synthesizer, then every seat
/// together.
fn spend_table(view: &RoomView) -> String {
    let state = &view.state;
    let mut out = String::from("## Spend\n\n| Seat | CLI | Input tokens | Output tokens | Dollars |\n| --- | --- | --- | --- | --- |\n");
    let row = |label: &str, cli: &str, spend: &Spend| {
        format!("| {label} | {cli} | {} | {} | {} |\n", spend.input_tokens, spend.output_tokens, spend.dollars())
    };
    for seat in state.seats.iter().chain(std::iter::once(&state.synthesizer)) {
        let spend = Spend::of(
            view.transcript.iter().filter_map(entry_usage).filter(|(id, _)| *id == seat.id).map(|(_, usage)| usage),
        );
        out.push_str(&row(&inline(&seat.name), seat.cli.adapter().display_name, &spend));
    }
    let all = Spend::of_room(view);
    out.push_str(&row("All seats", "", &all));
    out.push('\n');
    out
}

/// Where the plan came from.
pub(crate) fn provenance(view: &RoomView) -> String {
    match view.state.gate.as_ref() {
        Some(gate) => plan_origin(gate).provenance,
        None => format!("The draft of round {}, before the gate", view.state.round),
    }
}

/// Where the plan at the gate came from, said two ways: in the export's Provenance line, and as the
/// facts list's Plan line.
struct PlanOrigin {
    provenance: String,
    fact: String,
}

/// Where the plan at `gate` came from, one row per plan source.
fn plan_origin(gate: &Gate) -> PlanOrigin {
    let (provenance, fact) = match (gate.facts.result, gate.facts.plan) {
        (_, Some(PlanSource::EditedByOperator)) => {
            ("Approved as edited by the operator".to_string(), "Edited by the operator".to_string())
        }
        (_, Some(PlanSource::LeadingDraft)) => {
            ("Chosen at a No-consensus gate: the leading draft".to_string(), "Chosen: the leading draft".to_string())
        }
        (_, Some(PlanSource::Option { number })) => {
            (format!("Chosen at a No-consensus gate: option {number}"), format!("Chosen from option {number}"))
        }
        (GateResult::Consensus, _) => ("Consensus".to_string(), "As agreed".to_string()),
        (GateResult::NoConsensus, _) => ("No consensus: the leading draft".to_string(), "Not chosen yet".to_string()),
    };
    PlanOrigin { provenance, fact }
}

/// How a phase is named in the export: Proposals, the Debate, Round N: Synthesis or Review, or the
/// deadlock summary.
fn phase_label(phase: Phase, round: u32) -> String {
    match phase {
        Phase::Opening => "Opening".to_string(),
        Phase::Proposals => "Proposals".to_string(),
        Phase::Synthesis => format!("Round {round}: Synthesis"),
        Phase::Review => format!("Round {round}: Review"),
        Phase::Deadlock => "Deadlock summary".to_string(),
        Phase::Debate => "Debate".to_string(),
    }
}

fn pause_words(reason: PauseReason) -> &'static str {
    match reason {
        PauseReason::Operator => "the operator paused it.",
        PauseReason::TreeChange => "the working tree changed.",
        PauseReason::Budget => "the room's spend reached its budget.",
        PauseReason::TooFewAnswers => "fewer than 2 participants answered.",
        PauseReason::SynthesizerFailed => "the Synthesizer's turn failed twice.",
        PauseReason::Interrupted => "Quay stopped while the room was running.",
        PauseReason::FolderNotFound => "the room's folder couldn't be found.",
        PauseReason::SaveFailed => "Quay couldn't save the room.",
    }
}

/// A dollar amount as the export writes it, to the cent.
fn dollars(amount: f64) -> String {
    format!("${amount:.2}")
}

/// A notice from Quay, as a quoted line.
fn notice(text: &str) -> String {
    quote(&format!("**Notice:** {text}"))
}

/// `text`, escaped as one line, ending in a full stop.
fn sentence(text: &str) -> String {
    let line = inline(text.trim());
    if line.ends_with('.') {
        line
    } else {
        format!("{line}.")
    }
}

/// `text` as a Markdown block quote, line by line.
fn quote(text: &str) -> String {
    text.lines().map(|line| if line.is_empty() { ">".to_string() } else { format!("> {line}") }).collect::<Vec<_>>().join("\n")
}

/// The gate plan, the operator's pick at a No-consensus gate once there is one, or the latest
/// draft before the gate.
fn latest_plan(view: &RoomView) -> Option<String> {
    if let Some(gate) = &view.state.gate {
        return Some(chosen_plan(gate).unwrap_or_else(|| gate.plan.clone()));
    }
    if let Some(draft) = &view.state.draft {
        return Some(draft.plan.clone());
    }
    view.transcript.iter().rev().find_map(|entry| match entry {
        Entry::Draft { plan, .. } => Some(plan.clone()),
        _ => None,
    })
}

/// The lines Quay writes above the plan: where it came from, the room's status and folder, and
/// when it was exported.
fn header(view: &RoomView, now_ms: i64) -> String {
    let state = &view.state;
    format!(
        "- **Provenance:** {}\n- **Status:** {}\n- **Folder:** {}\n- **Exported:** {}\n",
        provenance(view),
        status_words(state.status),
        code(&state.folder),
        format_timestamp(now_ms)
    )
}

/// The open objections at a No-consensus gate, word for word under each seat's name, or nothing.
pub(crate) fn objections(view: &RoomView) -> String {
    let Some(deadlock) = view.state.gate.as_ref().and_then(|gate| gate.deadlock.as_ref()) else {
        return String::new();
    };
    if deadlock.objections.is_empty() {
        return String::new();
    }
    let mut out = String::from("## Open objections\n\n");
    for objection in &deadlock.objections {
        out.push_str(&format!("### {}\n\n{}\n\n", inline(&seat_name(view, &objection.seat_id)), objection.text.trim_end()));
    }
    out
}

/// The facts panel as a list: the result, the rounds run, where the plan came from at the gate,
/// each participant's latest verdict, the benched seats, the seats that sat out, the interjections
/// and the room's spend, then each interjection word for word under the phase it joined. Quay
/// writes it; no model does.
fn facts(view: &RoomView) -> String {
    let state = &view.state;
    let mut lines: Vec<String> = Vec::new();
    let (result, rounds) = match &state.gate {
        Some(gate) => (result_words(gate.facts.result), gate.facts.rounds_run),
        None => ("Not at the gate yet", state.round),
    };
    lines.push(format!("**Result:** {result}"));
    lines.push(format!("**Rounds run:** {rounds}"));
    if let Some(gate) = &state.gate {
        lines.push(format!("**Plan:** {}", plan_origin(gate).fact));
    }
    for (seat_id, verdict) in latest_verdicts(view) {
        lines.push(format!("**{}:** {}", inline(&seat_name(view, &seat_id)), verdict_words(verdict)));
    }
    let benched = state.benched();
    if !benched.is_empty() {
        let names: Vec<String> = benched.iter().map(|id| inline(&seat_name(view, id))).collect();
        lines.push(format!("**Benched:** {}", names.join(", ")));
    }
    // A gate holds the facts Quay wrote from the room's record when it got there; a room before its
    // gate, or a gate saved before Quay wrote them, gets the counts the transcript gives
    let facts = state.gate.as_ref().map(|gate| &gate.facts);
    if let Some(sat_out) = facts.and_then(|f| f.sat_out.as_ref()) {
        lines.extend(sat_out_lines(view, sat_out, !benched.is_empty()));
    }
    let written = facts.and_then(|f| f.interjections.as_ref());
    match written {
        Some(said) if said.is_empty() => lines.push("**Interjections:** None".to_string()),
        Some(said) => lines.push(format!("**Interjections:** {}", said.len())),
        None => {
            let interjections = view.transcript.iter().filter(|e| matches!(e, Entry::Interjection { .. })).count();
            lines.push(format!("**Interjections:** {interjections}"));
        }
    }
    // A cut-off run never reported its usage, so the totals below can be short by these turns
    if state.cut_off_turns > 0 {
        lines.push(format!("**Turns cut off when Quay stopped:** {}", state.cut_off_turns));
    }
    match facts.and_then(|f| f.spend.as_ref()) {
        Some(totals) => lines.extend(spend_lines(view, totals)),
        None => {
            let spend = Spend::of_room(view);
            lines.push(format!("**Tokens:** {} in, {} out", spend.input_tokens, spend.output_tokens));
            lines.push(format!("**Dollars:** {}", spend.dollars()));
        }
    }
    let mut out: String = lines.iter().map(|line| format!("- {line}\n")).collect();
    if let Some(said) = written.filter(|said| !said.is_empty()) {
        out.push_str("\n### Interjections\n\n");
        for interjection in said {
            let heading = format!("**For {}**", phase_label(interjection.joined.phase, interjection.joined.round));
            out.push_str(&quote(&format!("{heading}\n\n{}", interjection.text.trim_end())));
            out.push_str("\n\n");
        }
        out.pop();
    }
    out
}

/// The facts' lines for the seats that sat out, one per seat with the phases it sat out, or one that
/// says no seat did: no other seat, when `any_benched`, since a benched seat has its own line.
fn sat_out_lines(view: &RoomView, sat_out: &[SatOutSeat], any_benched: bool) -> Vec<String> {
    if sat_out.is_empty() {
        let none = if any_benched { "No other seat" } else { "No seat" };
        return vec![format!("**Sat out:** {none}")];
    }
    sat_out
        .iter()
        .map(|seat| {
            let phases: Vec<String> = seat.phases.iter().map(|at| phase_label(at.phase, at.round)).collect();
            format!("**Sat out:** {}, in {}", inline(&seat_name(view, &seat.seat_id)), phases.join(" and "))
        })
        .collect()
}

/// The facts' lines for the room's token and dollar totals, and the unpriced seats' tokens.
fn spend_lines(view: &RoomView, totals: &SpendTotals) -> Vec<String> {
    let mut lines = vec![
        format!("**Tokens:** {} in, {} out", totals.input_tokens, totals.output_tokens),
        format!("**Dollars:** {}", dollars(totals.cost_usd)),
    ];
    if !totals.unpriced.is_empty() {
        let seats: Vec<String> = totals
            .unpriced
            .iter()
            .map(|seat| format!("{}, {} in, {} out", inline(&seat_name(view, &seat.seat_id)), seat.input_tokens, seat.output_tokens))
            .collect();
        lines.push(format!("**Unpriced, not counted in the dollars:** {}", seats.join("; ")));
    }
    lines
}

/// Each participant's verdict in the latest Review, in seat order: the gate's final verdicts, or
/// before the gate those of the latest round with a Review answer. Empty before any Review.
fn latest_verdicts(view: &RoomView) -> Vec<(String, Option<Verdict>)> {
    if let Some(gate) = &view.state.gate {
        return gate.facts.final_verdicts.iter().map(|v| (v.seat_id.clone(), v.verdict)).collect();
    }
    let reviews = || {
        view.transcript.iter().filter_map(|entry| match entry {
            Entry::Reply { phase: Phase::Review, round, seat_id, verdict, .. } => Some((*round, seat_id, *verdict)),
            _ => None,
        })
    };
    let Some(last) = reviews().map(|(round, _, _)| round).max() else { return Vec::new() };
    view.state
        .seats
        .iter()
        .map(|seat| {
            let verdict = reviews().filter(|(round, id, _)| *round == last && **id == seat.id).find_map(|(_, _, v)| v);
            (seat.id.clone(), verdict)
        })
        .collect()
}

/// The seat and the usage of an entry that reports a run's usage: a reply, a draft or a deadlock
/// summary.
fn entry_usage(entry: &Entry) -> Option<(&str, &Usage)> {
    match entry {
        Entry::Reply { seat_id, usage, .. } | Entry::Draft { seat_id, usage, .. } | Entry::Deadlock { seat_id, usage, .. } => {
            Some((seat_id.as_str(), usage))
        }
        _ => None,
    }
}

/// What a set of runs reported spending.
#[derive(Default)]
struct Spend {
    input_tokens: u64,
    output_tokens: u64,
    cost_usd: f64,
    /// How many of the runs reported no dollar cost.
    no_cost: usize,
    runs: usize,
}

impl Spend {
    fn of<'a>(usages: impl Iterator<Item = &'a Usage>) -> Self {
        usages.fold(Spend::default(), |mut spend, usage| {
            spend.input_tokens += usage.input_tokens;
            spend.output_tokens += usage.output_tokens;
            match usage.cost_usd {
                Some(cost) => spend.cost_usd += cost,
                None => spend.no_cost += 1,
            }
            spend.runs += 1;
            spend
        })
    }

    /// Every seat's runs in the room together.
    fn of_room(view: &RoomView) -> Self {
        Spend::of(view.transcript.iter().filter_map(entry_usage).map(|(_, usage)| usage))
    }

    /// The dollars, and how many runs reported none.
    fn dollars(&self) -> String {
        if self.runs > 0 && self.no_cost == self.runs {
            return "not reported".to_string();
        }
        let amount = if self.cost_usd > 0.0 && self.cost_usd < 0.005 {
            "less than $0.01".to_string()
        } else {
            format!("${:.2}", self.cost_usd)
        };
        match self.no_cost {
            0 => amount,
            1 => format!("{amount}, with 1 run that reported no cost"),
            n => format!("{amount}, with {n} runs that reported no cost"),
        }
    }
}

/// The name of the seat `seat_id` names, "The operator" for a draft the operator sent to Review, or
/// the id when the room has no such seat.
fn seat_name(view: &RoomView, seat_id: &str) -> String {
    if seat_id == OPERATOR_ID {
        return "The operator".to_string();
    }
    view.state.seat(seat_id).map(|seat| seat.name.clone()).unwrap_or_else(|| seat_id.to_string())
}

/// The room's status in words, capitalised to open a header line: "At the gate".
fn status_words(status: RoomStatus) -> String {
    let words = status.words();
    let mut chars = words.chars();
    chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

fn result_words(result: GateResult) -> &'static str {
    match result {
        GateResult::Consensus => "Consensus",
        GateResult::NoConsensus => "No consensus",
    }
}

fn verdict_words(verdict: Option<Verdict>) -> &'static str {
    match verdict {
        Some(Verdict::Agree) => "Agree",
        Some(Verdict::Object) => "Object",
        None => "No answer",
    }
}

/// `text` as one line of plain Markdown text, for a place inside a line Quay writes, never at its
/// start: line breaks become spaces and every character Markdown could read as syntax there is
/// escaped.
fn inline(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\r' | '\n' => out.push(' '),
            '\\' | '`' | '*' | '_' | '{' | '}' | '[' | ']' | '(' | ')' | '<' | '>' | '#' | '|' | '~' | '&' => {
                out.push('\\');
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out
}

/// `text` as one line of inline code, fenced by more backticks than any run inside it.
fn code(text: &str) -> String {
    let line: String = text.chars().map(|c| if c == '\r' || c == '\n' { ' ' } else { c }).collect();
    let longest = line.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let fence = "`".repeat(longest + 1);
    if longest > 0 {
        format!("{fence} {line} {fence}")
    } else {
        format!("{fence}{line}{fence}")
    }
}

#[cfg(test)]
#[path = "export_tests.rs"]
mod tests;
