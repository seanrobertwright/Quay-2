//! Codex, headless: `codex exec --json --sandbox read-only --ignore-user-config -`, and
//! `codex exec resume <session id>` after the seat's first run. The read-only sandbox is enforced
//! by the operating system. `--ignore-user-config` leaves out the operator's `config.toml`, with its
//! MCP servers, which cut a run's startup from 14 to 35 seconds to 5 to 9 in the research note and
//! keeps tools that could write outside the sandbox out of the seat. The prompt goes to standard
//! input (the trailing `-`), so no operator text is ever an argument. Codex reports tokens and no
//! dollars, so its seats are unpriced.

use serde::Deserialize;

use super::{CliAdapter, CliCommand, ParsedReply, RunInput, Usage};

/// Codex as a seat runs it.
pub const ADAPTER: CliAdapter = CliAdapter { id: "codex", display_name: "Codex", command, parse };

/// The command for one run of a Codex seat.
pub fn command(input: &RunInput) -> CliCommand {
    let args: Vec<String> = match input.resume {
        None => vec!["exec", "--json", "--sandbox", "read-only", "--ignore-user-config", "-"],
        // `exec resume` takes no `--sandbox`; the same mode is set through its config override
        Some(session) => vec![
            "exec",
            "resume",
            "--json",
            "--ignore-user-config",
            "-c",
            "sandbox_mode=\"read-only\"",
            session,
            "-",
        ],
    }
    .into_iter()
    .map(str::to_string)
    .collect();
    CliCommand { program: "codex", args, stdin: input.prompt.to_string() }
}

/// One line of the JSONL events `--json` prints, as far as Quay reads it.
#[derive(Deserialize)]
struct Event {
    #[serde(rename = "type")]
    kind: String,
    thread_id: Option<String>,
    item: Option<Item>,
    usage: Option<EventUsage>,
    /// An `error` event's message.
    message: Option<String>,
    /// A `turn.failed` event's error.
    error: Option<EventError>,
}

#[derive(Deserialize)]
struct EventError {
    message: String,
}

/// The longest part of an error Codex reports that a failed turn quotes.
const MAX_ERROR_CHARS: usize = 300;

#[derive(Deserialize)]
struct Item {
    #[serde(rename = "type")]
    kind: String,
    text: Option<String>,
}

/// `turn.completed`'s usage. Cached input is part of `input_tokens`, and reasoning is part of
/// `output_tokens`, so neither is added again.
#[derive(Deserialize)]
struct EventUsage {
    #[serde(default)]
    input_tokens: u64,
    #[serde(default)]
    output_tokens: u64,
}

/// Reads what a Codex run printed: the session from `thread.started`, the reply from the last
/// `agent_message`, and the tokens from `turn.completed`. Until `turn.completed` arrives there is
/// no reply, so output read part-way through a run doesn't parse. A run that printed nothing,
/// broken JSON, a failed turn, an empty reply or a session id that isn't a UUID fails, with the
/// reason.
pub fn parse(stdout: &[u8]) -> Result<ParsedReply, String> {
    let text = String::from_utf8_lossy(stdout);
    let mut session: Option<String> = None;
    let mut reply: Option<String> = None;
    let mut usage: Option<EventUsage> = None;
    let mut failure: Option<String> = None;
    if text.trim().is_empty() {
        return Err("Codex printed nothing.".to_string());
    }
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let event: Event = serde_json::from_str(line)
            .map_err(|e| format!("Codex's output couldn't be read as its JSON events: {e}"))?;
        match event.kind.as_str() {
            "thread.started" => session = session.or(event.thread_id),
            "item.completed" => {
                if let Some(Item { kind, text }) = event.item {
                    if kind == "agent_message" {
                        reply = text;
                    }
                }
            }
            "turn.completed" => usage = event.usage,
            // An `error` Codex recovers from, such as a reconnect, is followed by `turn.completed`
            "error" => failure = event.message.or(failure),
            "turn.failed" => failure = event.error.map(|e| e.message).or(failure),
            _ => {}
        }
    }
    let Some(usage) = usage else {
        return Err(match failure {
            Some(said) => format!("Codex reported an error: {}", said.trim().chars().take(MAX_ERROR_CHARS).collect::<String>()),
            None => "Codex's turn didn't complete.".to_string(),
        });
    };
    let session = session
        .as_deref()
        .and_then(|id| uuid::Uuid::parse_str(id).ok().filter(|uuid| uuid.hyphenated().to_string() == id))
        .ok_or_else(|| "Codex's reply carried no session id, or one that isn't one.".to_string())?;
    let reply = reply.unwrap_or_default();
    if reply.trim().is_empty() {
        return Err("Codex returned an empty reply.".to_string());
    }
    Ok(ParsedReply {
        text: reply,
        session_id: session.hyphenated().to_string(),
        usage: Usage { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens, cost_usd: None },
    })
}

#[cfg(test)]
#[path = "codex_tests.rs"]
mod tests;
