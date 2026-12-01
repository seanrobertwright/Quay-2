//! Claude Code, headless: `claude -p --output-format json --permission-mode plan`, with
//! `--resume <session id>` after the seat's first run. Plan mode keeps the run read-only. The
//! prompt goes to standard input, so no operator text is ever an argument.

use serde::Deserialize;

use super::{CliAdapter, CliCommand, ParsedReply, RunInput, Usage};

/// Claude Code as a seat runs it.
pub const ADAPTER: CliAdapter = CliAdapter { id: "claude", display_name: "Claude", command, parse };

/// The command for one run of a Claude seat.
pub fn command(input: &RunInput) -> CliCommand {
    let mut args: Vec<String> = ["-p", "--output-format", "json", "--permission-mode", "plan"]
        .iter()
        .map(|a| a.to_string())
        .collect();
    if let Some(session) = input.resume {
        args.push("--resume".to_string());
        args.push(session.to_string());
    }
    CliCommand { program: "claude", args, stdin: input.prompt.to_string() }
}

/// The JSON envelope `--output-format json` prints, as far as Quay reads it.
#[derive(Deserialize)]
struct Envelope {
    #[serde(default)]
    is_error: bool,
    result: Option<String>,
    session_id: String,
    total_cost_usd: Option<f64>,
    #[serde(default)]
    usage: EnvelopeUsage,
}

#[derive(Deserialize, Default)]
struct EnvelopeUsage {
    #[serde(default)]
    input_tokens: u64,
    #[serde(default)]
    cache_creation_input_tokens: u64,
    #[serde(default)]
    cache_read_input_tokens: u64,
    #[serde(default)]
    output_tokens: u64,
}

/// The longest part of an error Claude reports that a failed turn quotes.
const MAX_ERROR_CHARS: usize = 300;

/// Reads what a Claude run printed. A run that printed nothing, broken JSON, an error, an empty
/// reply or a session id that isn't a UUID fails, with the reason.
pub fn parse(stdout: &[u8]) -> Result<ParsedReply, String> {
    let text = String::from_utf8_lossy(stdout);
    let text = text.trim();
    if text.is_empty() {
        return Err("Claude printed nothing.".to_string());
    }
    let envelope: Envelope =
        serde_json::from_str(text).map_err(|e| format!("Claude's output couldn't be read as its JSON reply: {e}"))?;
    let result = envelope.result.unwrap_or_default();
    if envelope.is_error {
        let said: String = result.trim().chars().take(MAX_ERROR_CHARS).collect();
        return Err(format!("Claude reported an error: {said}"));
    }
    let session = uuid::Uuid::parse_str(&envelope.session_id)
        .ok()
        .filter(|id| id.hyphenated().to_string() == envelope.session_id)
        .ok_or_else(|| "Claude's reply carried a session id that isn't one.".to_string())?;
    if result.trim().is_empty() {
        return Err("Claude returned an empty reply.".to_string());
    }
    let usage = envelope.usage;
    Ok(ParsedReply {
        text: result,
        session_id: session.hyphenated().to_string(),
        usage: Usage {
            input_tokens: usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens,
            output_tokens: usage.output_tokens,
            cost_usd: envelope.total_cost_usd,
        },
    })
}

#[cfg(test)]
#[path = "claude_tests.rs"]
mod tests;
