//! OpenCode, headless: `opencode run --format json --agent plan --pure`, with `-s <session id>`
//! after the seat's first run, and a per-launch `OPENCODE_CONFIG_CONTENT` override that denies the
//! shell and file edits. The `plan` agent denies edits only, so the override is what keeps the shell
//! out of a seat's hands. `--pure` leaves out the operator's OpenCode plugins: with one installed
//! that redefines the agents, `--agent plan` fell back to the default agent. The prompt goes to
//! standard input, so no operator text is ever an argument.
//!
//! `opencode run` never exited by itself after answering in testing: it went on to compact the
//! session and start a turn of its own. So the reply is the text of the step that ends in the first
//! `step_finish` with reason `stop`, and the run is killed as soon as that event has arrived, whether
//! its reply parsed or not.

use serde::Deserialize;

use super::{
    no_launch_files, quote_error, run_args, CliAdapter, CliCommand, Counted, Launch, ParsedReply, RunInput, Usage, UsageCounting,
};

/// OpenCode as a seat runs it.
///
/// Its tokens and dollars are the sum over the steps of the one run, so both are counted per run.
pub const ADAPTER: CliAdapter = CliAdapter {
    id: "opencode",
    display_name: "OpenCode",
    launch_files: no_launch_files,
    usage: UsageCounting { tokens: Counted::PerRun, dollars: Some(Counted::PerRun) },
    command,
    parse,
};

/// The per-launch config override, which OpenCode merges over the operator's own config. In
/// testing, the denied shell was left out of the model's tool list altogether.
pub const CONFIG: &str = r#"{"permission":{"bash":"deny","edit":"deny"}}"#;

/// How every OpenCode run is launched: with the override, without an inherited `PWD`, which
/// OpenCode takes as its folder over the one it was started in, and read only up to its first stop
/// or failure, then killed, since it never exits by itself.
pub const LAUNCH: Launch = Launch {
    env: &[("OPENCODE_CONFIG_CONTENT", CONFIG)],
    env_remove: &["PWD"],
    read_to_the_end: Some(read_to_the_end),
};

/// The command for one run of an OpenCode seat.
pub fn command(input: &RunInput) -> CliCommand {
    let fixed = ["run", "--format", "json", "--agent", "plan", "--pure"];
    let args = run_args(&fixed, "-s", input.resume);
    CliCommand { program: "opencode", args, stdin: input.prompt.to_string() }
}

