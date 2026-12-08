//! A room as the room manager holds it, saves it and reports it, and the parse of what the tab
//! sends to set one up.

use serde::{Deserialize, Serialize};

pub use super::adapters::Cli;
use super::adapters::Usage;
use super::codex_sandbox::WindowsSandbox;
use super::deadlock::{DeadlockOption, DeadlockSummary};
use super::gate_facts::{DebateOutcomeFact, InterjectionFact, SatOutSeat, SpendTotals};
use super::gate_plan::PlanSource;
use super::replies::{Draft, Verdict};
use super::spend::{room_dollars, SeatSpend};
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
    /// The Synthesizer's CLI and flags. Without one it runs on the team CLI, the first participant's, with no flags.
    #[serde(default)]
    pub synthesizer: Option<SeatInput>,
    /// The room's round cap. Left out or null, the room takes the default. Kept as the tab sent it
    /// so the parse can say what was wrong with it.
    #[serde(default)]
    pub round_cap: Option<serde_json::Value>,
    /// The room budget in dollars, kept as the tab sent it. Left out, the room takes the default;
    /// null means No budget.
    #[serde(default, deserialize_with = "present")]
    pub budget: Option<serde_json::Value>,
    /// The room's turn timeout, in minutes. Left out or null, the room takes the default. Kept as
    /// the tab sent it so the parse can say what was wrong with it.
    #[serde(default)]
    pub turn_timeout_minutes: Option<serde_json::Value>,
    /// Whether the room runs a Debate between Proposals and Synthesis 1. Left out, it doesn't.
    #[serde(default)]
    pub debate: bool,
}

/// A field that is present, null included, as `Some`. A field left out stays `None` by its default.
fn present<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<serde_json::Value>, D::Error> {
    serde_json::Value::deserialize(deserializer).map(Some)
}

/// One seat as the tab sends it. `seat_setup.rs` parses its perspective and flags.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatInput {
    pub cli: String,
    /// The participant's one-line point of view. Blank or left out, the seat is a generalist.
    #[serde(default)]
    pub perspective: Option<String>,
    /// The seat's own flags, such as its model, as the operator typed them.
    #[serde(default)]
    pub flags: Option<String>,
}

/// A room's setup, parsed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSetup {
    /// The operator's problem statement, trimmed.
    pub problem: String,
    /// The most rounds the room runs by itself, fixed when it starts. A room saved before it had
    /// one reads back with the default.
    #[serde(default = "default_round_cap")]
    pub round_cap: u32,
    /// How long one run may take before Quay kills it and fails it, in minutes, fixed when the room
    /// starts. A room saved before it had one reads back with the default.
    #[serde(default = "default_turn_timeout")]
    pub turn_timeout_minutes: u32,
    /// Whether the room runs a Debate between Proposals and Synthesis 1, fixed when it starts. A
    /// room saved before it had the setting reads back without one.
    #[serde(default)]
    pub debate: bool,
}

/// The turn timeout a room takes when its setup names none, and the range it can be set in, in
/// minutes.
pub const DEFAULT_TURN_TIMEOUT_MINUTES: u32 = 10;
pub const MIN_TURN_TIMEOUT_MINUTES: u32 = 2;
pub const MAX_TURN_TIMEOUT_MINUTES: u32 = 30;

fn default_turn_timeout() -> u32 {
    DEFAULT_TURN_TIMEOUT_MINUTES
}

/// The turn timeout `value` sets: the default when there is none, or a whole number of minutes in
/// its range.
fn parse_turn_timeout(value: Option<&serde_json::Value>) -> Result<u32, String> {
    let Some(value) = value.filter(|v| !v.is_null()) else { return Ok(DEFAULT_TURN_TIMEOUT_MINUTES) };
    value
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| (MIN_TURN_TIMEOUT_MINUTES..=MAX_TURN_TIMEOUT_MINUTES).contains(n))
        .ok_or_else(|| {
            let shown: String = value.to_string().chars().take(40).collect();
            format!(
                "The turn timeout is a whole number of minutes from {MIN_TURN_TIMEOUT_MINUTES} to {MAX_TURN_TIMEOUT_MINUTES}, not {shown}."
            )
        })
}

/// The round cap a room takes when its setup names none, and the range it can be set in.
pub const DEFAULT_ROUND_CAP: u32 = 3;
pub const MIN_ROUND_CAP: u32 = 1;
pub const MAX_ROUND_CAP: u32 = 5;

