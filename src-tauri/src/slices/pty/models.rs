use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunKind {
    Claude,
    Antigravity,
    Codex,
    Pi,
    Gemini,
    Grok,
    Aider,
    Kiro,
    Copilot,
    #[serde(rename = "opencode")]
    OpenCode,
    Pig,
    PowerShell,
    Command,
    Archon,
}

impl RunKind {
    pub fn is_agent(&self) -> bool {
        matches!(
            self,
            RunKind::Claude
                | RunKind::Antigravity
                | RunKind::Codex
                | RunKind::Pi
                | RunKind::Gemini
                | RunKind::Grok
                | RunKind::Aider
                | RunKind::Kiro
                | RunKind::Copilot
                | RunKind::OpenCode
                | RunKind::Pig
                | RunKind::Archon
        )
    }

    /// This CLI's level on the A2A bus, or `None` when its terminal is not a peer: a shell,
    /// a command, or Archon, which runs a workflow and has no prompt for a message to land
    /// in. Kept apart from `is_agent`, which also drives Machina's supervisor and terminal
    /// status. A terminal's level can drop below its CLI's; see `TerminalInfo::bus_level`.
    pub fn bus_level(&self) -> Option<BusLevel> {
        match self {
            RunKind::Claude | RunKind::Codex | RunKind::OpenCode | RunKind::Pig => {
                Some(BusLevel::FullPeer)
            }
            RunKind::Antigravity => Some(BusLevel::Responder),
            RunKind::Copilot
            | RunKind::Kiro
            | RunKind::Gemini
            | RunKind::Grok
            | RunKind::Pi
            | RunKind::Aider => Some(BusLevel::Listener),
            RunKind::PowerShell | RunKind::Command | RunKind::Archon => None,
        }
    }

    /// Whether a terminal of this CLI is a peer on the A2A bus, at any level.
    pub fn is_peer(&self) -> bool {
        self.bus_level().is_some()
    }

    /// Whether Quay sees a turn of this CLI end, so it can show the terminal Working when a
    /// message reaches it and Idle again after. Claude's event-bridge plugin reports a turn
    /// end, so does Codex's turn-end helper, which Codex runs through its `notify` setting,
    /// so do Antigravity's and Codex's OSC 7501 sequences (see `osc7501`), Quay reads OpenCode's
    /// from its OpenCode server (see `opencode_watch` and `opencode2_watch`), and Quay's PiG
    /// extension reports PiG's. The frontend's `TURN_END_RUN_KINDS` mirrors this.
    pub fn reports_turn_end(&self) -> bool {
        matches!(
            self,
            RunKind::Claude | RunKind::Codex | RunKind::Antigravity | RunKind::OpenCode | RunKind::Pig
        )
    }

    /// Whether a turn of this CLI is paired with the message it answers as it starts: at the start
    /// Claude's event-bridge plugin reports, at Antigravity's OSC 7501 `working`, when OpenCode's
    /// watcher sees its main session go busy, and at the start Quay's PiG extension reports. Codex's
    /// `working` doesn't say which prompt it works on, so `A2ARouter::turn_completed` pairs a Codex
    /// turn with its message when Codex's turn-end helper reports it.
    pub fn pairs_at_turn_start(&self) -> bool {
        matches!(self, RunKind::Claude | RunKind::Antigravity | RunKind::OpenCode | RunKind::Pig)
    }

    /// Whether the CLI starts its MCP servers, Quay's among them, at a launch's first prompt and not as it
    /// starts. Measured with Antigravity 1.5.16.
    pub fn connects_at_first_prompt(&self) -> bool {
        matches!(self, RunKind::Antigravity)
    }

    /// Whether this CLI prints its OSC 7501 turn reports only when its own variables ask for them,
    /// which the spawn then sets (see `osc7501`). Codex prints them unasked.
    pub fn takes_osc7501_vars(&self) -> bool {
        matches!(self, RunKind::Antigravity)
    }

    /// Whether this CLI reports through a plugin or extension that runs inside it and may
    /// not report at all: Claude Code's event-bridge plugin, or Quay's PiG extension. Quay
    /// gives such a terminal a silence window (see `PluginWatch`), and while it is silent the
    /// terminal counts as a listener (`TerminalInfo::plugin_silent`).
    pub fn reports_through_plugin(&self) -> bool {
        matches!(self, RunKind::Claude | RunKind::Pig)
    }

    /// The status a Starting terminal of this CLI moves to when its pane first prints, or
    /// `None` when its first output leaves the status alone. A Claude or PiG terminal waits
    /// for its plugin or extension instead; see `PluginWatch`. A listener shows Unknown,
    /// because Quay can't read whether it is working. Any other agent shows Idle.
    pub fn status_after_first_output(&self) -> Option<ClaudeStatus> {
        match self {
            _ if self.reports_through_plugin() => None,
            _ if self.bus_level() == Some(BusLevel::Listener) => Some(ClaudeStatus::Unknown),
            _ if self.is_agent() => Some(ClaudeStatus::Idle),
            _ => None,
        }
    }