/// One line `--format json` prints, as far as Quay reads it. Every other event type is skipped.
#[derive(Deserialize)]
#[serde(tag = "type")]
enum Event {
    #[serde(rename = "text")]
    Text { part: TextPart },
    #[serde(rename = "step_finish")]
    StepFinish {
        #[serde(rename = "sessionID")]
        session_id: String,
        part: StepFinish,
    },
    #[serde(rename = "error")]
    Error { error: ErrorBody },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct TextPart {
    #[serde(rename = "messageID")]
    message_id: String,
    #[serde(default)]
    text: String,
    /// Text OpenCode wrote itself, such as its "Continue" prompt, rather than the model.
    #[serde(default)]
    synthetic: bool,
}

#[derive(Deserialize)]
struct StepFinish {
    #[serde(rename = "messageID")]
    message_id: String,
    reason: String,
    tokens: Tokens,
    cost: f64,
}

#[derive(Deserialize)]
struct Tokens {
    input: u64,
    output: u64,
    #[serde(default)]
    reasoning: u64,
    #[serde(default)]
    cache: Cache,
}

#[derive(Deserialize, Default)]
struct Cache {
    #[serde(default)]
    read: u64,
    #[serde(default)]
    write: u64,
}

#[derive(Deserialize)]
struct ErrorBody {
    #[serde(default)]
    name: String,
    #[serde(default)]
    data: Option<ErrorData>,
}

#[derive(Deserialize)]
struct ErrorData {
    #[serde(default)]
    message: String,
}

/// The length of the part of an OpenCode session id after its `ses_` prefix, in every capture.
const SESSION_ID_CHARS: usize = 26;

/// `raw` when it has the form OpenCode gives a session id: `ses_` and 26 ASCII letters and digits.
/// The id becomes an argument on the seat's next run, so nothing else passes.
fn session_id(raw: &str) -> Result<String, String> {
    raw.strip_prefix("ses_")
        .filter(|rest| rest.len() == SESSION_ID_CHARS && rest.bytes().all(|b| b.is_ascii_alphanumeric()))
        .map(|_| raw.to_string())
        .ok_or_else(|| "OpenCode's reply carried a session id that isn't one.".to_string())
}

/// Reads what an OpenCode run printed: one JSON event per line, up to the first `step_finish` with
/// reason `stop`. The reply is the model's text in the step that stopped, the session id is that
/// event's, and the tokens and dollars are the sum over the steps up to it. Anything printed after
/// it is not read. Output with no such event yet, a line before it that isn't JSON, an error event,
/// an empty reply, a session id that isn't one or a cost that isn't a dollar figure fails, with the
/// reason.
pub fn parse(stdout: &[u8]) -> Result<ParsedReply, String> {
    if String::from_utf8_lossy(stdout).trim().is_empty() {
        return Err("OpenCode printed nothing.".to_string());
    }
    read(stdout).unwrap_or_else(|| Err("OpenCode's output ended before its reply did.".to_string()))
}

/// Whether the whole lines an OpenCode run has printed so far reach the point where `parse` stops
/// reading: the first `step_finish` with reason `stop`, an error event, or a line that isn't JSON.
/// From there what `parse` returns is final, a reply or a failure. A line still arriving is not
/// read, so a run partway through printing one is not read to the end.
pub fn read_to_the_end(stdout: &[u8]) -> bool {
    let whole_lines = stdout.iter().rposition(|&b| b == b'\n').map_or(&stdout[..0], |end| &stdout[..=end]);
    read(whole_lines).is_some()
}

/// What `parse` finds, or `None` when the output ends before the point where `parse` stops reading.
fn read(stdout: &[u8]) -> Option<Result<ParsedReply, String>> {
    let text = String::from_utf8_lossy(stdout);
    let mut texts: Vec<TextPart> = Vec::new();
    let mut usage = Usage { cost_usd: Some(0.0), ..Usage::default() };
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let event: Event = match serde_json::from_str(line) {
            Ok(event) => event,
            Err(e) => return Some(Err(format!("OpenCode's output couldn't be read as its JSON events: {e}"))),
        };
        match event {
            Event::Text { part } if !part.synthetic => texts.push(part),
            Event::Error { error } => {
                let said = error.data.map(|d| d.message).filter(|m| !m.trim().is_empty()).unwrap_or(error.name);
                return Some(Err(format!("OpenCode reported an error: {}", quote_error(&said))));
            }
            Event::StepFinish { session_id: session, part } => {
                if !part.cost.is_finite() || part.cost < 0.0 {
                    return Some(Err("OpenCode reported a cost that isn't a dollar figure.".to_string()));
                }
                let tokens = &part.tokens;
                usage.input_tokens += tokens.input + tokens.cache.read + tokens.cache.write;
                usage.output_tokens += tokens.output + tokens.reasoning;
                usage.cost_usd = usage.cost_usd.map(|c| c + part.cost);
                if part.reason == "stop" {
                    return Some(reply_at_stop(texts, &part.message_id, &session, usage));
                }
            }
            Event::Text { .. } | Event::Other => {}
        }
    }
    None
}

/// The reply in the step that stopped: the text of its message, with the stop's session id.
fn reply_at_stop(texts: Vec<TextPart>, message_id: &str, session: &str, usage: Usage) -> Result<ParsedReply, String> {
    let session_id = session_id(session)?;
    let reply: String =
        texts.into_iter().filter(|t| t.message_id == message_id).map(|t| t.text).collect::<Vec<_>>().join("\n\n");
    if reply.trim().is_empty() {
        return Err("OpenCode returned an empty reply.".to_string());
    }
    Ok(ParsedReply { text: reply, session_id, usage })
}

#[cfg(test)]
#[path = "opencode_tests.rs"]
mod tests;