fn default_round_cap() -> u32 {
    DEFAULT_ROUND_CAP
}

/// The round cap `value` sets: the default when there is none, or a whole number in its range.
fn parse_round_cap(value: Option<&serde_json::Value>) -> Result<u32, String> {
    let Some(value) = value.filter(|v| !v.is_null()) else { return Ok(DEFAULT_ROUND_CAP) };
    value
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| (MIN_ROUND_CAP..=MAX_ROUND_CAP).contains(n))
        .ok_or_else(|| {
            let shown: String = value.to_string().chars().take(40).collect();
            format!("The round cap is a whole number of rounds from {MIN_ROUND_CAP} to {MAX_ROUND_CAP}, not {shown}.")
        })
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
    let round_cap = parse_round_cap(input.round_cap.as_ref())?;
    let turn_timeout_minutes = parse_turn_timeout(input.turn_timeout_minutes.as_ref())?;
    let debate = input.debate;
    Ok((RoomSetup { problem: problem.to_string(), round_cap, turn_timeout_minutes, debate }, clis))
}

/// The CLI the Synthesizer of `input` runs on: its own, or the team CLI, which is the first
/// participant's until the dialog sets one for the team. Call it after `parse_setup` succeeds.
pub fn synthesizer_cli(input: &SetupInput, participants: &[Cli]) -> Result<Cli, String> {
    match &input.synthesizer {
        Some(seat) => Cli::from_id(&seat.cli).ok_or_else(|| {
            format!("\"{}\" can't run the Synthesizer.", seat.cli.chars().take(40).collect::<String>())
        }),
        None => participants.first().copied().ok_or_else(|| "A room needs a team CLI for its Synthesizer.".to_string()),
    }
}

/// The id of a room's Synthesizer seat.
pub const SYNTHESIZER_ID: &str = "synthesizer";

/// A room's Synthesizer seat on `cli`.
pub fn synthesizer_seat(cli: Cli) -> Seat {
    Seat::new(SYNTHESIZER_ID.to_string(), "Synthesizer".to_string(), cli)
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
    /// What the seat's turns have spent, and the running total its CLI last reported.
    #[serde(default)]
    pub spend: SeatSpend,
    /// How many of the phases the seat had a turn in, up to the latest, it sat out in a row.
    #[serde(default)]
    pub sit_outs_in_a_row: u32,
    /// The seat sat out two phases in a row, so it gets no further turn. It still counts in the
    /// quorum, and nothing un-benches it.
    #[serde(default)]
    pub benched: bool,
    /// The participant's perspective, which named it. None for a generalist and the Synthesizer.
    #[serde(default)]
    pub perspective: Option<String>,
    /// The seat's own flags, parsed, which every run of it gets after its adapter's arguments.
    #[serde(default)]
    pub flags: Vec<String>,
}

impl Seat {
    /// A seat that hasn't run yet: no session, nothing spent, no sit-outs, no perspective and no flags.
    pub fn new(id: String, name: String, cli: Cli) -> Seat {
        Seat {
            id,
            name,
            cli,
            session_id: None,
            spend: SeatSpend::for_cli(cli),
            sit_outs_in_a_row: 0,
            benched: false,
            perspective: None,
            flags: Vec::new(),
        }
    }
}

/// A room's status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RoomStatus {
    /// The phase machine is running turns, or resting where a phase it can't go on from ended.
    Running,
    /// No new turn starts; turns already running finish and keep their replies. The pause has
    /// exactly one reason, the room's `pause_reason`.
    Paused,
    /// The room waits for the operator's decision on its gate plan. No turn runs.
    AtTheGate,
    /// The operator saved the plan to a file at the gate. Final: its record keeps the transcript and
    /// the plan.
    PlanSaved,
    /// The operator discarded the room at the gate. Final: its record keeps the transcript and the
    /// plan.
    Discarded,
    /// The operator stopped the room: its running turns were killed and their partial replies
    /// thrown away. Final: its record keeps the transcript and whatever draft existed.
    Stopped,
    /// The operator approved the plan at the gate and handed it to a target, the room's `handoff`.
    /// Final: no seat runs again, and its record keeps the transcript and the plan.
    HandedOff,
}

impl RoomStatus {
    /// Whether the room has ended. A room ends once: a final status can't be left.
    pub fn is_final(self) -> bool {
        matches!(self, RoomStatus::PlanSaved | RoomStatus::Discarded | RoomStatus::Stopped | RoomStatus::HandedOff)
    }

