//! Group chat presets: the operator's own teams, saved from the New Group chat dialog to start a
//! room from again. The store follows the rules of the swarm presets' `SwarmStore`, but it is its own
//! catalog in its own file: Group chat presets and swarm presets share no store and no launcher.

use std::path::PathBuf;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use super::adapters::Cli;
use super::budget::parse_budget;
use super::room::{
    MAX_PARTICIPANTS, MAX_ROUND_CAP, MAX_TURN_TIMEOUT_MINUTES, MIN_PARTICIPANTS, MIN_ROUND_CAP, MIN_TURN_TIMEOUT_MINUTES,
};
use super::seat_setup::{parse_flags, parse_perspective};

/// One participant seat of a preset. A seat with no CLI takes the team CLI and the team's flags.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetSeat {
    /// The seat's one-line point of view. Blank makes the seat a generalist.
    #[serde(default)]
    pub perspective: String,
    /// The seat's own CLI, or none for the team default.
    #[serde(default)]
    pub cli: Option<Cli>,
    /// The seat's own flags. Kept only with a CLI of its own.
    #[serde(default)]
    pub flags: String,
}

/// The Synthesizer of a preset: its own CLI and flags, or none for the team default.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetSynthesizer {
    #[serde(default)]
    pub cli: Option<Cli>,
    #[serde(default)]
    pub flags: String,
}

/// A Group chat preset of the operator's own: a title, a description, the seats with their
/// perspectives, the CLI defaults, the round cap, turn timeout and room budget, and the Debate
/// round. It has no stage layout and no role prompts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupChatPreset {
    pub id: String,
    #[serde(flatten)]
    pub team: PresetDraft,
}

/// What Save this team as a preset sends: a preset without an id. The store assigns the id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetDraft {
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub seats: Vec<PresetSeat>,
    pub team_cli: Cli,
    #[serde(default)]
    pub team_flags: String,
    #[serde(default)]
    pub synthesizer: PresetSynthesizer,
    pub round_cap: u32,
    pub turn_timeout_minutes: u32,
    /// The room budget in dollars, or none for No budget.
    pub budget_usd: Option<f64>,
    /// Whether the room runs a Debate between Proposals and Synthesis 1. A preset saved before the
    /// Debate round has it off.
    #[serde(default)]
    pub debate: bool,
}

/// Titles of the built-in presets in `src/slices/group-chat/presets.ts` (`BUILTIN_PRESETS`). A
/// preset of the operator's own may not take one of these names, and none of them is in the store's
/// file, so none can be removed. `builtin_titles_match_the_dialog` fails when the two lists drift apart.
pub const BUILTIN_PRESET_TITLES: &[&str] = &["Codebase Review", "Architecture Review", "Bug Triage"];

/// The longest name and description a preset takes, in characters, mirrored in `presets.ts` as
/// `MAX_PRESET_TITLE_CHARS` and `MAX_PRESET_DESCRIPTION_CHARS`; `length_limits_match_the_dialog`
/// fails when they drift apart.
pub const MAX_TITLE_CHARS: usize = 80;
pub const MAX_DESCRIPTION_CHARS: usize = 200;

/// The name is the overwrite key: two titles name the same preset when they match after trimming,
/// ignoring case.
fn same_name(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PresetsFile {
    presets: Vec<GroupChatPreset>,
}

/// The operator's Group chat presets in `group-chat-presets.json`, beside `swarms.json`. Every write
/// is a read-modify-write under one lock, so concurrent saves can't drop each other.
pub struct PresetStore {
    path: PathBuf,
    write_lock: Mutex<()>,
}

impl PresetStore {
    pub fn new() -> Self {
        Self::at(crate::slices::workspace::manager::storage_dir().join("group-chat-presets.json"))
    }

    pub fn at(path: PathBuf) -> Self {
        Self { path, write_lock: Mutex::new(()) }
    }

    /// Every saved preset, in the order first saved. A missing file means none.
    pub fn list(&self) -> Result<Vec<GroupChatPreset>, String> {
        let content = match std::fs::read_to_string(&self.path) {
            Ok(content) => content,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("Failed to read {}: {}", self.path.display(), e)),
        };
        let file: PresetsFile = serde_json::from_str(&content)
            .map_err(|e| format!("Failed to parse {}: {}", self.path.display(), e))?;
        Ok(file.presets)
    }

    /// Saves the draft under its name. A preset with the same name is replaced and keeps its id;
    /// otherwise the draft is added with a new id. Returns every saved preset.
    pub fn save(&self, draft: PresetDraft) -> Result<Vec<GroupChatPreset>, String> {
        let draft = parse_draft(draft)?;
        let _guard = self.write_lock.lock();
        let mut presets = self.list()?;
        match presets.iter_mut().find(|p| same_name(&p.team.title, &draft.title)) {
            Some(existing) => existing.team = draft,
            None => presets.push(GroupChatPreset { id: format!("custom-{}", uuid::Uuid::new_v4()), team: draft }),
        }
        self.write(&presets)?;
        Ok(presets)
    }

    /// Removes the saved preset with this id and returns the rest. Built-in presets are never in
    /// the file, so their ids are refused like any unknown id.
    pub fn remove(&self, id: &str) -> Result<Vec<GroupChatPreset>, String> {
        let _guard = self.write_lock.lock();
        let mut presets = self.list()?;
        let before = presets.len();
        presets.retain(|p| p.id != id);
        if presets.len() == before {
            return Err(format!("No preset of your own has the id {}.", id.chars().take(60).collect::<String>()));
        }
        self.write(&presets)?;
        Ok(presets)
    }

    fn write(&self, presets: &[GroupChatPreset]) -> Result<(), String> {
        let json = serde_json::to_string_pretty(&PresetsFile { presets: presets.to_vec() })
            .map_err(|e| format!("Failed to serialize Group chat presets: {}", e))?;
        crate::atomic_file::write_atomic(&self.path, json.as_bytes())
            .map_err(|e| format!("Failed to write {}: {}", self.path.display(), e))
    }
}

