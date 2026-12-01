//! Submit as Machina work orders: the pure part. The tasks of a plan's Work breakdown, the
//! Synthesizer's drafting prompt, and the parse of its reply into one work order draft per task.
//! A draft's dependencies are task numbers, each an earlier task's, and its allowed output paths
//! are relative to the repository; a reply that breaks either is rejected, never guessed at.

use serde::Deserialize;

use super::replies::{known_heading, DRAFT_HEADINGS};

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

/// The longest work order title, in characters: Machina's own limit.
pub const MAX_TITLE_CHARS: usize = 200;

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
        if title.chars().count() > MAX_TITLE_CHARS {
            return Err(format!("Work order {number}'s title is longer than {MAX_TITLE_CHARS} characters."));
        }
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