    /// The status in lowercase words, for use mid-sentence: "at the gate".
    pub fn words(self) -> &'static str {
        match self {
            RoomStatus::Running => "running",
            RoomStatus::Paused => "paused",
            RoomStatus::AtTheGate => "at the gate",
            RoomStatus::PlanSaved => "plan saved",
            RoomStatus::Discarded => "discarded",
            RoomStatus::Stopped => "stopped",
            RoomStatus::HandedOff => "handed off",
        }
    }
}

/// Why a room is paused. A paused room has exactly one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PauseReason {
    /// Paused by the operator. The room isn't waiting on anything but the operator's Resume.
    Operator,
    /// The room's spend reached its budget. The room waits for the operator to raise or clear the
    /// budget, go to the gate now, or stop.
    Budget,
    /// The folder's working tree changed during a phase, or couldn't be checked after it. The
    /// room's `tree_change` says which phase, whose turns ran in it and what changed.
    TreeChange,
    /// Fewer than 2 participants answered the phase. Resume runs its failed turns again.
    TooFewAnswers,
    /// The Synthesizer's turn failed twice. Resume runs it again.
    SynthesizerFailed,
    /// The room was Running when Quay stopped, closed or crashed. Resume checks the working tree
    /// against the saved snapshot, then runs again only the turns Quay stopping cut off.
    Interrupted,
    /// The room's folder wasn't there when Quay started. Resume is refused until it is back, and
    /// then takes the room back to what it was, in `resume_to`. Stop works.
    FolderNotFound,
    /// Saving the room failed. Running turns finish and their replies are held in memory, and no
    /// new turn starts. Resume saves the room, then takes it back to what it was.
    SaveFailed,
}

/// What a room paused as Folder not found, or for a failed save, goes back to once Resume clears
/// that.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ResumeTo {
    /// The room was At the gate.
    AtTheGate,
    /// The room was paused for `reason`: Interrupted when it was Running.
    Paused { reason: PauseReason },
}

impl ResumeTo {
    /// What a room in `state` goes back to once a pause on top of it clears: none for a Running
    /// room, which goes back to Running.
    pub fn from_state(state: &RoomState) -> Option<ResumeTo> {
        match state.status {
            RoomStatus::Running => None,
            RoomStatus::Paused => Some(ResumeTo::Paused { reason: state.pause_reason.unwrap_or(PauseReason::Operator) }),
            _ => Some(ResumeTo::AtTheGate),
        }
    }
}

/// Where a room the operator sent to the gate early, from the budget pause, is on its way.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GoingToGate {
    /// Waiting for the turns that were running to finish. No other turn starts.
    AfterRunningTurns,
    /// The Synthesizer's closing turn is under way: the deadlock summary, or a first draft when the
    /// room had none. The room goes to its No-consensus gate once it is in.
    ClosingTurn,
}

/// The most changed paths a tree change lists. It counts the rest.
pub const MAX_LISTED_CHANGES: usize = 200;

/// What a check of the working tree after a phase found: the phase, the seats whose turns ran in
/// it, and the changed paths relative to the room's folder, or why the tree couldn't be checked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeChange {
    pub phase: Phase,
    pub round: u32,
    /// The seats whose turns ran in the phase, in seat order.
    pub seat_ids: Vec<String>,
    /// The first `MAX_LISTED_CHANGES` changed paths, in path order.
    pub files: Vec<String>,
    /// How many more paths changed than `files` lists.
    #[serde(default)]
    pub more_files: usize,
    /// HEAD names another commit than at the snapshot: a commit, a checkout or a reset.
    #[serde(default)]
    pub head_moved: bool,
    /// Why the tree couldn't be checked, when it couldn't.
    #[serde(default)]
    pub error: Option<String>,
}

/// A seat run's process tree that was still alive 5 seconds after Stop killed it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StrayProcess {
    pub seat_id: String,
    pub pid: u32,
}

/// A step of a deliberation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Opening,
    Proposals,
    /// The optional phase, round 0, between Proposals and Synthesis 1: each participant answers one
    /// or two other seats' proposals, and only the Synthesizer reads the replies.
    Debate,
    Synthesis,
    Review,
    /// The Synthesizer's one closing turn after the room reached its round cap without consensus,
    /// or after the operator chose Go to the gate now: the deadlock summary.
    Deadlock,
}

