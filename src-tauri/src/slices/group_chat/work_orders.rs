//! Submit as Machina work orders: the pure part. The tasks of a plan's Work breakdown, the
//! Synthesizer's drafting prompt, and the parse of its reply into one work order draft per task.
//! A draft's dependencies are task numbers, each an earlier task's, and its allowed output paths
//! are relative to the repository; a reply that breaks either is rejected, never guessed at.

use serde::{Deserialize, Serialize};

use super::adapters::Cli;
use super::prompts::your_name_and_perspective;
use super::replies::{known_heading, DRAFT_HEADINGS};
use super::room::{RoomState, Seat};
use crate::slices::machina::supervisor::MAX_TITLE_CHARS;

/// The budget a draft starts with, in dollars, and its correction limit. The factory config has no
/// such values, so these are the ones Machina's own New work order form starts from.
pub const DEFAULT_BUDGET_USD: f64 = 5.0;
pub const DEFAULT_MAX_CORRECTIONS: u32 = 3;

/// The most runs the drafting turn takes: its first run, and one corrective re-prompt.
pub const MAX_DRAFTING_RUNS: u32 = 2;

/// Where the drafting of a room's work orders is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DraftingState {
    /// The Synthesizer's drafting turn is under way.
    Drafting,
    /// The drafts are in the review list, for the operator to edit and confirm.
    Ready,
}

/// One work order draft in the review list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkOrderDraft {
    pub title: String,
    /// What the Synthesizer, or the operator, wrote the work order is to do.
    pub objective: String,
    pub allowed_output_paths: Vec<String>,
    /// The task numbers this work order needs done first, each an earlier task's.
    pub depends_on: Vec<u32>,
    /// The CLI the work order's author runs on.
    pub author: Cli,
    pub budget_usd: f64,
    pub max_corrections: u32,
    /// The id Machina gave the work order once it was submitted.
    #[serde(default)]
    pub submitted_id: Option<String>,
}

impl WorkOrderDraft {
    /// A blank draft whose author is `author`, with the starting budget and correction limit.
    pub fn blank(author: Cli) -> Self {
        WorkOrderDraft {
            title: String::new(),
            objective: String::new(),
            allowed_output_paths: Vec::new(),
            depends_on: Vec::new(),
            author,
            budget_usd: DEFAULT_BUDGET_USD,
            max_corrections: DEFAULT_MAX_CORRECTIONS,
            submitted_id: None,
        }
    }

    /// The draft `parsed` gives, its author `author`, with the starting budget and correction limit.
    pub fn from_parsed(parsed: ParsedDraft, author: Cli) -> Self {
        WorkOrderDraft {
            title: parsed.title,
            objective: parsed.objective,
            allowed_output_paths: parsed.allowed_output_paths,
            depends_on: parsed.depends_on,
            ..WorkOrderDraft::blank(author)
        }
    }

    /// The draft as the parse reads it, to check it again before it is submitted.
    pub fn as_parsed(&self) -> ParsedDraft {
        ParsedDraft {
            title: self.title.clone(),
            objective: self.objective.clone(),
            allowed_output_paths: self.allowed_output_paths.clone(),
            depends_on: self.depends_on.clone(),
        }
    }
}

/// A room's work orders, from the drafting turn to the last one submitted. Saved with the room.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkOrders {
    pub state: DraftingState,
    /// The plan the drafts were made from, word for word. Drafts of another plan are stale.
    pub plan: String,
    /// The tasks of the plan's Work breakdown, in order: one draft each.
    pub tasks: Vec<String>,
    /// One per task, in task order. While drafting, the drafts from before, if any.
    pub drafts: Vec<WorkOrderDraft>,
    /// How many runs the drafting turn under way has started.
    #[serde(default)]
    pub runs: u32,
    /// Why Quay fell back to blank drafts, when it did.
    #[serde(default)]
    pub fell_back: Option<String>,
    /// When the drafting turn's run under way got its pool slot: the turn is working. None while
    /// its run waits for a slot and once the turn ended.
    #[serde(default)]
    pub running_since_ms: Option<i64>,
}

impl WorkOrders {
    /// The drafting turn's run got its pool slot at `now_ms`: the turn is working from here. Does
    /// nothing unless the room is drafting.
    pub fn slot_granted(&mut self, now_ms: i64) {
        if self.state == DraftingState::Drafting {
            self.running_since_ms = Some(now_ms);
        }
    }

    /// The drafting turn's run ended. A re-prompt is working again only once it gets its slot.
    pub fn run_ended(&mut self) {
        self.running_since_ms = None;
    }

