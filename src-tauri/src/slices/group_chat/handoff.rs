//! Handoff through the room manager: Approve and start work's default target, Run in one terminal.
//! Only a gate action by the operator leads here, and nothing else starts a writing agent.
//!
//! The terminal opens in the room's folder on one seat's CLI, the Synthesizer's by default, and
//! resumes that seat's session, so the agent doing the work remembers the deliberation. It launches
//! with the CLI's normal interactive flags, the permission mode the operator chose and the resume
//! argument: none of the deliberation's read-only flags or deny configs carry over. Its first
//! message is the brief: the gate plan word for word under a header Quay writes. When the seat has
//! no session, or the launch with its resume argument fails, the terminal launches fresh, and the
//! brief also gives the path of the room's transcript, written into the room's own storage folder,
//! and says the deliberation's session was lost.
//!
//! The room manager opens no terminal itself: the command hands it the launch to run, and the room
//! is Handed off only once that launch opened a terminal.

use std::collections::HashSet;
use std::path::Path;

use serde::Deserialize;

use super::controls::{already_handing_off, not_open};
use super::RoomManager;
use crate::atomic_file::write_atomic;
use crate::slices::group_chat::adapters::Cli;
use crate::slices::group_chat::export::{objections, provenance};
use crate::slices::group_chat::gate_plan::{chosen_plan, PICK_FIRST};
use crate::slices::group_chat::room::{Handoff, HandoffTarget, RoomId, RoomStatus, RoomView, SYNTHESIZER_ID};
use crate::slices::pty::models::{PermissionMode, RunKind};

/// What the tab sends with Run in one terminal: whose session the terminal resumes, and the
/// permission mode it launches in.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalChoice {
    /// The seat whose session the terminal resumes. None is the Synthesizer.
    #[serde(default)]
    pub seat_id: Option<String>,
    /// The mode the terminal launches in. None is Interactive Approvals: a handoff never defaults
    /// to Skip.
    #[serde(default)]
    pub permission_mode: Option<PermissionMode>,
}

/// One terminal launch a handoff asks for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalLaunch {
    /// The room's folder, which the terminal opens in.
    pub folder: String,
    pub cli: Cli,
    /// The seat whose session it resumes, or whose CLI it launches fresh.
    pub seat_id: String,
    /// The CLI's interactive resume arguments, or none for a fresh launch.
    pub resume_args: Vec<String>,
    /// The terminal's first message, its launch prompt.
    pub prompt: String,
    pub permission_mode: PermissionMode,
    /// The terminal's name.
    pub name: String,
}

/// The longest brief passed on the command line, in characters. A Windows command line holds at
/// most 32,767 characters, so a longer brief is written into the room's own storage folder and
/// the launch prompt names the file.
pub const MAX_PROMPT_ARG_CHARS: usize = 16_000;

/// The file a brief too long for the command line is written to, in the room's storage folder.
pub const BRIEF_FILE: &str = "brief.md";

/// Why a seat on Antigravity can't take the handoff.
pub const NO_LAUNCH_PROMPT: &str =
    "Antigravity takes no first message on its command line, so Quay can't give it the brief. Pick a seat on another CLI.";

/// What the brief tells the executing agent to do.
pub const INSTRUCTION: &str = "Deliberation is over. You may now change files in this folder. Work through the Work breakdown \
below in order, and report when each task is done.";

/// The interactive arguments that resume `session` on `cli`, or none when Quay can't hand `cli` a
/// brief. Each is the CLI's own resume form for its interactive terminal, and none carries a
/// read-only flag.
pub fn interactive_resume_args(cli: Cli, session: &str) -> Option<Vec<String>> {
    let args: [&str; 2] = match cli {
        Cli::Claude => ["--resume", session],
        Cli::Codex => ["resume", session],
        Cli::OpenCode => ["--session", session],
        Cli::Pig => ["--session", session],
        Cli::Antigravity => return None,
    };
    Some(args.iter().map(|a| a.to_string()).collect())
}

/// The terminal run kind of a seat's CLI.
pub fn run_kind(cli: Cli) -> RunKind {
    match cli {
        Cli::Claude => RunKind::Claude,
        Cli::Codex => RunKind::Codex,
        Cli::Pig => RunKind::Pig,
        Cli::OpenCode => RunKind::OpenCode,
        Cli::Antigravity => RunKind::Antigravity,
    }
}

/// Whether a terminal on `cli` can be handed the brief as its first message: whether its run kind
/// takes a launch prompt.
pub fn takes_brief(cli: Cli) -> bool {
    run_kind(cli).launch_prompt_form().is_some()
}