/// Where one seat's turn in the current phase is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TurnState {
    /// Waiting for a slot in the worker pool. No run has started.
    Queued,
    Running,
    Answered,
    /// The Synthesizer's turn failed for good: its retry failed too, or its reply stayed unreadable
    /// after its re-prompt. The room pauses.
    Failed,
    /// How a run whose reply couldn't be read ended: a Review reply with no verdict line, or a
    /// draft or deadlock summary without its shape. A turn never rests here: it gets its re-prompt,
    /// or sits out.
    Unreadable,
    /// The turn's run failed, and its retry waits for `retry_at_ms`.
    Retrying,
    /// The participant's turn failed for good, so the seat sits out the phase. It counts as no
    /// answer, and the seat gets the next phase's prompt as usual.
    SatOut,
    /// The seat is benched: it gets no turn in this phase, or any later one.
    Benched,
    /// The operator stopped the room before the turn answered: its run was killed, or never
    /// started. It is neither an answer nor a sit-out.
    Stopped,
}

impl TurnState {
    /// Whether the turn is still to end: it waits for a slot or a retry, or its run is running.
    pub fn is_open(self) -> bool {
        matches!(self, TurnState::Queued | TurnState::Running | TurnState::Retrying)
    }
}

/// One seat's turn in the current phase.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub seat_id: String,
    pub state: TurnState,
    /// The verdict of an answered Review turn.
    #[serde(default)]
    pub verdict: Option<Verdict>,
    /// When the turn's run got its pool slot and started, in epoch milliseconds. The turn's time
    /// counts from here, so time it spent queued for a slot never counts against it.
    #[serde(default)]
    pub started_at_ms: Option<i64>,
    /// How many runs the turn has started in this phase: at most `MAX_RUNS_PER_TURN`.
    #[serde(default)]
    pub runs: u32,
    /// The turn had its one corrective re-prompt.
    #[serde(default)]
    pub reprompted: bool,
    /// The turn had its one retry.
    #[serde(default)]
    pub retried: bool,
    /// When a Retrying turn's retry may start, in epoch milliseconds.
    #[serde(default)]
    pub retry_at_ms: Option<i64>,
}

impl Turn {
    /// Undoes the start of the turn's run, which never ran: the turn is queued again, and the run
    /// doesn't count against its run budget.
    pub fn un_start(&mut self) {
        self.state = TurnState::Queued;
        self.started_at_ms = None;
        self.runs = self.runs.saturating_sub(1);
    }

    /// `seat_id`'s turn in a phase that is starting: queued for a slot, with its whole run budget.
    pub fn queued(seat_id: &str) -> Self {
        Turn {
            seat_id: seat_id.to_string(),
            state: TurnState::Queued,
            verdict: None,
            started_at_ms: None,
            runs: 0,
            reprompted: false,
            retried: false,
            retry_at_ms: None,
        }
    }
}

