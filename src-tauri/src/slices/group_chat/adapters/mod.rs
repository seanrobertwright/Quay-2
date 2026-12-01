//! The CLI adapters: for each CLI a seat can run, its names, the command for a run and the parse
//! of what the run printed. The command and the parse are pure functions. Each CLI has one
//! `CliAdapter`, and `Cli::adapter` is the one place a CLI is matched to it.

use serde::{Deserialize, Serialize};

pub mod claude;
pub mod codex;

/// A CLI a seat can run on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Cli {
    Claude,
    Codex,
}

impl Cli {
    /// Every CLI a seat can run on.
    pub const ALL: [Cli; 2] = [Cli::Claude, Cli::Codex];

    /// What Quay knows about running a seat on this CLI.
    pub fn adapter(self) -> &'static CliAdapter {
        match self {
            Cli::Claude => &claude::ADAPTER,
            Cli::Codex => &codex::ADAPTER,
        }
    }

    /// The CLI the tab names `id`, if a seat can run on it.
    pub fn from_id(id: &str) -> Option<Cli> {
        Cli::ALL.into_iter().find(|cli| cli.adapter().id == id)
    }
}

/// One CLI a seat can run on: its names, the command for a run, and the parse of what it printed.
pub struct CliAdapter {
    /// The name the tab sends and a saved room stores: the `Cli` value as JSON.
    pub id: &'static str,
    /// The name a seat on this CLI is given.
    pub display_name: &'static str,
    pub command: fn(&RunInput) -> CliCommand,
    /// Reads what a run printed into its reply, or says why it has none.
    pub parse: fn(&[u8]) -> Result<ParsedReply, String>,
}

/// What a seat run is asked to do: answer `prompt`, in the session `resume` when it has one.
pub struct RunInput<'a> {
    pub prompt: &'a str,
    /// The seat's session id from its last run, already checked to be one.
    pub resume: Option<&'a str>,
}

/// How to start a run: a program and its argument list, never a shell string, and the prompt,
/// which goes to its standard input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliCommand {
    pub program: &'static str,
    pub args: Vec<String>,
    pub stdin: String,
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

/// The start of an error a CLI reported, trimmed and cut to `MAX_ERROR_CHARS`.
fn quote_error(said: &str) -> String {
    said.trim().chars().take(MAX_ERROR_CHARS).collect()
}

/// A CLI session id, if `id` is one: a hyphenated, lower-case UUID, the one form a seat resumes
/// with. Anything else is not one, so it never reaches a command line.
fn canonical_session_id(id: &str) -> Option<String> {
    uuid::Uuid::parse_str(id).ok().map(|uuid| uuid.hyphenated().to_string()).filter(|canonical| canonical == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_cli_has_one_adapter_named_as_the_cli_is_saved() {
        for cli in Cli::ALL {
            let saved = serde_json::to_value(cli).unwrap();
            assert_eq!(saved, serde_json::Value::from(cli.adapter().id));
            assert_eq!(Cli::from_id(cli.adapter().id), Some(cli));
        }
        assert_eq!(Cli::from_id("opencode"), None);
    }
}