    /// Whether this CLI never asks before a tool call, so Quay's Skip and Ask choice means
    /// nothing for it. Pi and PiG are such CLIs: their `--approve` trusts project-local files
    /// rather than skipping approvals, so Quay never passes it. The frontend's
    /// `NEVER_ASKS_RUN_KINDS` mirrors this.
    pub fn never_asks_before_tools(&self) -> bool {
        matches!(self, RunKind::Pi | RunKind::Pig)
    }

    /// The permission mode a terminal of this CLI runs in: the one asked for, or Skip when
    /// none was asked for or the CLI never asks before a tool call.
    pub fn permission_mode(&self, requested: Option<PermissionMode>) -> PermissionMode {
        match requested {
            Some(mode) if !self.never_asks_before_tools() => mode,
            _ => PermissionMode::Skip,
        }
    }

    /// Whether Quay connects this CLI to its MCP server at launch. `build_command` wires each
    /// such CLI its own way, and its tests check the two agree. Which tools a terminal has there
    /// is another matter (see `gets_bus_tools`).
    pub fn is_connected(&self) -> bool {
        matches!(self, RunKind::Claude | RunKind::Codex | RunKind::OpenCode | RunKind::Pig)
    }

    /// Whether a terminal of this CLI has the tools of Quay's MCP server besides the surface
    /// tools, as every full peer does. A silent plugin lowers a terminal's level
    /// (`TerminalInfo::bus_level`) and leaves it its tools. The server and the team briefing
    /// read this.
    pub fn gets_bus_tools(&self) -> bool {
        self.bus_level() == Some(BusLevel::FullPeer)
    }

    /// How this CLI takes a launch prompt on its command line, or `None` when it takes none.
    pub fn launch_prompt_form(&self) -> Option<LaunchPromptForm> {
        match self {
            RunKind::Claude | RunKind::Codex | RunKind::Pi | RunKind::Kiro | RunKind::Pig => {
                Some(LaunchPromptForm::Positional)
            }
            RunKind::OpenCode => Some(LaunchPromptForm::Flag("--prompt")),
            RunKind::Gemini | RunKind::Copilot => Some(LaunchPromptForm::Flag("-i")),
            RunKind::Antigravity
            | RunKind::Grok
            | RunKind::Aider
            | RunKind::PowerShell
            | RunKind::Command
            | RunKind::Archon => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            RunKind::Claude => "claude",
            RunKind::Antigravity => "antigravity",
            RunKind::Codex => "codex",
            RunKind::Pi => "pi",
            RunKind::Gemini => "gemini",
            RunKind::Grok => "grok",
            RunKind::Aider => "aider",
            RunKind::Kiro => "kiro",
            RunKind::Copilot => "copilot",
            RunKind::OpenCode => "opencode",
            RunKind::Pig => "pig",
            RunKind::PowerShell => "powershell",
            RunKind::Command => "command",
            RunKind::Archon => "archon",
        }
    }

    /// The CLI's name as a person reads it, as in a team briefing.
    pub fn display_name(&self) -> &'static str {
        match self {
            RunKind::Claude => "Claude",
            RunKind::Antigravity => "Antigravity",
            RunKind::Codex => "Codex",
            RunKind::Pi => "Pi",
            RunKind::Gemini => "Gemini",
            RunKind::Grok => "Grok",
            RunKind::Aider => "Aider",
            RunKind::Kiro => "Kiro",
            RunKind::Copilot => "Copilot",
            RunKind::OpenCode => "OpenCode",
            RunKind::Pig => "PiG",
            RunKind::PowerShell => "PowerShell",
            RunKind::Command => "Command",
            RunKind::Archon => "Archon",
        }
    }
}

/// How far a peer takes part in the A2A bus.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BusLevel {
    /// Sends messages, answers a waiting sender and shows whether it is working.
    FullPeer,
    /// Answers a waiting sender and shows whether it is working, but has no bus tools
    /// (`RunKind::gets_bus_tools`), so it can't start a conversation.
    Responder,
    /// Gets messages but can't answer them.
    Listener,
}

impl BusLevel {
    /// The level as `quay_list_agents` and the team briefing name it.
    pub fn as_str(&self) -> &'static str {
        match self {
            BusLevel::FullPeer => "full peer",
            BusLevel::Responder => "responder",
            BusLevel::Listener => "listener",
        }
    }
}