/// One line of a room's transcript: what the stream shows, in the order it happened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Entry {
    /// Opening: Quay posts the operator's problem.
    Problem { at_ms: i64, text: String },
    /// Quay's prompt for a phase, word for word. `round` is 0 before the first round. `seat_id`
    /// names the one seat a prompt went to when it differs from the phase's prompt to the rest,
    /// as a Review prompt to a seat that objected does; it is none for the phase's prompt.
    Prompt {
        at_ms: i64,
        phase: Phase,
        #[serde(default)]
        round: u32,
        #[serde(default)]
        seat_id: Option<String>,
        text: String,
    },
    /// A seat's reply, in full. `truncated` says Quay kept only the first part of it. A Review reply
    /// has the verdict Quay read from its last line, or none when the turn was unreadable. A Debate
    /// reply has the names of the seats it addressed, as Quay read them from its headings, in
    /// `to`, and its text starts at its first heading.
    Reply {
        at_ms: i64,
        phase: Phase,
        #[serde(default)]
        round: u32,
        seat_id: String,
        text: String,
        truncated: bool,
        usage: Usage,
        #[serde(default)]
        verdict: Option<Verdict>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        to: Vec<String>,
    },
    /// The Synthesizer's draft for a round, as Quay keeps it.
    Draft {
        at_ms: i64,
        round: u32,
        seat_id: String,
        plan: String,
        disagreements: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        debate_outcome: String,
        usage: Usage,
    },
    /// An operator's message to the whole room, word for word, shown as soon as it is sent. It
    /// joins every prompt of `phase` in `round`, the phase that follows the one it was sent in.
    Interjection { at_ms: i64, phase: Phase, round: u32, text: String },
    /// The Synthesizer's deadlock summary in full, and the competing options Quay read from it
    /// before keeping only part of a reply over 1 MB.
    Deadlock {
        at_ms: i64,
        round: u32,
        seat_id: String,
        text: String,
        truncated: bool,
        usage: Usage,
        options: Vec<DeadlockOption>,
    },
    /// The room's spend reached 80% of its budget. Nothing stops.
    BudgetNotice { at_ms: i64, spent_usd: f64, budget_usd: f64 },
    /// The room's spend reached its budget, and the room paused.
    BudgetReached { at_ms: i64, spent_usd: f64, budget_usd: f64 },
    /// The operator changed the room budget, or cleared it: none is No budget.
    BudgetSet { at_ms: i64, budget_usd: Option<f64> },
    /// The operator chose Go to the gate now from the budget pause.
    GoingToGate { at_ms: i64 },
    /// The working tree changed during a phase, or couldn't be checked after it, and the room
    /// paused.
    TreeChange { at_ms: i64, change: TreeChange },
    /// A seat's run that failed, or whose reply couldn't be read, and why. `retry_at_ms` is when
    /// Quay retries it, when it does.
    Failed {
        at_ms: i64,
        phase: Phase,
        #[serde(default)]
        round: u32,
        seat_id: String,
        reason: String,
        #[serde(default)]
        retry_at_ms: Option<i64>,
    },
    /// Quay's one corrective re-prompt to a seat whose reply it couldn't read, word for word.
    Reprompt { at_ms: i64, phase: Phase, round: u32, seat_id: String, text: String },
    /// A participant whose turn failed for good sits out the phase: it counts as no answer.
    SatOut { at_ms: i64, phase: Phase, round: u32, seat_id: String, reason: String },
    /// A participant sat out two phases in a row, the second `phase` in `round`, and is benched:
    /// it gets no further turn.
    Benched { at_ms: i64, phase: Phase, round: u32, seat_id: String },
    /// Quay paused the room after `phase` in `round` ended, for `reason`.
    Paused { at_ms: i64, phase: Phase, round: u32, reason: PauseReason },
    /// The operator granted one extra round, `round`, with `action` at the gate the room reached with
    /// `from_gate`, so the stream can name that Review's result.
    ExtraRound { at_ms: i64, round: u32, action: ExtraRoundAction, from_gate: GateResult },
}

/// The gate action that granted an extra round.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExtraRoundAction {
    /// Another round: Synthesis, then Review.
    AnotherRound,
    /// Send to Review: the operator's edited plan goes straight into a Review.
    SendToReview,
}

/// How a room reached its gate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GateResult {
    Consensus,
    NoConsensus,
}

/// One participant's verdict in the room's last Review, or none when it gave no answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatVerdict {
    pub seat_id: String,
    pub verdict: Option<Verdict>,
}

/// The facts panel: what Quay writes from the room's own record. No model writes it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub result: GateResult,
    pub rounds_run: u32,
    /// Each participant's verdict in the last Review, in seat order.
    pub final_verdicts: Vec<SeatVerdict>,
    /// The ids of the benched participant seats, in seat order.
    #[serde(default)]
    pub benched: Vec<String>,
    /// How many turns Quay stopping cut off. A cut-off run never reported its usage, so the
    /// room's totals can be short by those turns.
    #[serde(default)]
    pub cut_off_turns: u32,
    /// Where the plan the gate's actions apply to came from. None at a No-consensus gate until the
    /// operator picks the leading draft or an option.
    #[serde(default)]
    pub plan: Option<PlanSource>,
    /// The participants that sat out a phase, apart from the benched ones, each with the phases it
    /// sat out. None for a gate saved before Quay wrote it.
    #[serde(default)]
    pub sat_out: Option<Vec<SatOutSeat>>,
    /// The operator's interjections, word for word, with the phase each joined, in the order sent.
    /// None for a gate saved before Quay wrote them.
    #[serde(default)]
    pub interjections: Option<Vec<InterjectionFact>>,
    /// The room's token and dollar totals. None for a gate saved before Quay wrote them.
    #[serde(default)]
    pub spend: Option<SpendTotals>,
    /// What the Debate produced, from round 1's draft and Quay's record of Debate turns: present
    /// when the room ran a Debate, and none otherwise or for a gate saved before Quay wrote it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub debate_outcome: Option<DebateOutcomeFact>,
}