/// The brief for the plan at `view`'s gate: the header Quay writes, then the plan word for word with
/// its six sections. None while the room has no plan to hand off.
pub fn brief(view: &RoomView) -> Option<String> {
    let plan = chosen_plan(view.state.gate.as_ref()?)?;
    Some(format!("{}{plan}", brief_header(view)))
}

/// The header Quay writes above a brief: where the plan came from, the open objections at a
/// No-consensus gate, and the instruction, ending in a rule.
pub fn brief_header(view: &RoomView) -> String {
    let mut out = String::from("# Approved plan from a Group chat\n\n");
    out.push_str(&format!("- **Provenance:** {}\n\n", provenance(view)));
    out.push_str(&objections(view));
    out.push_str(&format!("## Instruction\n\n{INSTRUCTION}\n\n---\n\n"));
    out
}

/// The first message of a fresh terminal: the brief, then where the room's transcript is and that
/// the deliberation's session was lost.
pub fn fresh_prompt(brief: &str, transcript: &Path) -> String {
    format!(
        "{brief}\n\n---\n\nThe deliberation's session was lost: this is a fresh session that remembers none of it. \
         How the plan was reached is in the room's transcript at {}.",
        transcript.display()
    )
}

/// The launch prompt for `prompt`: itself, or, when it is too long for the command line, a short
/// message that names `file`, where the whole of it is written.
fn prompt_arg(prompt: String, file: &Path) -> Result<String, String> {
    if prompt.chars().count() <= MAX_PROMPT_ARG_CHARS {
        return Ok(prompt);
    }
    write_atomic(file, prompt.as_bytes())
        .map_err(|e| format!("The brief couldn't be written to {}: {e}", file.display()))?;
    Ok(format!(
        "{INSTRUCTION}\n\nThe brief, with the approved plan word for word, is too long to pass here. Read it in full first, \
         at {}.",
        file.display()
    ))
}

impl RoomManager {
    /// Approve and start work, Run in one terminal: hands the plan at room `id`'s gate to one
    /// terminal that `launch` opens and returns the id of. The terminal resumes the session of the
    /// seat `choice` names, the Synthesizer by default, in the mode it names, Interactive Approvals
    /// by default. When the seat has no session, or the launch that resumes it fails (the command's
    /// launch also fails when the CLI exits right after it started, rejecting the resume), it is launched
    /// once more, fresh, pointed at the room's transcript. Once a terminal is open the room is Handed
    /// off: no seat runs again. Refused, with no launch, for a room that isn't at its gate, at a
    /// No-consensus gate until the operator picks, for a seat whose CLI can't take the brief, and
    /// while another handoff of the room is under way. When no launch opens a terminal the room
    /// stays at its gate. A work order drafting turn under way ends once the room is Handed off: its
    /// run never starts, or is killed.
    pub fn hand_off_to_terminal(
        &self,
        id: &str,
        choice: &TerminalChoice,
        mut launch: impl FnMut(&TerminalLaunch) -> Result<String, String>,
    ) -> Result<RoomView, String> {
        let room_id = RoomId::parse(id)?;
        let (mut planned, session) = {
            let rooms = self.inner.rooms.lock();
            let room = rooms.get(&room_id).ok_or_else(not_open)?;
            let planned = plan_launch(room, choice)?;
            let mut handing_off = self.inner.handing_off.lock();
            if handing_off.contains(&room_id) {
                return Err(already_handing_off());
            }
            handing_off.push(room_id);
            planned
        };
        let outcome = self.launch_terminal(&room_id, &mut planned, session.as_deref(), &mut launch);
        let mut rooms = self.inner.rooms.lock();
        self.inner.handing_off.lock().retain(|r| *r != room_id);
        let (terminal_id, resumed, transcript_path) = outcome?;
        let room = rooms.get_mut(&room_id).ok_or_else(not_open)?;
        if room.state.status != RoomStatus::AtTheGate {
            return Err(format!(
                "The terminal opened, but the room had already ended as {}; it stays as it ended.",
                room.state.status.words()
            ));
        }
        let now = (self.inner.clock)();
        room.state.status = RoomStatus::HandedOff;
        room.state.status_since_ms = now;
        room.state.handoff = Some(Handoff {
            at_ms: now,
            target: HandoffTarget::Terminal {
                terminal_id,
                seat_id: planned.seat_id.clone(),
                session_id: session,
                resumed,
                transcript_path: transcript_path.map(|p| p.display().to_string()),
            },
        });
        self.inner.end_drafting_run(room);
        self.inner.keep(room, Vec::new());
        Ok(room.clone())
    }