/// Where a CLI's launch prompt goes on its command line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchPromptForm {
    /// The prompt is a bare positional argument.
    Positional,
    /// The prompt follows this flag.
    Flag(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PermissionMode {
    Skip,
    Normal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClaudeStatus {
    Starting,
    Working,
    Waiting,
    Idle,
    Exited,
    Unknown,
}

impl ClaudeStatus {
    /// The status as serde writes it, as `quay_list_agents` and `quay_get_agent_status` print it.
    pub fn as_str(&self) -> &'static str {
        match self {
            ClaudeStatus::Starting => "starting",
            ClaudeStatus::Working => "working",
            ClaudeStatus::Waiting => "waiting",
            ClaudeStatus::Idle => "idle",
            ClaudeStatus::Exited => "exited",
            ClaudeStatus::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalInfo {
    pub id: String,
    pub name: String,
    pub project_path: String,
    pub run_kind: RunKind,
    pub permission_mode: PermissionMode,
    pub live_mode: PermissionMode,
    /// Written only through `set_claude_status`, which keeps `status_since` with it.
    pub claude_status: ClaudeStatus,
    /// When `claude_status` last changed, in epoch milliseconds: how long a terminal has been
    /// Ready or Waiting.
    #[serde(default)]
    pub status_since: i64,
    pub auto_approved_count: u32,
    pub exit_code: Option<i32>,
    #[serde(default)]
    pub task_title: Option<String>,
    #[serde(default)]
    pub current_tool: Option<String>,
    #[serde(default)]
    pub custom_name: bool,
    /// Extra CLI flags the terminal was launched with (model, resume, ...); reused on relaunch.
    #[serde(default)]
    pub custom_flags: Option<String>,
    /// The environment variables the terminal was opened with, without the workspace's; `None`
    /// when it had none of its own. A relaunch starts from them. They may hold secrets, so they
    /// are never sent to the frontend.
    #[serde(skip)]
    pub env_vars: Option<std::collections::HashMap<String, String>>,
    /// Command line for `Command` terminals; reused on relaunch.
    #[serde(default)]
    pub command_text: Option<String>,
    /// Structured arguments for `Archon` terminals; reused on relaunch.
    #[serde(default)]
    pub archon_launch: Option<ArchonWorkflowLaunch>,
    /// The Claude Code session a Claude terminal last reported through the event-bridge
    /// plugin; relaunch resumes it.
    #[serde(default)]
    pub claude_session_id: Option<String>,
    #[serde(default)]
    pub created_at: u64,
    /// Whether the pane shows the plugin hint: this launch's silence clock ran out
    /// before any event from the event-bridge plugin arrived.
    #[serde(default)]
    pub plugin_hint: bool,
    /// While the terminal's CLI shows its folder-trust question, the status the terminal would
    /// have without it; `None` otherwise. See `show_trust_question`.
    #[serde(skip)]
    pub status_under_trust_question: Option<ClaudeStatus>,
    /// The terminal link: the ticket and pull request this terminal belongs to. Saved with
    /// the terminal, so it survives a restart and a relaunch, and goes when the terminal closes.
    #[serde(default)]
    pub link: Option<TerminalLink>,
}

/// One of a terminal link's two slots. The frontend's `LinkSlotName` mirrors it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkSlotName {
    Ticket,
    PullRequest,
}

/// What set a terminal link slot, strongest first. The frontend's `LINK_SOURCES` mirrors it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LinkSource {
    Pin,
    Launch,
    Activity,
    Branch,
}

/// A ticket or pull request: its number, in `repo` (`owner/name`), or in the terminal's own
/// repository when `repo` is `None`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkRef {
    pub repo: Option<String>,
    pub number: u32,
}

impl LinkRef {
    /// Whether `other` names the same ticket or pull request: the same number, in the same
    /// repository, whose name's case doesn't count.
    pub fn is_same(&self, other: &LinkRef) -> bool {
        self.number == other.number
            && match (&self.repo, &other.repo) {
                (None, None) => true,
                (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
                _ => false,
            }
    }
}

/// One filled slot of a terminal link. The frontend's `LinkSlot` mirrors it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkSlot {
    /// The ticket or pull request the slot names, serialized inline as `repo` and `number`.
    #[serde(flatten)]
    pub target: LinkRef,
    pub source: LinkSource,
    pub pinned: bool,
    /// When the signal that set it arrived, in epoch ms.
    pub at: u64,
    /// A pull request's state as last seen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    /// The tickets a pull request closes, as last seen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closes: Option<Vec<u32>>,
}

/// A terminal link slot filled with a ticket or pull request it did not hold, as a saved link did it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlotLinked {
    /// The slot that was filled.
    pub slot: LinkSlotName,
    /// The ticket or pull request the slot now holds.
    pub target: LinkRef,
    /// What set the slot.
    pub source: LinkSource,
    /// Whether the terminal's run kind is `archon`.
    pub archon: bool,
}

/// Two or more refs tied at one strength for one slot, waiting for the operator to pick.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkCandidates {
    pub slot: LinkSlotName,
    pub source: LinkSource,
    pub options: Vec<LinkRef>,
    pub at: u64,
}

/// A terminal's ticket and pull request slots and any tie waiting on the operator. The
/// frontend resolves signals into it (`applyLinkSignal`); the backend keeps it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalLink {
    pub ticket: Option<LinkSlot>,
    pub pull_request: Option<LinkSlot>,
    #[serde(default)]
    pub candidates: Vec<LinkCandidates>,
}

