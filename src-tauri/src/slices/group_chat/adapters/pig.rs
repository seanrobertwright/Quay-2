//! PiG, headless: `pig -p --mode json --tools read,grep,find,ls --no-mcp --no-approve`, with
//! `--session <session id>` after the seat's first run, which fails when the session is gone where
//! `--session-id` would start a new one under the same id. PiG has no plan mode and no sandbox: the
//! tool list, which leaves out the write, edit and shell tools, and `--no-mcp`, which connects no
//! MCP server, are all that keep a run read-only, so the working-tree check is what enforces it.
//! `--no-approve` leaves out the project's own PiG files for the run (its `.pig/` settings, MCP
//! servers, extensions, skills, prompts and system prompt): in testing, a `.pig/APPEND_SYSTEM.md`
//! that `--approve` loaded was left out, while the project's `AGENTS.md` was still read. No tool on
//! the list reaches the network. The prompt goes to standard input, so no operator text is ever an
//! argument.

use serde::Deserialize;

use super::{
    canonical_session_id, no_launch_files, quote_error, run_args, CliAdapter, CliCommand, Counted, ParsedReply, RunInput, Usage,
    UsageCounting,
};

/// PiG as a seat runs it. Its `agent_end` holds only the run's own messages, so the tokens and
/// dollars summed from them are the run's own: the captured resumed run costs $0.01147175, under the
/// first run's $0.1384225.
pub const ADAPTER: CliAdapter = CliAdapter {
    id: "pig",
    display_name: "PiG",
    launch_files: no_launch_files,
    command,
    parse,
    usage: UsageCounting { tokens: Counted::PerRun, dollars: Some(Counted::PerRun) },
    runs_commands: false,
};

/// The command for one run of a PiG seat.
pub fn command(input: &RunInput) -> CliCommand {
    let fixed = ["-p", "--mode", "json", "--tools", "read,grep,find,ls", "--no-mcp", "--no-approve"];
    let args = run_args(&fixed, "--session", input.resume);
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
    role: Role,
    #[serde(default)]
    content: serde_json::Value,
    usage: Option<MessageUsage>,
    stop_reason: Option<StopReason>,
    error_message: Option<String>,
}

/// Who wrote a message. Only the assistant's are read.
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Role {
    Assistant,
    #[serde(other)]
    Other,
}

/// Why an assistant message ended. A run that ended in an error or was aborted has no reply.
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum StopReason {
    Error,
    Aborted,
    #[serde(other)]
    Other,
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
    kind: PartKind,
    #[serde(default)]
    text: String,
}

/// The kind of a content part. Every kind but text is skipped.
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum PartKind {
    Text,
    #[serde(other)]
    Other,
}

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
    let assistant: Vec<&Message> = messages.iter().filter(|m| m.role == Role::Assistant).collect();
    let last = assistant.last().ok_or_else(|| "PiG returned an empty reply.".to_string())?;
    if matches!(last.stop_reason, Some(StopReason::Error | StopReason::Aborted)) {
        return Err(format!("PiG reported an error: {}", quote_error(last.error_message.as_deref().unwrap_or(""))));
    }
    let session_id = canonical_session_id(&session_id, "PiG")?;
    let parts: Vec<Part> = serde_json::from_value(last.content.clone())
        .map_err(|e| format!("PiG's reply couldn't be read: {e}"))?;
    let reply: String = parts.into_iter().filter(|p| p.kind == PartKind::Text).map(|p| p.text).collect();
    if reply.trim().is_empty() {
        return Err("PiG returned an empty reply.".to_string());
    }
    let usage = usage_of(&assistant)?;
    Ok(ParsedReply { text: reply, session_id, usage })
}

/// What a PiG run that failed spent, when its output still holds its usage: PiG reports usage per
/// run, so a failed run's spend is lost unless it is read here. None when the output has no
/// `agent_end` with an assistant message that carries usage, or when any of it can't be read,
/// since a figure is never guessed.
pub fn spent_on_failure(stdout: &[u8]) -> Option<Usage> {
    let text = String::from_utf8_lossy(stdout);
    let mut messages = None;
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        if let Event::AgentEnd { messages: all } = serde_json::from_str(line).ok()? {
            messages = Some(all);
        }
    }
    let messages = messages?;
    let assistant: Vec<&Message> = messages.iter().filter(|m| m.role == Role::Assistant).collect();
    if assistant.iter().all(|m| m.usage.is_none()) {
        return None;
    }
    usage_of(&assistant).ok()
}

/// The tokens and dollars of a run: the sum over its assistant messages. A cost that isn't a
/// dollar figure is refused.
fn usage_of(assistant: &[&Message]) -> Result<Usage, String> {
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
    Ok(usage)
}

#[cfg(test)]
#[path = "pig_tests.rs"]
mod tests;