    /// Brings back drafting that Quay stopping cut off: the review list opens with the drafts from
    /// before, or blank ones, and says so. Returns whether anything changed.
    pub fn cut_off(&mut self, author: Cli) -> bool {
        if self.state != DraftingState::Drafting {
            return false;
        }
        self.state = DraftingState::Ready;
        self.runs = 0;
        self.run_ended();
        if self.drafts.len() != self.tasks.len() {
            self.drafts = self.tasks.iter().map(|_| WorkOrderDraft::blank(author)).collect();
        }
        self.fell_back = Some("Quay stopped while the Synthesizer drafted the work orders. Draft again asks it for a fresh turn.".to_string());
        true
    }
}

/// Brings back a room whose drafting turn Quay stopping cut off, as `WorkOrders::cut_off` says.
/// Returns whether anything changed.
pub fn cut_off_drafting(state: &mut RoomState) -> bool {
    let author = team_cli(&state.seats, state.synthesizer.cli);
    state.work_orders.as_mut().is_some_and(|orders| orders.cut_off(author))
}

/// The team CLI of a room's participants: the CLI most of them run on, the first seat's on a tie.
pub fn team_cli(seats: &[Seat], fallback: Cli) -> Cli {
    let count = |cli: Cli| seats.iter().filter(|s| s.cli == cli).count();
    seats.iter().map(|s| s.cli).fold(None, |best: Option<Cli>, cli| match best {
        Some(b) if count(b) >= count(cli) => Some(b),
        _ => Some(cli),
    })
    .unwrap_or(fallback)
}

/// The Synthesizer's prompt for the drafting turn, which names `synthesizer`: one Machina work order
/// per task of `tasks`.
pub fn drafting_prompt(tasks: &[String], synthesizer: &Seat) -> String {
    let listed: Vec<String> = tasks.iter().enumerate().map(|(at, t)| format!("{}. {t}", at + 1)).collect();
    let count = tasks.len();
    [
        format!(
            "The operator approved the plan and chose to submit it as Machina work orders. {} Draft one Machina work \
             order for each task of the plan's Work breakdown, listed below. This turn is read-only, like the \
             deliberation: don't change, create or delete any file.",
            your_name_and_perspective(synthesizer)
        ),
        format!("Reply with only a JSON list, one object per task in task order ({count} in all), each with these fields:"),
        [
            format!("- \"title\": a short title, at most {MAX_TITLE_CHARS} characters."),
            "- \"objective\": what the work order is to do and how to tell it is done.".to_string(),
            "- \"allowed_output_paths\": the files or glob patterns it may change, relative to the repository root, \
             such as \"src/cache/**\"."
                .to_string(),
            "- \"depends_on\": the numbers of the earlier tasks it needs done first, or [].".to_string(),
        ]
        .join("\n"),
        "The tasks:".to_string(),
        listed.join("\n"),
    ]
    .join("\n\n")
}

/// The corrective re-prompt for a drafting reply Quay couldn't read because of `reason`.
pub fn drafting_reprompt(reason: &str, tasks: &[String], synthesizer: &Seat) -> String {
    format!("Quay couldn't read your Machina work order drafts: {reason}\n\n{}", drafting_prompt(tasks, synthesizer))
}

/// One work order draft as the Synthesizer's reply gives it, or as the operator edited it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ParsedDraft {
    pub title: String,
    #[serde(default)]
    pub objective: String,
    pub allowed_output_paths: Vec<String>,
    #[serde(default)]
    pub depends_on: Vec<u32>,
}

/// Refuses work order `number`'s `title` when it is longer than Machina takes.
pub fn check_title_length(number: usize, title: &str) -> Result<(), String> {
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("Work order {number}'s title is longer than {MAX_TITLE_CHARS} characters."));
    }
    Ok(())
}

/// The index of Work breakdown among the six headings of a plan.
fn work_breakdown_index() -> usize {
    DRAFT_HEADINGS.iter().position(|h| *h == "Work breakdown").unwrap_or(3)
}

/// The number a line opens a numbered list item with, and the item's text: `1. text` or `1) text`.
fn numbered_item(line: &str) -> Option<&str> {
    let line = line.trim_start();
    let digits = line.len() - line.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    if digits == 0 {
        return None;
    }
    let rest = &line[digits..];
    let rest = rest.strip_prefix('.').or_else(|| rest.strip_prefix(')'))?;
    rest.starts_with(char::is_whitespace).then(|| rest.trim())
}

/// The tasks of `plan`'s Work breakdown: each numbered item under that heading, with the lines
/// that follow it up to the next item, in order. Text before the first item isn't a task.
pub fn work_breakdown_tasks(plan: &str) -> Vec<String> {
    let mut tasks: Vec<Vec<&str>> = Vec::new();
    let mut inside = false;
    for line in plan.lines() {
        if let Some(index) = known_heading(line) {
            inside = index == work_breakdown_index();
            continue;
        }
        if !inside {
            continue;
        }
        if let Some(text) = numbered_item(line) {
            tasks.push(vec![text]);
        } else if let Some(task) = tasks.last_mut() {
            task.push(line.trim());
        }
    }
    tasks.into_iter().map(|lines| lines.join("\n").trim().to_string()).filter(|t| !t.is_empty()).collect()
}