/// What a room at its gate shows: the gate plan, word for word, and the facts panel.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gate {
    pub plan: String,
    pub facts: Facts,
    /// At a No-consensus gate, the deadlock summary. The plan is its leading draft.
    #[serde(default)]
    pub deadlock: Option<DeadlockSummary>,
}

/// Where an approved plan went, and when: the record a Handed off room keeps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handoff {
    pub at_ms: i64,
    pub target: HandoffTarget,
}

/// The target a plan was handed to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum HandoffTarget {
    /// Run in one terminal: the Quay terminal `terminal_id`, launched on seat `seat_id`'s CLI in the
    /// room's folder. `resumed` says it resumed the seat's session `session_id`; when it didn't, it
    /// launched fresh and was pointed at the transcript Quay wrote to `transcript_path`, in the
    /// room's own storage folder.
    Terminal {
        terminal_id: String,
        seat_id: String,
        session_id: Option<String>,
        resumed: bool,
        transcript_path: Option<String>,
    },
    /// Submit as Machina work orders: the ids Machina gave the work orders, in task order.
    WorkOrders { work_order_ids: Vec<String> },
}

/// What the room manager saves of a room after every change, in the room's state file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomState {
    pub id: RoomId,
    /// The folder the room belongs to and its seats run in.
    pub folder: String,
    /// The project `folder` was part of in the Projects panel when the room started: `folder`
    /// itself, or the project whose worktree it is. The Group chats section lists the room under it
    /// once the worktree is removed. None when the room was started without one, as every room saved
    /// before Quay recorded it was.
    #[serde(default)]
    pub project_folder: Option<String>,
    pub created_at_ms: i64,
    pub status: RoomStatus,
    pub status_since_ms: i64,
    pub phase: Phase,
    /// The round the room is in: 0 before the first Synthesis.
    #[serde(default)]
    pub round: u32,
    pub setup: RoomSetup,
    /// The participant seats.
    pub seats: Vec<Seat>,
    pub synthesizer: Seat,
    /// The Synthesizer's latest draft.
    #[serde(default)]
    pub draft: Option<Draft>,
    /// The gate, once the room has reached it. A record keeps it.
    #[serde(default)]
    pub gate: Option<Gate>,
    /// The turns of the current phase.
    pub turns: Vec<Turn>,
    /// The folder's working tree as the room last took it: when it started, and again when the
    /// operator resumed it past a tree change. Every phase is checked against it.
    pub tree_snapshot: TreeSnapshot,
    /// The paths Quay itself exported into the folder, relative to it with `/` separators. The
    /// working-tree check leaves them out.
    #[serde(default)]
    pub exported_paths: Vec<String>,
    /// What the check found that paused the room: set while it is paused for a tree change, and
    /// only then, or while a room paused for one is paused as Folder not found or for a failed save
    /// on top of it.
    #[serde(default)]
    pub tree_change: Option<TreeChange>,
    /// Why the room is paused: set while its status is Paused, and only then.
    #[serde(default)]
    pub pause_reason: Option<PauseReason>,
    /// Stop was asked for and the room waits for its runs' process trees to go. No turn starts and
    /// no reply is kept meanwhile.
    #[serde(default)]
    pub stopping: bool,
    /// The process trees still alive when the room was Stopped, 5 seconds after Stop killed them.
    #[serde(default)]
    pub strays: Vec<StrayProcess>,
    /// The operator's interjections that wait for the start of the next phase, word for word, in
    /// the order they were sent.
    #[serde(default)]
    pub pending_interjections: Vec<String>,
    /// The Windows sandbox mode the room's Codex seats run under, read from the operator's Codex
    /// configuration when the room started: none when it sets none, or the room has no Codex seat.
    /// A room saved before Quay read it reads back with none.
    #[serde(default)]
    pub codex_windows_sandbox: Option<WindowsSandbox>,
    /// How many turns Quay stopping cut off: turns whose run was in progress when Quay closed or
    /// crashed. A cut-off run never reported its usage.
    #[serde(default)]
    pub cut_off_turns: u32,
    /// The seats whose turns Quay stopping cut off in the current phase, in seat order. A seat
    /// leaves the list when its turn's run starts again.
    #[serde(default)]
    pub cut_off_seat_ids: Vec<String>,
    /// Why the room's last save failed: set while it is paused for a failed save, and only then.
    #[serde(default)]
    pub save_error: Option<String>,
    /// What the room goes back to once what paused it is cleared: set while it is paused as Folder
    /// not found or for a failed save, and only then. None, for a failed save, is back to Running.
    #[serde(default)]
    pub resume_to: Option<ResumeTo>,
    /// The room budget in dollars, counted from its priced seats, or none for No budget. It is the
    /// one setting that can change after the room starts.
    #[serde(default = "default_budget")]
    pub budget_usd: Option<f64>,
    /// The stream has posted the 80% notice for the budget as it now stands.
    #[serde(default)]
    pub budget_notice: bool,
    /// Set once the operator chose Go to the gate now, until the room is at its gate.
    #[serde(default)]
    pub going_to_gate: Option<GoingToGate>,
    /// The operator's unfinished edit of the gate plan, word for word. The plan itself is untouched
    /// until the edit is approved or sent to Review.
    #[serde(default)]
    pub plan_edit: Option<String>,
    /// How many extra rounds the operator granted at the gate, with Another round or Send to Review.
    #[serde(default)]
    pub extra_rounds: u32,
    /// The round after whose Review the room goes to its gate, set by an extra round. None is the
    /// round cap.
    #[serde(default)]
    pub round_limit: Option<u32>,
    /// Where the approved plan went: set once the room is Handed off, and only then.
    #[serde(default)]
    pub handoff: Option<Handoff>,
    /// The work order drafts for Submit as Machina work orders, from the Synthesizer's drafting turn
    /// until the room is handed off to them. Kept in the record after.
    #[serde(default)]
    pub work_orders: Option<super::work_orders::WorkOrders>,
}