/// Most refs a tie, or a pull request's closing tickets, may list.
const MAX_LINK_REFS: usize = 50;

impl TerminalLink {
    /// Checks a link the frontend sent: every number positive, every repository `owner/name`,
    /// at most one tie per slot, and each tie naming two to `MAX_LINK_REFS` refs.
    pub fn validate(&self) -> Result<(), String> {
        for slot in [&self.ticket, &self.pull_request].into_iter().flatten() {
            check_ref(&slot.target)?;
            if let Some(closes) = &slot.closes {
                if closes.len() > MAX_LINK_REFS || closes.contains(&0) {
                    return Err(format!(
                        "A pull request's closing tickets must be at most {} positive numbers",
                        MAX_LINK_REFS
                    ));
                }
            }
        }
        if self.candidates.len() > 2
            || (self.candidates.len() == 2 && self.candidates[0].slot == self.candidates[1].slot)
        {
            return Err("A terminal link holds at most one tie per slot".to_string());
        }
        for tie in &self.candidates {
            if tie.options.len() < 2 || tie.options.len() > MAX_LINK_REFS {
                return Err(format!("A tie names two to {} refs", MAX_LINK_REFS));
            }
            for option in &tie.options {
                check_ref(option)?;
            }
        }
        Ok(())
    }
}

/// Whether `link_ref`'s repository is `owner/name` (or absent) and its number is positive.
fn check_ref(link_ref: &LinkRef) -> Result<(), String> {
    if link_ref.number == 0 {
        return Err("A ticket or pull request number must be positive".to_string());
    }
    if let Some(repo) = link_ref.repo.as_deref()
        && !is_repo_name(repo)
    {
        return Err(format!("Not a repository (owner/name): {}", repo));
    }
    Ok(())
}

/// Whether `repo` is `owner/name`: two parts of letters, digits, `-`, `_` and `.`.
pub fn is_repo_name(repo: &str) -> bool {
    let valid_part = |p: &str| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    repo.split_once('/').is_some_and(|(owner, name)| valid_part(owner) && valid_part(name))
}

impl TerminalInfo {
    /// Sets the terminal's status, and moves `status_since` to now when the status changed.
    /// Returns whether it changed. While its CLI shows its folder-trust question, the terminal
    /// stays Waiting and `status` is kept for when the question goes, unless it is Exited,
    /// which ends the question.
    pub fn set_claude_status(&mut self, status: ClaudeStatus) -> bool {
        if let Some(under) = self.status_under_trust_question.as_mut() {
            if status != ClaudeStatus::Exited {
                *under = status;
                return false;
            }
            self.status_under_trust_question = None;
        }
        if self.claude_status == status {
            return false;
        }
        self.claude_status = status;
        self.status_since = crate::dates::now_ms();
        true
    }

    /// The terminal's status as it would be without its CLI's folder-trust question: the status
    /// kept under the question while it shows, and otherwise the status it shows.
    pub fn status_without_trust_question(&self) -> ClaudeStatus {
        self.status_under_trust_question.clone().unwrap_or_else(|| self.claude_status.clone())
    }

    /// Shows whether the terminal's CLI shows its folder-trust question: Waiting while it does,
    /// and once it goes, the status set meanwhile or the one from before it. An Exited terminal
    /// shows no question. Returns whether the status changed.
    pub fn show_trust_question(&mut self, shown: bool) -> bool {
        match (shown, self.status_under_trust_question.is_some()) {
            (true, false) if self.claude_status != ClaudeStatus::Exited => {
                let under = self.claude_status.clone();
                let moved = self.set_claude_status(ClaudeStatus::Waiting);
                self.status_under_trust_question = Some(under);
                moved
            }
            (false, true) => {
                let under = self.status_under_trust_question.take().unwrap_or(ClaudeStatus::Unknown);
                self.set_claude_status(under)
            }
            _ => false,
        }
    }

    /// The terminal's level on the A2A bus now, or `None` when it is not a peer. It is its
    /// CLI's level, except that a Claude or PiG terminal shown as Unknown is a listener: Quay
    /// hasn't heard from its event-bridge plugin or PiG extension, so it can't see the turn
    /// end.
    pub fn bus_level(&self) -> Option<BusLevel> {
        if self.plugin_silent() {
            return Some(BusLevel::Listener);
        }
        self.run_kind.bus_level()
    }

    /// Whether this is a Claude or PiG terminal that counts as a listener only because Quay
    /// hasn't heard from its event-bridge plugin or PiG extension. The frontend's
    /// `isPluginSilent` mirrors this.
    pub fn plugin_silent(&self) -> bool {
        self.run_kind.reports_through_plugin() && self.claude_status == ClaudeStatus::Unknown
    }

    /// Whether a message reaching this terminal shows it Working: only when Quay will also
    /// see that turn end and show it Idle again. A terminal that is `plugin_silent` doesn't.
    pub fn shows_working_on_delivery(&self) -> bool {
        self.run_kind.reports_turn_end() && self.claude_status != ClaudeStatus::Unknown
    }

