//! The CLI adapters: for each CLI a seat can run, its names, the command for a run and the parse
//! of what the run printed. The command and the parse are pure functions. Each CLI has one
//! `CliAdapter`, and `Cli::adapter` is the one place a CLI is matched to it.

use serde::{Deserialize, Serialize};

use super::codex_sandbox::WindowsSandbox;

pub mod antigravity;
pub mod claude;
pub mod codex;
pub mod opencode;
pub mod pig;

/// A CLI a seat can run on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Cli {
    Claude,
    Codex,
    Pig,
    #[serde(rename = "opencode")]
    OpenCode,
    Antigravity,
}

impl Cli {
    /// Every CLI a seat can run on.
    pub const ALL: [Cli; 5] = [Cli::Claude, Cli::Codex, Cli::Pig, Cli::OpenCode, Cli::Antigravity];

    /// What Quay knows about running a seat on this CLI.
    pub fn adapter(self) -> &'static CliAdapter {
        match self {
            Cli::Claude => &claude::ADAPTER,
            Cli::Codex => &codex::ADAPTER,
            Cli::Pig => &pig::ADAPTER,
            Cli::OpenCode => &opencode::ADAPTER,
            Cli::Antigravity => &antigravity::ADAPTER,
        }
    }

    /// What a run on this CLI needs besides its command.
    pub fn launch(self) -> Launch {
        match self {
            Cli::Claude | Cli::Codex | Cli::Pig | Cli::Antigravity => Launch::PLAIN,
            Cli::OpenCode => opencode::LAUNCH,
        }
    }

    /// The CLI the tab names `id`, if a seat can run on it.
    pub fn from_id(id: &str) -> Option<Cli> {
        Cli::ALL.into_iter().find(|cli| cli.adapter().id == id)
    }
}

/// One CLI a seat can run on: its names, the files a run needs, the command for a run, and the parse
/// of what it printed.
pub struct CliAdapter {
    /// The name the tab sends and a saved room stores: the `Cli` value as JSON.
    pub id: &'static str,
    /// The name a seat on this CLI is given.
    pub display_name: &'static str,
    /// The files a run needs written into `launch_dir`, the room's own folder, before it starts,
    /// some of them built from what `project`, the folder the run starts in, holds.
    pub launch_files: fn(launch_dir: &std::path::Path, project: &std::path::Path) -> Vec<LaunchFile>,
    pub command: fn(&RunInput) -> CliCommand,
    /// Reads what a run printed into its reply, or says why it has none.
    pub parse: fn(&[u8]) -> Result<ParsedReply, String>,
    /// How the usage `parse` reads is counted, as the CLI's captured output shows it.
    pub usage: UsageCounting,
    /// Whether a seat on this CLI is launched able to run shell commands that only read. Codex on
    /// Windows still runs none when the operator set up no sandbox mode: see `codex`.
    pub runs_commands: bool,
}

/// How a CLI counts a usage figure it reports for a run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Counted {
    /// What that run alone used.
    PerRun,
    /// The running total of the session the run resumed, this run included.
    SessionTotal,
}

/// How a CLI counts the tokens and the dollars it reports. A CLI that reports no dollars has none,
/// and its seats are unpriced. A run of a CLI that does, which used tokens but came to $0, is
/// unpriced too: see `spend`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UsageCounting {
    pub tokens: Counted,
    pub dollars: Option<Counted>,
}

/// What a seat run is asked to do: answer `prompt`, in the session `resume` when it has one.
pub struct RunInput<'a> {
    pub prompt: &'a str,
    /// The seat's session id from its last run, already checked to be one.
    pub resume: Option<&'a str>,
    /// The Windows sandbox mode the seat's room runs Codex seats under, if the operator has set
    /// one up for Codex. Only the Codex adapter reads it.
    pub windows_sandbox: Option<WindowsSandbox>,
    /// The room's own storage folder, where a run's launch files go. Never the project.
    pub launch_dir: &'a std::path::Path,
    /// The files written for the run before it starts, from its adapter's `launch_files`. A
    /// command that names one of them finds it here.
    pub launch_files: &'a [LaunchFile],
}

/// A file a run needs before it starts, such as its settings: where it goes and what it holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchFile {
    pub path: std::path::PathBuf,
    pub body: String,
}

/// The launch files of a CLI whose runs need none.
fn no_launch_files(_launch_dir: &std::path::Path, _project: &std::path::Path) -> Vec<LaunchFile> {
    Vec::new()
}

/// How to start a run: a program and its argument list, never a shell string, and what goes to its
/// standard input: the prompt, for a CLI that reads it there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliCommand {
    pub program: &'static str,
    pub args: Vec<String>,
    pub stdin: String,
}