/// `draft` checked against what a room takes, whatever the dialog allowed: a name and a description
/// of one line each, not a built-in title; 2 to 9 seats whose perspectives and flags a room would
/// take; and limits in their ranges. The name, the description and the perspectives are trimmed, and
/// flags are kept only where a CLI of the seat's own, or the team's, takes them.
fn parse_draft(mut draft: PresetDraft) -> Result<PresetDraft, String> {
    draft.title = one_line(&draft.title, "name", MAX_TITLE_CHARS)?;
    if draft.title.is_empty() {
        return Err("Give the preset a name.".to_string());
    }
    if BUILTIN_PRESET_TITLES.iter().any(|b| same_name(b, &draft.title)) {
        return Err(format!("\"{}\" is a built-in preset. Choose another name.", draft.title));
    }
    draft.description = one_line(&draft.description, "description", MAX_DESCRIPTION_CHARS)?;
    let count = draft.seats.len();
    if !(MIN_PARTICIPANTS..=MAX_PARTICIPANTS).contains(&count) {
        return Err(format!("A preset holds {MIN_PARTICIPANTS} to {MAX_PARTICIPANTS} participant seats, not {count}."));
    }
    for (i, seat) in draft.seats.iter_mut().enumerate() {
        let who = format!("Seat {}", i + 1);
        seat.perspective = parse_perspective(Some(&seat.perspective), &who)?.unwrap_or_default();
        seat.flags = match seat.cli {
            Some(cli) => parse_flags(cli, Some(&seat.flags), &who)?.join(" "),
            None => String::new(),
        };
    }
    draft.team_flags = parse_flags(draft.team_cli, Some(&draft.team_flags), "The team")?.join(" ");
    draft.synthesizer.flags = match draft.synthesizer.cli {
        Some(cli) => parse_flags(cli, Some(&draft.synthesizer.flags), "The Synthesizer")?.join(" "),
        None => String::new(),
    };
    if !(MIN_ROUND_CAP..=MAX_ROUND_CAP).contains(&draft.round_cap) {
        return Err(format!(
            "The round cap is a whole number of rounds from {MIN_ROUND_CAP} to {MAX_ROUND_CAP}, not {}.",
            draft.round_cap
        ));
    }
    if !(MIN_TURN_TIMEOUT_MINUTES..=MAX_TURN_TIMEOUT_MINUTES).contains(&draft.turn_timeout_minutes) {
        return Err(format!(
            "The turn timeout is a whole number of minutes from {MIN_TURN_TIMEOUT_MINUTES} to {MAX_TURN_TIMEOUT_MINUTES}, not {}.",
            draft.turn_timeout_minutes
        ));
    }
    if let Some(usd) = draft.budget_usd {
        parse_budget(&serde_json::json!(usd))?;
    }
    Ok(draft)
}

/// `text` trimmed, refused when it holds more than one line or more than `max` characters.
fn one_line(text: &str, what: &str, max: usize) -> Result<String, String> {
    let text = text.trim();
    if text.chars().any(char::is_control) {
        return Err(format!("A preset's {what} is one line."));
    }
    let chars = text.chars().count();
    if chars > max {
        return Err(format!("A preset's {what} is {chars} characters long; a {what} takes at most {max}."));
    }
    Ok(text.to_string())
}

impl Default for PresetStore {
    fn default() -> Self {
        Self::new()
    }
}

/// The operator's own Group chat presets, for the dialog's presets column.
#[tauri::command]
pub fn group_chat_presets(store: tauri::State<'_, PresetStore>) -> Result<Vec<GroupChatPreset>, String> {
    store.list()
}

/// Saves the team the dialog sends as a preset of the operator's own, and returns them all.
#[tauri::command]
pub fn group_chat_save_preset(draft: PresetDraft, store: tauri::State<'_, PresetStore>) -> Result<Vec<GroupChatPreset>, String> {
    store.save(draft)
}

/// Removes a preset of the operator's own, and returns the rest.
#[tauri::command]
pub fn group_chat_remove_preset(id: String, store: tauri::State<'_, PresetStore>) -> Result<Vec<GroupChatPreset>, String> {
    store.remove(&id)
}

#[cfg(test)]
#[path = "presets_tests.rs"]
mod tests;