    /// Whether a message to this terminal waits in its queue: Quay will see its turn end
    /// (`shows_working_on_delivery`), and it is starting up, in a turn, or waiting on a
    /// permission prompt.
    pub fn holds_deliveries(&self) -> bool {
        self.shows_working_on_delivery()
            && matches!(
                self.claude_status,
                ClaudeStatus::Starting | ClaudeStatus::Working | ClaudeStatus::Waiting
            )
    }
}

/// A terminal's status after Quay's plugin rules moved it, sent as `terminal-status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalStatusPayload {
    pub terminal_id: String,
    pub claude_status: ClaudeStatus,
    /// When `claude_status` last changed, in epoch milliseconds.
    pub status_since: i64,
    pub plugin_hint: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArchonWorkflowInput {
    pub key: String,
    pub value: String,
}

/// Structured arguments for launching `archon workflow run` directly without a shell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArchonWorkflowLaunch {
    pub workflow: String,
    /// The folder the run starts from, else the terminal's `project_path`. The run's Archon
    /// project is the one registered at the main checkout of this folder's repository.
    #[serde(default)]
    pub cwd: Option<String>,
    /// Whether the run works in that folder instead of a worktree Archon cuts. Archon runs in
    /// place only in the project's registered checkout, so a linked worktree is refused.
    #[serde(default)]
    pub no_worktree: bool,
    #[serde(default)]
    pub inputs: Vec<ArchonWorkflowInput>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
    /// The Archon project and place the run starts in, which `spawn` looks up from `cwd` and
    /// `no_worktree` each time the terminal starts. Never read from or sent to the webview.
    #[serde(skip)]
    pub target: Option<crate::slices::archon::run_target::RunTarget>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SpawnTerminalRequest {
    pub id: Option<String>,
    pub name: Option<String>,
    pub project_path: String,
    pub run_kind: RunKind,
    pub permission_mode: Option<PermissionMode>,
    pub command_text: Option<String>,
    #[serde(default)]
    pub archon_launch: Option<ArchonWorkflowLaunch>,
    pub rows: Option<u16>,
    pub cols: Option<u16>,
    #[serde(default)]
    pub env_vars: Option<std::collections::HashMap<String, String>>,
    #[serde(default)]
    pub custom_flags: Option<String>,
    /// The launch prompt, passed to the CLI as one argument and never stored, so a
    /// relaunch does not resend it.
    #[serde(default)]
    pub initial_prompt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalOutputPayload {
    pub terminal_id: String,
    pub data: String,
    pub last_seq: u64,
    /// The running PTY's size, which `data` was laid out for. A pane that mounts hidden has
    /// no layout to fit, so it takes this size before replaying. None for an exited terminal.
    pub rows: Option<u16>,
    pub cols: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedTerminalSession {
    pub id: String,
    pub name: String,
    pub project_path: String,
    pub run_kind: RunKind,
    pub permission_mode: PermissionMode,
    #[serde(default)]
    pub task_title: Option<String>,
    #[serde(default)]
    pub custom_name: bool,
    #[serde(default)]
    pub auto_approved_count: u32,
    #[serde(default)]
    pub command_text: Option<String>,
    #[serde(default)]
    pub archon_launch: Option<ArchonWorkflowLaunch>,
    #[serde(default)]
    pub custom_flags: Option<String>,
    /// The terminal's own environment variables (see `TerminalInfo::env_vars`).
    #[serde(default)]
    pub env_vars: Option<std::collections::HashMap<String, String>>,
    #[serde(default)]
    pub claude_session_id: Option<String>,
    #[serde(default)]
    pub last_updated: u64,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub link: Option<TerminalLink>,
}

/// A running terminal named after its id, for tests that need one without a PTY.
#[cfg(test)]
pub fn test_terminal(id: &str, run_kind: RunKind, claude_status: ClaudeStatus) -> TerminalInfo {
    TerminalInfo {
        id: id.to_string(),
        name: id.to_string(),
        project_path: "E:\\Projects\\Test".to_string(),
        run_kind,
        permission_mode: PermissionMode::Skip,
        live_mode: PermissionMode::Skip,
        claude_status,
        status_since: 0,
        auto_approved_count: 0,
        exit_code: None,
        task_title: None,
        current_tool: None,
        custom_name: false,
        custom_flags: None,
        env_vars: None,
        command_text: None,
        archon_launch: None,
        claude_session_id: None,
        created_at: 0,
        plugin_hint: false,
        status_under_trust_question: None,
        link: None,
    }
}

/// Every run kind, for tests that check a rule across all of them.
#[cfg(test)]
pub const ALL_RUN_KINDS: [RunKind; 14] = [
    RunKind::Claude,
    RunKind::Antigravity,
    RunKind::Codex,
    RunKind::Pi,
    RunKind::Gemini,
    RunKind::Grok,
    RunKind::Aider,
    RunKind::Kiro,
    RunKind::Copilot,
    RunKind::OpenCode,
    RunKind::Pig,
    RunKind::PowerShell,
    RunKind::Command,
    RunKind::Archon,
];

#[cfg(test)]
mod tests {
    use super::*;

    fn terminal(run_kind: RunKind, claude_status: ClaudeStatus) -> TerminalInfo {
        test_terminal("term-level", run_kind, claude_status)
    }

    #[test]
    fn a_status_change_moves_status_since_to_now_and_reports_it() {
        let mut info = terminal(RunKind::Claude, ClaudeStatus::Starting);
        let before = crate::dates::now_ms();

        assert!(info.set_claude_status(ClaudeStatus::Idle));

        assert_eq!(info.claude_status, ClaudeStatus::Idle);
        assert!(info.status_since >= before, "{} < {}", info.status_since, before);
    }

    #[test]
    fn writing_the_same_status_again_keeps_status_since() {
        let mut info = terminal(RunKind::Claude, ClaudeStatus::Idle);
        info.status_since = 42;

        assert!(!info.set_claude_status(ClaudeStatus::Idle));

        assert_eq!(info.status_since, 42);
    }

    /// `status_since` is only right while every write of `claude_status` goes through
    /// `set_claude_status`, so a plain assignment anywhere else in the crate fails this test.
    #[test]
    fn claude_status_is_written_only_through_its_setter() {
        fn rust_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    rust_files(&path, out);
                } else if path.extension().is_some_and(|ext| ext == "rs") {
                    out.push(path);
                }
            }
        }
        let mut files = Vec::new();
        rust_files(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
        // Built at run time, so this test's own source holds neither
        let assignment = [".claude_status", " = "].concat();
        let setter_body = ["self", &assignment, "status;"].concat();
        let offenders: Vec<String> = files
            .iter()
            .flat_map(|path| {
                let text = std::fs::read_to_string(path).unwrap();
                text.lines()
                    .enumerate()
                    .filter(|(_, line)| line.contains(&assignment) && line.trim() != setter_body)
                    .map(|(i, line)| format!("{}:{}: {}", path.display(), i + 1, line.trim()))
                    .collect::<Vec<_>>()
            })
            .collect();
        assert!(offenders.is_empty(), "write claude_status with set_claude_status:\n{}", offenders.join("\n"));
    }

    fn kinds_at(level: Option<BusLevel>) -> Vec<RunKind> {
        ALL_RUN_KINDS
            .into_iter()
            .filter(|kind| kind.bus_level() == level)
            .collect()
    }

    #[test]
    fn claude_status_as_str_is_its_serde_form() {
        for status in [
            ClaudeStatus::Starting,
            ClaudeStatus::Working,
            ClaudeStatus::Waiting,
            ClaudeStatus::Idle,
            ClaudeStatus::Exited,
            ClaudeStatus::Unknown,
        ] {
            assert_eq!(serde_json::to_value(&status).unwrap(), status.as_str());
        }
    }

    #[test]
    fn claude_codex_opencode_and_pig_are_full_peers() {
        assert_eq!(
            kinds_at(Some(BusLevel::FullPeer)),
            [RunKind::Claude, RunKind::Codex, RunKind::OpenCode, RunKind::Pig]
        );
    }

    #[test]
    fn antigravity_is_the_only_responder() {
        assert_eq!(kinds_at(Some(BusLevel::Responder)), [RunKind::Antigravity]);
    }

    #[test]
    fn copilot_kiro_gemini_grok_pi_and_aider_are_listeners() {
        assert_eq!(
            kinds_at(Some(BusLevel::Listener)),
            [
                RunKind::Pi,
                RunKind::Gemini,
                RunKind::Grok,
                RunKind::Aider,
                RunKind::Kiro,
                RunKind::Copilot,
            ]
        );
    }

    #[test]
    fn pig_is_an_agent_named_pig_that_takes_a_positional_launch_prompt() {
        assert!(RunKind::Pig.is_agent());
        assert_eq!(RunKind::Pig.as_str(), "pig");
        assert_eq!(RunKind::Pig.display_name(), "PiG");
        assert_eq!(serde_json::to_value(RunKind::Pig).unwrap(), "pig");
        assert_eq!(RunKind::Pig.launch_prompt_form(), Some(LaunchPromptForm::Positional));
    }

    #[test]
    fn shells_and_archon_are_not_peers_though_archon_is_an_agent() {
        assert_eq!(
            kinds_at(None),
            [RunKind::PowerShell, RunKind::Command, RunKind::Archon]
        );
        assert!(RunKind::Archon.is_agent());
        assert!(!RunKind::Archon.is_peer());
    }

    #[test]
    fn only_full_peers_get_the_bus_tools() {
        let kinds: Vec<RunKind> = ALL_RUN_KINDS
            .into_iter()
            .filter(|kind| kind.gets_bus_tools())
            .collect();
        assert_eq!(kinds, [RunKind::Claude, RunKind::Codex, RunKind::OpenCode, RunKind::Pig]);
    }

    #[test]
    fn an_unknown_claude_terminal_is_a_listener_and_any_other_status_a_full_peer() {
        assert_eq!(
            terminal(RunKind::Claude, ClaudeStatus::Unknown).bus_level(),
            Some(BusLevel::Listener)
        );
        for status in [
            ClaudeStatus::Starting,
            ClaudeStatus::Working,
            ClaudeStatus::Waiting,
            ClaudeStatus::Idle,
            ClaudeStatus::Exited,
        ] {
            assert_eq!(
                terminal(RunKind::Claude, status.clone()).bus_level(),
                Some(BusLevel::FullPeer),
                "{:?}",
                status
            );
        }
    }

    #[test]
    fn a_silent_pig_terminal_is_a_listener_and_any_other_status_a_full_peer() {
        let silent = terminal(RunKind::Pig, ClaudeStatus::Unknown);
        assert!(silent.plugin_silent());
        assert_eq!(silent.bus_level(), Some(BusLevel::Listener));
        assert!(!silent.shows_working_on_delivery());
        assert!(!silent.holds_deliveries());
        for status in [ClaudeStatus::Starting, ClaudeStatus::Working, ClaudeStatus::Idle] {
            let reporting = terminal(RunKind::Pig, status.clone());
            assert!(!reporting.plugin_silent(), "{:?}", status);
            assert_eq!(reporting.bus_level(), Some(BusLevel::FullPeer), "{:?}", status);
        }
    }

    #[test]
    fn only_claude_and_pig_fall_to_listener_when_unknown() {
        let kinds: Vec<RunKind> = ALL_RUN_KINDS
            .into_iter()
            .filter(|kind| terminal(*kind, ClaudeStatus::Unknown).plugin_silent())
            .collect();
        assert_eq!(kinds, [RunKind::Claude, RunKind::Pig]);
        assert_eq!(
            terminal(RunKind::Codex, ClaudeStatus::Unknown).bus_level(),
            Some(BusLevel::FullPeer)
        );
        assert_eq!(terminal(RunKind::PowerShell, ClaudeStatus::Unknown).bus_level(), None);
    }

    #[test]
    fn only_claude_codex_antigravity_opencode_and_pig_report_a_turn_end() {
        let kinds: Vec<RunKind> = ALL_RUN_KINDS
            .into_iter()
            .filter(|kind| kind.reports_turn_end())
            .collect();
        assert_eq!(
            kinds,
            [RunKind::Claude, RunKind::Antigravity, RunKind::Codex, RunKind::OpenCode, RunKind::Pig]
        );
    }

    #[test]
    fn only_claude_antigravity_opencode_and_pig_pair_a_turn_as_it_starts() {
        let kinds: Vec<RunKind> = ALL_RUN_KINDS
            .into_iter()
            .filter(|kind| kind.pairs_at_turn_start())
            .collect();
        assert_eq!(kinds, [RunKind::Claude, RunKind::Antigravity, RunKind::OpenCode, RunKind::Pig]);
    }

    #[test]
    fn only_antigravity_takes_osc7501_variables() {
        let kinds: Vec<RunKind> = ALL_RUN_KINDS
            .into_iter()
            .filter(|kind| kind.takes_osc7501_vars())
            .collect();
        assert_eq!(kinds, [RunKind::Antigravity]);
    }

    #[test]
    fn only_claude_codex_opencode_and_pig_are_connected_at_launch() {
        let kinds: Vec<RunKind> = ALL_RUN_KINDS
            .into_iter()
            .filter(|kind| kind.is_connected())
            .collect();
        assert_eq!(kinds, [RunKind::Claude, RunKind::Codex, RunKind::OpenCode, RunKind::Pig]);
    }

    #[test]
    fn a_terminal_shows_working_on_delivery_only_when_quay_will_see_the_turn_end() {
        assert!(terminal(RunKind::Claude, ClaudeStatus::Idle).shows_working_on_delivery());
        assert!(!terminal(RunKind::Claude, ClaudeStatus::Unknown).shows_working_on_delivery());
        assert!(terminal(RunKind::Codex, ClaudeStatus::Idle).shows_working_on_delivery());
        assert!(terminal(RunKind::Antigravity, ClaudeStatus::Idle).shows_working_on_delivery());
        assert!(terminal(RunKind::OpenCode, ClaudeStatus::Idle).shows_working_on_delivery());
        assert!(!terminal(RunKind::OpenCode, ClaudeStatus::Unknown).shows_working_on_delivery());
        assert!(terminal(RunKind::Pig, ClaudeStatus::Idle).shows_working_on_delivery());
        assert!(!terminal(RunKind::Gemini, ClaudeStatus::Unknown).shows_working_on_delivery());
    }

    #[test]
    fn first_output_leaves_claude_and_pig_to_their_plugin_and_shows_listeners_unknown() {
        assert_eq!(RunKind::Claude.status_after_first_output(), None);
        assert_eq!(RunKind::Pig.status_after_first_output(), None);
        for kind in [RunKind::Codex, RunKind::OpenCode, RunKind::Antigravity, RunKind::Archon] {
            assert_eq!(kind.status_after_first_output(), Some(ClaudeStatus::Idle), "{:?}", kind);
        }
        for kind in kinds_at(Some(BusLevel::Listener)) {
            assert_eq!(kind.status_after_first_output(), Some(ClaudeStatus::Unknown), "{:?}", kind);
        }
        for kind in [RunKind::PowerShell, RunKind::Command] {
            assert_eq!(kind.status_after_first_output(), None, "{:?}", kind);
        }
    }

    #[test]
    fn turn_end_run_kinds_match_the_frontend() {
        let backend: Vec<String> = ALL_RUN_KINDS
            .iter()
            .filter(|kind| kind.reports_turn_end())
            .map(|kind| kind.as_str().to_string())
            .collect();
        assert_eq!(frontend_run_kinds("TURN_END_RUN_KINDS"), backend);
    }

    #[test]
    fn a_cli_that_never_asks_runs_as_skip_whatever_was_asked() {
        for kind in [RunKind::Pi, RunKind::Pig] {
            for requested in [None, Some(PermissionMode::Skip), Some(PermissionMode::Normal)] {
                assert_eq!(kind.permission_mode(requested), PermissionMode::Skip, "{:?} {:?}", kind, requested);
            }
        }
        assert_eq!(RunKind::Claude.permission_mode(Some(PermissionMode::Normal)), PermissionMode::Normal);
        assert_eq!(RunKind::Claude.permission_mode(None), PermissionMode::Skip);
    }

    #[test]
    fn never_asks_run_kinds_match_the_frontend() {
        let backend: Vec<String> = ALL_RUN_KINDS
            .iter()
            .filter(|kind| kind.never_asks_before_tools())
            .map(|kind| kind.as_str().to_string())
            .collect();
        assert_eq!(backend, ["pi", "pig"]);
        assert_eq!(frontend_run_kinds("NEVER_ASKS_RUN_KINDS"), backend);
    }

    #[test]
    fn only_a_reporting_claude_codex_antigravity_opencode_or_pig_terminal_mid_turn_holds_deliveries() {
        let holders = [RunKind::Claude, RunKind::Codex, RunKind::Antigravity, RunKind::OpenCode, RunKind::Pig];
        for kind in holders {
            for status in [ClaudeStatus::Starting, ClaudeStatus::Working, ClaudeStatus::Waiting] {
                assert!(terminal(kind, status.clone()).holds_deliveries(), "{:?} {:?}", kind, status);
            }
            for status in [ClaudeStatus::Idle, ClaudeStatus::Exited, ClaudeStatus::Unknown] {
                assert!(!terminal(kind, status.clone()).holds_deliveries(), "{:?} {:?}", kind, status);
            }
        }
        for kind in ALL_RUN_KINDS.into_iter().filter(|kind| !holders.contains(kind)) {
            assert!(!terminal(kind, ClaudeStatus::Working).holds_deliveries(), "{:?}", kind);
        }
    }

    /// The run kinds the frontend's `const_name` list holds, read from `types.ts`.
    fn frontend_run_kinds(const_name: &str) -> Vec<String> {
        let source_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../src/slices/terminal/types.ts");
        let source = std::fs::read_to_string(&source_path).unwrap();
        let prefix = format!("export const {} = [", const_name);
        source
            .lines()
            .find_map(|line| line.trim().strip_prefix(prefix.as_str()))
            .unwrap_or_else(|| panic!("types.ts declares {} on one line", const_name))
            .split(']')
            .next()
            .unwrap()
            .split(',')
            .map(|item| item.trim().trim_matches('"').to_string())
            .filter(|item| !item.is_empty())
            .collect()
    }

    #[test]
    fn plugin_run_kinds_match_the_frontend() {
        let backend: Vec<String> = ALL_RUN_KINDS
            .iter()
            .filter(|kind| kind.reports_through_plugin())
            .map(|kind| kind.as_str().to_string())
            .collect();
        assert_eq!(backend, ["claude", "pig"]);
        assert_eq!(frontend_run_kinds("PLUGIN_RUN_KINDS"), backend);
    }

    #[test]
    fn bus_levels_match_the_frontend() {
        for (const_name, level) in [
            ("FULL_PEER_RUN_KINDS", BusLevel::FullPeer),
            ("RESPONDER_RUN_KINDS", BusLevel::Responder),
            ("LISTENER_RUN_KINDS", BusLevel::Listener),
        ] {
            let backend: Vec<String> = kinds_at(Some(level))
                .iter()
                .map(|kind| kind.as_str().to_string())
                .collect();
            assert_eq!(frontend_run_kinds(const_name), backend, "{}", const_name);
        }
    }
}