/// What a run needs besides its command: environment variables to set and to remove, and, for a
/// CLI that never exits by itself, how to tell that what it has printed is all Quay reads.
#[derive(Debug, Clone, Copy)]
pub struct Launch {
    pub env: &'static [(&'static str, &'static str)],
    pub env_remove: &'static [&'static str],
    /// Environment variables built for a run from `project`, the folder it starts in, set after
    /// the fixed ones.
    pub project_env: fn(project: &std::path::Path) -> Vec<(&'static str, String)>,
    /// Whether what the run has printed so far is all Quay reads. Once it is, the parse is final,
    /// a reply or a failure, and the process tree is killed then and there. `None` for a CLI that
    /// exits by itself: Quay reads it until a parse succeeds or it exits, and a tree that answered
    /// is left a while to finish.
    pub read_to_the_end: Option<fn(&[u8]) -> bool>,
}

impl Launch {
    /// A run that needs nothing besides its command.
    pub const PLAIN: Launch = Launch { env: &[], env_remove: &[], project_env: no_project_env, read_to_the_end: None };
}

/// The project-built environment of a run that needs none.
fn no_project_env(_project: &std::path::Path) -> Vec<(&'static str, String)> {
    Vec::new()
}

/// What a run that answered printed, once parsed.
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedReply {
    pub text: String,
    /// The CLI session the run used, to resume on the seat's next run.
    pub session_id: String,
    pub usage: Usage,
}

/// The tokens a run used and, where the CLI prices it, what it cost.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cost_usd: Option<f64>,
}

/// The longest part of an error a CLI reports that a failed turn quotes.
const MAX_ERROR_CHARS: usize = 300;

/// The arguments for a run: `fixed`, then `resume_flag <session>` when the seat resumes a session.
fn run_args(fixed: &[&str], resume_flag: &str, resume: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = fixed.iter().map(|a| a.to_string()).collect();
    if let Some(session) = resume {
        args.push(resume_flag.to_string());
        args.push(session.to_string());
    }
    args
}

/// The error a CLI reported, trimmed and cut to the part a failed turn quotes.
fn quote_error(said: &str) -> String {
    said.trim().chars().take(MAX_ERROR_CHARS).collect()
}

/// `raw` when it is a UUID in canonical hyphenated lower-case form, or the reason `cli_name`'s
/// reply is refused. The id becomes an argument on the seat's next run, so nothing else passes.
fn canonical_session_id(raw: &str, cli_name: &str) -> Result<String, String> {
    uuid::Uuid::parse_str(raw)
        .ok()
        .map(|id| id.hyphenated().to_string())
        .filter(|id| id == raw)
        .ok_or_else(|| format!("{cli_name}'s reply carried a session id that isn't one."))
}

/// A run's input in the adapter tests: `prompt`, resuming `resume`, launched from a room folder.
#[cfg(test)]
fn test_input<'a>(prompt: &'a str, resume: Option<&'a str>) -> RunInput<'a> {
    RunInput { prompt, resume, windows_sandbox: None, launch_dir: std::path::Path::new("room"), launch_files: &[] }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_id_must_be_a_canonical_uuid() {
        let id = "0b9d4a52-6a1e-4c1f-9d55-3f0b8d7e2a10";
        assert_eq!(canonical_session_id(id, "PiG"), Ok(id.to_string()));
        let refused = Err("PiG's reply carried a session id that isn't one.".to_string());
        let upper = id.to_uppercase();
        let simple = id.replace('-', "");
        for bad in ["", "not-a-uuid", upper.as_str(), simple.as_str(), "--help"] {
            assert_eq!(canonical_session_id(bad, "PiG"), refused);
        }
    }

    #[test]
    fn a_quoted_error_is_trimmed_and_cut_short() {
        assert_eq!(quote_error("  boom \n"), "boom");
        assert_eq!(quote_error(&"x".repeat(1000)).chars().count(), MAX_ERROR_CHARS);
    }

    #[test]
    fn the_resume_flag_follows_the_fixed_arguments_only_on_a_resumed_run() {
        assert_eq!(run_args(&["-p"], "--resume", None), vec!["-p"]);
        assert_eq!(run_args(&["-p"], "--resume", Some("abc")), vec!["-p", "--resume", "abc"]);
    }

    #[test]
    fn each_cli_has_one_adapter_named_as_the_cli_is_saved() {
        for cli in Cli::ALL {
            let saved = serde_json::to_value(cli).unwrap();
            assert_eq!(saved, serde_json::Value::from(cli.adapter().id));
            assert_eq!(Cli::from_id(cli.adapter().id), Some(cli));
        }
        assert_eq!(Cli::from_id("gemini"), None);
    }
}