    /// Runs `planned` through `launch`, resuming `session` when there is one, and once more fresh
    /// when there is none or that launch fails. Returns the terminal's id, whether it resumed, and
    /// the transcript a fresh terminal was pointed at.
    fn launch_terminal(
        &self,
        id: &RoomId,
        planned: &mut TerminalLaunch,
        session: Option<&str>,
        launch: &mut impl FnMut(&TerminalLaunch) -> Result<String, String>,
    ) -> Result<(String, bool, Option<std::path::PathBuf>), String> {
        let room_dir = self.inner.store.room_dir(id);
        let brief = std::mem::take(&mut planned.prompt);
        let mut resume_failed = None;
        if let Some(args) = session.and_then(|s| interactive_resume_args(planned.cli, s)) {
            let resumed = TerminalLaunch { resume_args: args, prompt: prompt_arg(brief.clone(), &room_dir.join(BRIEF_FILE))?, ..planned.clone() };
            match launch(&resumed) {
                Ok(terminal_id) => {
                    *planned = resumed;
                    return Ok((terminal_id, true, None));
                }
                Err(e) => resume_failed = Some(e),
            }
        }
        let transcript = self.write_transcript_file(&id.to_string())?;
        let fresh = TerminalLaunch {
            resume_args: Vec::new(),
            prompt: prompt_arg(fresh_prompt(&brief, &transcript), &room_dir.join(BRIEF_FILE))?,
            ..planned.clone()
        };
        match launch(&fresh) {
            Ok(terminal_id) => {
                *planned = fresh;
                Ok((terminal_id, false, Some(transcript)))
            }
            Err(e) => Err(match resume_failed {
                Some(first) => format!("The terminal couldn't be opened. Resuming the session failed: {first} Launching fresh failed: {e}"),
                None => format!("The terminal couldn't be opened: {e}"),
            }),
        }
    }

    /// The session ids of every seat in every room Quay keeps, for Session history to leave out,
    /// apart from a session a handoff resumed in a terminal, which is an ordinary terminal session.
    pub fn seat_session_ids(&self) -> HashSet<String> {
        let rooms = self.inner.rooms.lock();
        let mut ids = HashSet::new();
        for room in rooms.values() {
            let handed = match &room.state.handoff {
                Some(Handoff { target: HandoffTarget::Terminal { session_id: Some(s), resumed: true, .. }, .. }) => Some(s),
                _ => None,
            };
            let seats = room.state.seats.iter().chain([&room.state.synthesizer]);
            for session in seats.filter_map(|seat| seat.session_id.as_ref()) {
                if Some(session) != handed {
                    ids.insert(session.clone());
                }
            }
        }
        ids
    }
}

/// The launch for `choice` at `room`'s gate, its prompt the brief, and the session it resumes when
/// the seat has one.
fn plan_launch(room: &RoomView, choice: &TerminalChoice) -> Result<(TerminalLaunch, Option<String>), String> {
    let state = &room.state;
    if state.status != RoomStatus::AtTheGate {
        return Err("Work starts only from the gate.".to_string());
    }
    let gate = state.gate.as_ref().ok_or_else(|| "Work starts only from the gate.".to_string())?;
    if chosen_plan(gate).is_none() {
        return Err(PICK_FIRST.to_string());
    }
    let seat_id = choice.seat_id.as_deref().unwrap_or(SYNTHESIZER_ID);
    let seat = state.seat(seat_id).ok_or_else(|| {
        format!("This room has no seat \"{}\".", seat_id.chars().take(40).collect::<String>())
    })?;
    if !takes_brief(seat.cli) {
        return Err(NO_LAUNCH_PROMPT.to_string());
    }
    let prompt = brief(room).ok_or_else(|| PICK_FIRST.to_string())?;
    // A saved session id is checked again before it becomes an argument
    let session = seat.session_id.clone().filter(|s| uuid::Uuid::parse_str(s).is_ok_and(|u| u.hyphenated().to_string() == *s));
    let launch = TerminalLaunch {
        folder: state.folder.clone(),
        cli: seat.cli,
        seat_id: seat.id.clone(),
        resume_args: Vec::new(),
        prompt,
        permission_mode: choice.permission_mode.unwrap_or(PermissionMode::Normal),
        name: format!("Handoff: {}", seat.name),
    };
    Ok((launch, session))
}
