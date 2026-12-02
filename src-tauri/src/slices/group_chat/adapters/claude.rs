//! Claude Code, headless: `claude -p --output-format json --permission-mode plan
//! --strict-mcp-config --disable-slash-commands`, with `--resume <session id>` after the seat's
//! first run. Plan mode keeps the run read-only; `--strict-mcp-config` with no `--mcp-config`
//! leaves the run without the operator's MCP servers; `--disable-slash-commands` drops skills and
//! slash commands. The prompt goes to standard input, so no operator text is ever an argument.

use serde::Deserialize;

use super::{
    canonical_session_id, no_launch_files, quote_error, run_args, CliAdapter, CliCommand, Counted, ParsedReply, RunInput, Usage,
    UsageCounting,
};

/// Claude Code as a seat runs it. Its `total_cost_usd` is the session's running total: the captured
/// first run reports $0.2436672 and its resumed run $0.4592336. Its `usage` tokens are the run's own:
/// the resumed run reports 49,490 input tokens, which can't be the first run's 47,376 plus its own.
pub const ADAPTER: CliAdapter = CliAdapter {
    id: "claude",
    display_name: "Claude",
    launch_files: no_launch_files,
    command,
    parse,
    usage: UsageCounting { tokens: Counted::PerRun, dollars: Some(Counted::SessionTotal) },
};

/// The command for one run of a Claude seat.
pub fn command(input: &RunInput) -> CliCommand {
    let args = run_args(
        &["-p", "--output-format", "json", "--permission-mode", "plan", "--strict-mcp-config", "--disable-slash-commands"],
        "--resume",
        input.resume,
    );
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
        return Err(format!("Claude reported an error: {}", quote_error(&result)));
    }
    let session_id = canonical_session_id(&envelope.session_id, "Claude")?;
    if result.trim().is_empty() {
        return Err("Claude returned an empty reply.".to_string());
    }
    let usage = envelope.usage;
    Ok(ParsedReply {
        text: result,
        session_id,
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
