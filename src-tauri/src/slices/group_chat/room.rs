//! A room as the room manager holds it, saves it and reports it, and the parse of what the tab
//! sends to set one up.

use serde::{Deserialize, Serialize};

pub use super::adapters::Cli;
use super::adapters::Usage;
use super::tree_check::TreeSnapshot;

/// A room's id. Quay makes it, and it is checked to be one before it names a folder.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct RoomId(uuid::Uuid);

impl RoomId {
    pub fn new() -> Self {
        RoomId(uuid::Uuid::new_v4())
    }

    /// Reads an id in the one form Quay writes it: a hyphenated, lower-case UUID. Anything else,
    /// such as a path or another spelling of a UUID, is refused.
    pub fn parse(text: &str) -> Result<Self, String> {
        match uuid::Uuid::parse_str(text) {
            Ok(id) if id.hyphenated().to_string() == text => Ok(RoomId(id)),
            _ => Err(format!("\"{}\" is not a Group chat room id", text.chars().take(80).collect::<String>())),
        }
    }
}

impl Default for RoomId {
    fn default() -> Self {
        Self::new()
    }
}

impl std::fmt::Display for RoomId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0.hyphenated())
    }
}

impl Serialize for RoomId {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for RoomId {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        RoomId::parse(&text).map_err(serde::de::Error::custom)
    }
}

/// The fewest and the most participant seats a room has.
pub const MIN_PARTICIPANTS: usize = 2;
pub const MAX_PARTICIPANTS: usize = 9;
/// The longest problem statement a room takes, in characters.
pub const MAX_PROBLEM_CHARS: usize = 20_000;

/// A room's setup as the tab sends it, before it is parsed.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupInput {
    pub problem: String,
    pub participants: Vec<SeatInput>,
}

/// One participant seat as the tab sends it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatInput {
    pub cli: String,
}

/// A room's setup, parsed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSetup {
    /// The operator's problem statement, trimmed.
    pub problem: String,
}

/// Parses `input` against the ranges a room allows, whatever the dialog allowed, into the setup
/// and the seats' CLIs.
pub fn parse_setup(input: &SetupInput) -> Result<(RoomSetup, Vec<Cli>), String> {
    let problem = input.problem.trim();
    if problem.is_empty() {
        return Err("Write the problem for the room to work on.".to_string());
    }
    let chars = problem.chars().count();
    if chars > MAX_PROBLEM_CHARS {
        return Err(format!("The problem is {chars} characters long; a room takes at most {MAX_PROBLEM_CHARS}."));
    }
    let count = input.participants.len();
    if !(MIN_PARTICIPANTS..=MAX_PARTICIPANTS).contains(&count) {
        return Err(format!(
            "A room has {MIN_PARTICIPANTS} to {MAX_PARTICIPANTS} participant seats, not {count}."
        ));
    }
    let clis = input
        .participants
        .iter()
        .map(|seat| {
            Cli::from_id(&seat.cli).ok_or_else(|| {
                let can: Vec<&str> = Cli::ALL.iter().map(|cli| cli.adapter().display_name).collect();
                format!(
                    "\"{}\" can't run a seat yet: only {} seats can.",
                    seat.cli.chars().take(40).collect::<String>(),
                    can.join(", ")
                )
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok((RoomSetup { problem: problem.to_string() }, clis))
}

/// One agent's place in a room.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seat {
    pub id: String,
    /// Unique within the room.
    pub name: String,
    pub cli: Cli,
    /// The CLI session the seat's next run resumes, once it has run.
    pub session_id: Option<String>,
}

/// The seats for `clis`, named after their CLI and numbered where two share a name.
pub fn seats_for(clis: &[Cli]) -> Vec<Seat> {
    clis.iter()
        .enumerate()
        .map(|(i, &cli)| {
            let shared = clis.iter().filter(|&&other| other == cli).count() > 1;
            let number = clis[..=i].iter().filter(|&&other| other == cli).count();
            let display_name = cli.adapter().display_name;
            Seat {
                id: format!("seat-{}", i + 1),
                name: if shared { format!("{} {number}", display_name) } else { display_name.to_string() },
                cli,
                session_id: None,
            }
        })
        .collect()
}

/// A room's status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RoomStatus {
    /// The phase machine is running turns, or resting once the phases it has are done.
    Running,
}

/// A step of a deliberation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Opening,
    Proposals,
}

/// Where one seat's turn in the current phase is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TurnState {
    /// Waiting for a slot in the worker pool. No run has started.
    Queued,
    Running,
    Answered,
    Failed,
}

/// One seat's turn in the current phase.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub seat_id: String,
    pub state: TurnState,
    /// When the turn's run got its pool slot and started, in epoch milliseconds. The turn's time
    /// counts from here, so time it spent queued for a slot never counts against it.
    #[serde(default)]
    pub started_at_ms: Option<i64>,
}

/// One line of a room's transcript: what the stream shows, in the order it happened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Entry {
    /// Opening: Quay posts the operator's problem.
    Problem { at_ms: i64, text: String },
    /// Quay's prompt for a phase, word for word.
    Prompt { at_ms: i64, phase: Phase, text: String },
    /// A seat's reply. `truncated` says Quay kept only the first part of it.
    Reply { at_ms: i64, phase: Phase, seat_id: String, text: String, truncated: bool, usage: Usage },
    /// A seat's turn that failed, and why.
    Failed { at_ms: i64, phase: Phase, seat_id: String, reason: String },
}

/// What the room manager saves of a room after every change, in the room's state file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomState {
    pub id: RoomId,
    /// The folder the room belongs to and its seats run in.
    pub folder: String,
    pub created_at_ms: i64,
    pub status: RoomStatus,
    pub status_since_ms: i64,
    pub phase: Phase,
    pub setup: RoomSetup,
    pub seats: Vec<Seat>,
    /// The turns of the current phase.
    pub turns: Vec<Turn>,
    /// The folder's working tree when the room started.
    pub tree_snapshot: TreeSnapshot,
}

/// A room as the tab draws it: its state and its whole transcript.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomView {
    #[serde(flatten)]
    pub state: RoomState,
    pub transcript: Vec<Entry>,
}

#[cfg(test)]
#[path = "room_tests.rs"]
mod tests;