/// The JSON a reply holds: a fenced block's, or the text from its first `[` to its last `]`.
fn json_of(reply: &str) -> Option<&str> {
    if let Some(start) = reply.find("```") {
        let after = &reply[start + 3..];
        let body = after.split_once('\n').map_or(after, |(_, b)| b);
        if let Some(end) = body.find("```") {
            return Some(body[..end].trim());
        }
    }
    let start = reply.find('[')?;
    let end = reply.rfind(']')?;
    (end > start).then(|| &reply[start..=end])
}

/// Reads the Synthesizer's reply as one work order draft per task, in task order, and checks each
/// with `check_drafts`.
pub fn parse_drafts(reply: &str, tasks: usize) -> Result<Vec<ParsedDraft>, String> {
    let json = json_of(reply).ok_or_else(|| "The reply holds no JSON list of work order drafts.".to_string())?;
    let drafts: Vec<ParsedDraft> =
        serde_json::from_str(json).map_err(|e| format!("The work order drafts aren't readable JSON: {e}"))?;
    check_drafts(drafts, tasks)
}

/// `path` as an allowed output path relative to the repository, with `/` separators: refused when
/// it is empty, absolute, or leads out of the repository.
pub fn relative_path(path: &str) -> Result<String, String> {
    let shown: String = path.chars().take(80).collect();
    let path = path.trim().replace('\\', "/");
    if path.is_empty() {
        return Err("An allowed output path is empty.".to_string());
    }
    let bytes = path.as_bytes();
    let drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    if path.starts_with('/') || drive {
        return Err(format!("\"{shown}\" is an absolute path; an allowed output path is relative to the repository."));
    }
    if path.split('/').any(|segment| segment == "..") {
        return Err(format!("\"{shown}\" leads out of the repository; an allowed output path stays inside it."));
    }
    Ok(path)
}

/// Checks `drafts` as the drafts of `tasks` tasks and tidies them: one per task, each with a title
/// and at least one allowed output path relative to the repository, and dependencies that name
/// existing tasks, form no cycle and are each an earlier task.
pub fn check_drafts(drafts: Vec<ParsedDraft>, tasks: usize) -> Result<Vec<ParsedDraft>, String> {
    if drafts.len() != tasks {
        return Err(format!("There are {} work order drafts, but the Work breakdown has {tasks} tasks.", drafts.len()));
    }
    let mut checked = Vec::with_capacity(drafts.len());
    for (at, draft) in drafts.into_iter().enumerate() {
        let number = at + 1;
        let title = draft.title.trim().to_string();
        if title.is_empty() {
            return Err(format!("Work order {number} has no title."));
        }
        check_title_length(number, &title)?;
        if draft.allowed_output_paths.is_empty() {
            return Err(format!("Work order {number} has no allowed output path."));
        }
        let allowed_output_paths = draft
            .allowed_output_paths
            .iter()
            .map(|p| relative_path(p).map_err(|e| format!("Work order {number}: {e}")))
            .collect::<Result<Vec<_>, _>>()?;
        let mut depends_on: Vec<u32> = Vec::new();
        for &d in &draft.depends_on {
            if d == 0 || d as usize > tasks {
                return Err(format!("Work order {number} depends on task {d}, an unknown task."));
            }
            if !depends_on.contains(&d) {
                depends_on.push(d);
            }
        }
        checked.push(ParsedDraft { title, objective: draft.objective.trim().to_string(), allowed_output_paths, depends_on });
    }
    if let Some(number) = in_a_cycle(&checked) {
        return Err(format!("Work order {number}'s dependencies form a cycle."));
    }
    for (at, draft) in checked.iter().enumerate() {
        if let Some(later) = draft.depends_on.iter().find(|&&d| d as usize > at) {
            return Err(format!("Work order {} depends on task {later}, a later task; a work order depends only on earlier ones.", at + 1));
        }
    }
    Ok(checked)
}

/// The number of a draft on a cycle of dependencies, if there is one. Every dependency names an
/// existing task.
fn in_a_cycle(drafts: &[ParsedDraft]) -> Option<usize> {
    // 0 unvisited, 1 on the current path, 2 done
    fn visit(at: usize, drafts: &[ParsedDraft], marks: &mut [u8]) -> bool {
        match marks[at] {
            1 => return true,
            2 => return false,
            _ => {}
        }
        marks[at] = 1;
        let cycle = drafts[at].depends_on.iter().any(|&d| visit(d as usize - 1, drafts, marks));
        marks[at] = 2;
        cycle
    }
    let mut marks = vec![0u8; drafts.len()];
    (0..drafts.len()).find(|&at| visit(at, drafts, &mut marks)).map(|at| at + 1)
}

#[cfg(test)]
#[path = "work_orders_tests.rs"]
mod tests;