fn default_budget() -> Option<f64> {
    Some(super::budget::DEFAULT_BUDGET_USD)
}

impl RoomState {
    /// Whether the operator's controls apply: the room is Running or Paused and not stopping. Only
    /// then can it be paused, resumed or stopped, take an interjection, or keep a reply.
    pub fn takes_controls(&self) -> bool {
        matches!(self.status, RoomStatus::Running | RoomStatus::Paused) && !self.stopping
    }

    /// The round after whose Review the room goes to its gate: the round cap, or the last round the
    /// operator granted at the gate.
    pub fn last_round(&self) -> u32 {
        self.round_limit.unwrap_or(self.setup.round_cap)
    }

    /// Sets a paused room running again from `now`.
    pub fn run_again(&mut self, now: i64) {
        self.status = RoomStatus::Running;
        self.pause_reason = None;
        self.status_since_ms = now;
    }

    /// Whether the room's phase has ended: none of its turns is queued, running or waiting for its
    /// retry.
    pub fn phase_over(&self) -> bool {
        self.turns.iter().all(|t| !t.state.is_open())
    }

    /// What the room's priced seats have spent, in dollars.
    pub fn spent_usd(&self) -> f64 {
        room_dollars(self.seats.iter().chain([&self.synthesizer]).map(|s| &s.spend))
    }

    /// The seat `seat_id` names: a participant, or the Synthesizer.
    pub fn seat(&self, seat_id: &str) -> Option<&Seat> {
        if seat_id == SYNTHESIZER_ID {
            return Some(&self.synthesizer);
        }
        self.seats.iter().find(|s| s.id == seat_id)
    }

    /// The ids of the benched participant seats, in seat order.
    pub fn benched(&self) -> Vec<String> {
        self.seats.iter().filter(|s| s.benched).map(|s| s.id.clone()).collect()
    }

    /// The seat `seat_id` names, to change: a participant, or the Synthesizer.
    pub fn seat_mut(&mut self, seat_id: &str) -> Option<&mut Seat> {
        if seat_id == SYNTHESIZER_ID {
            return Some(&mut self.synthesizer);
        }
        self.seats.iter_mut().find(|s| s.id == seat_id)
    }
}

/// A room as the tab draws it: its state and its whole transcript. It is reported with whether it
/// waits on the operator, which `waiting.rs` works out from the state.
#[derive(Debug, Clone, PartialEq)]
pub struct RoomView {
    pub state: RoomState,
    pub transcript: Vec<Entry>,
}

#[cfg(test)]
#[path = "room_tests.rs"]
mod tests;
