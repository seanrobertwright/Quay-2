//! PiG, headless: `pig -p --mode json --tools read,grep,find,ls --no-mcp`, with
//! `--session-id <session id>` after the seat's first run. PiG has no plan mode and no sandbox: the
//! tool list, which leaves out the write, edit and shell tools, and `--no-mcp`, which connects no
//! MCP server, are all that keep a run read-only, so the working-tree check is what enforces it. The
//! prompt goes to standard input, so no operator text is ever an argument.

use serde::Deserialize;

use super::{CliAdapter, CliCommand, ParsedReply, RunInput, Usage};

/// PiG as a seat runs it.
pub const ADAPTER: CliAdapter = CliAdapter { id: "pig", display_name: "PiG", command, parse };

/// The command for one run of a PiG seat.
pub fn command(input: &RunInput) -> CliCommand {
    let mut args: Vec<String> = ["-p", "--mode", "json", "--tools", "read,grep,find,ls", "--no-mcp"]
        .iter()
        .map(|a| a.to_string())
        .collect();
    if let Some(session) = input.resume {
        args.push("--session-id".to_string());
        args.push(session.to_string());
    }
    CliCommand { program: "pig", args, stdin: input.prompt.to_string() }
}

/// One line `--mode json` prints, as far as Quay reads it. Every other event type is skipped.
#[derive(Deserialize)]
#[serde(tag = "type")]
enum Event {
    #[serde(rename = "session")]
    Session { id: String },
    #[serde(rename = "agent_end")]
    AgentEnd { messages: Vec<Message> },
    #[serde(other)]
    Other,
}

/// A message in `agent_end`: the run's user and assistant messages, and on a first run the system
/// prompt. Only the assistant's are read.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    role: String,
    #[serde(default)]
    content: serde_json::Value,
    usage: Option<MessageUsage>,
    stop_reason: Option<String>,
    error_message: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MessageUsage {
    #[serde(default)]
    input: u64,
    #[serde(default)]
    output: u64,
    #[serde(default)]
    cache_read: u64,
    #[serde(default)]
    cache_write: u64,
    cost: Option<MessageCost>,
}

#[derive(Deserialize)]
struct MessageCost {
    total: f64,
}

/// One part of an assistant message's content; only text parts make up the reply.
#[derive(Deserialize)]
struct Part {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    text: String,
}

/// The longest part of an error PiG reports that a failed turn quotes.
const MAX_ERROR_CHARS: usize = 300;

/// Reads what a PiG run printed: one JSON event per line, the session id from the `session` event
/// and the reply from `agent_end`. Output with no `agent_end` yet, a line that isn't JSON, an error,
/// an empty reply, a session id that isn't a UUID or a cost that isn't a dollar figure fails, with
/// the reason. The tokens and dollars are the sum over the run's assistant messages.
pub fn parse(stdout: &[u8]) -> Result<ParsedReply, String> {
    let text = String::from_utf8_lossy(stdout);
    if text.trim().is_empty() {
        return Err("PiG printed nothing.".to_string());
    }
    let mut session_id = None;
    let mut messages = None;
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let event: Event = serde_json::from_str(line)
            .map_err(|e| format!("PiG's output couldn't be read as its JSON events: {e}"))?;
        match event {
            Event::Session { id } => session_id = Some(id),
            Event::AgentEnd { messages: all } => messages = Some(all),
            Event::Other => {}
        }
    }
    let messages = messages.ok_or_else(|| "PiG's output ended before its reply did.".to_string())?;
    let session_id = session_id.ok_or_else(|| "PiG's output carried no session id.".to_string())?;
    let assistant: Vec<&Message> = messages.iter().filter(|m| m.role == "assistant").collect();
    let last = assistant.last().ok_or_else(|| "PiG returned an empty reply.".to_string())?;
    if matches!(last.stop_reason.as_deref(), Some("error" | "aborted")) {
        let said: String = last.error_message.as_deref().unwrap_or("").trim().chars().take(MAX_ERROR_CHARS).collect();
        return Err(format!("PiG reported an error: {said}"));
    }
    let session = uuid::Uuid::parse_str(&session_id)
        .ok()
        .filter(|id| id.hyphenated().to_string() == session_id)
        .ok_or_else(|| "PiG's reply carried a session id that isn't one.".to_string())?;
    let parts: Vec<Part> = serde_json::from_value(last.content.clone())
        .map_err(|e| format!("PiG's reply couldn't be read: {e}"))?;
    let reply: String = parts.into_iter().filter(|p| p.kind == "text").map(|p| p.text).collect();
    if reply.trim().is_empty() {
        return Err("PiG returned an empty reply.".to_string());
    }
    let mut usage = Usage::default();
    for counted in assistant.iter().filter_map(|m| m.usage.as_ref()) {
        usage.input_tokens += counted.input + counted.cache_read + counted.cache_write;
        usage.output_tokens += counted.output;
        if let Some(cost) = &counted.cost {
            if !cost.total.is_finite() || cost.total < 0.0 {
                return Err("PiG reported a cost that isn't a dollar figure.".to_string());
            }
            usage.cost_usd = Some(usage.cost_usd.unwrap_or(0.0) + cost.total);
        }
    }
    Ok(ParsedReply { text: reply, session_id: session.hyphenated().to_string(), usage })
}

#[cfg(test)]
#[path = "pig_tests.rs"]
mod tests;
