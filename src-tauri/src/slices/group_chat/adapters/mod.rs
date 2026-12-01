//! The CLI adapters: for each CLI a seat can run, the command for a run and the parse of what the
//! run printed. Both are pure functions.

pub mod claude;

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
