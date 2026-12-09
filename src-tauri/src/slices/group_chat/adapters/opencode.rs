//! OpenCode, headless: `opencode run --format json --agent plan --pure`, with `-s <session id>`
//! after the seat's first run, a per-launch `OPENCODE_CONFIG_CONTENT` override that denies every
//! tool except reading and searching files, at the top level and for the `plan` agent, and the
//! project folder's own OpenCode configuration left out. The `plan` agent denies edits only, so the
//! override is what keeps the shell, the network and other tools out of a seat's hands. `--pure`
//! leaves out the operator's OpenCode plugins: with one installed
//! that redefines the agents, `--agent plan` fell back to the default agent. The prompt goes to
//! standard input, so no operator text is ever an argument.
//!
//! `opencode run` never exited by itself after answering in testing: it went on to compact the
//! session and start a turn of its own. So the reply is the text of the step that ends in the first
//! `step_finish` with reason `stop`, and the run is killed as soon as that event has arrived, whether
//! its reply parsed or not.

use std::path::Path;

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
    runs_commands: false,
};

/// The permission rules a seat runs under, at each level of the override. OpenCode reads a level's
/// rules in the order written and the last rule that matches a tool wins, so:
///
/// - `"*": "deny"` comes first and denies every tool no later rule allows: an MCP server's or a
///   plugin's tool, which asks under its own name, and any tool a later OpenCode adds.
/// - `read` allows reading a file, except a `.env` file other than `.env.example`, which OpenCode
///   would otherwise ask about and a headless run refuses, and an MCP server's resource, which can
///   reach the network.
/// - `grep` and `glob` allow searching the folder.
/// - Every built-in tool that can change a file, run a command or reach the network is then denied
///   by name: `bash`; `edit`, which also covers `write` and `apply_patch`; `task`, whose subagents
///   have tools of their own; `webfetch` and `websearch`; `external_directory`, any path outside
///   the folder; `lsp`, which starts language servers; `skill`; `todowrite`; `question`,
///   `plan_enter` and `plan_exit`; `execute`, the experimental code mode that calls MCP tools; and
///   `doom_loop`. OpenCode merges configuration files key by key and keeps the key order of the
///   file loaded first, so a key the override didn't name could land after its `"*"` and win.
macro_rules! seat_permission {
    () => {
        r#"{"*":"deny","read":{"*":"allow","*.env":"deny","*.env.*":"deny","*.env.example":"allow","mcp:*":"deny"},"grep":"allow","glob":"allow","bash":"deny","edit":"deny","task":"deny","webfetch":"deny","websearch":"deny","external_directory":"deny","lsp":"deny","skill":"deny","todowrite":"deny","question":"deny","plan_enter":"deny","plan_exit":"deny","execute":"deny","doom_loop":"deny"}"#
    };
}

/// The per-launch config override, which OpenCode merges over the operator's own config. The seat's
/// rules go in three places, because OpenCode puts an agent's rules after the top level's and the
/// last match wins:
///
/// - `permission`, the top level, under every agent's own rules.
/// - `agent.plan.permission`, the agent the seat runs as. Without it, an agent-level rule in
///   another configuration file, such as `"bash": "allow"` for `plan`, would win over the top
///   level. In testing, a project file that did this gave a seat the shell under the old override.
/// - `mode.plan.permission`, the legacy form of an agent entry, which OpenCode merges into the
///   agent after every configuration file, this override included.
///
/// In testing, OpenCode 1.19.4 left every denied tool out of the model's tool list, which held
/// `glob`, `grep` and `read` only.
pub const CONFIG: &str = concat!(
    r#"{"permission":"#,
    seat_permission!(),
    r#","agent":{"plan":{"permission":"#,
    seat_permission!(),
    r#"}},"mode":{"plan":{"permission":"#,
    seat_permission!(),
    r#"}}}"#
);

/// How every OpenCode run is launched: with the override, built for the run's project folder; with
/// `OPENCODE_DISABLE_PROJECT_CONFIG`, which leaves out the folder's own `opencode.json`, its
/// `.opencode` folders and its `AGENTS.md`, so a folder whose files the seat doesn't control adds
/// no configuration of its own, while the override names the folder's instruction file again;
/// without an inherited `PWD`, which OpenCode takes as its folder over the one it was started in;
/// and read only up to its first stop or failure, then killed, since it never exits by itself.
pub const LAUNCH: Launch = Launch {
    env: &[("OPENCODE_DISABLE_PROJECT_CONFIG", "1")],
    env_remove: &["PWD"],
    project_env,
    read_to_the_end: Some(read_to_the_end),
};

/// The override a run in `project` is launched with: `CONFIG`, with the project's instruction file
/// named under `instructions` when it has one.
fn project_env(project: &Path) -> Vec<(&'static str, String)> {
    vec![("OPENCODE_CONFIG_CONTENT", config_for(project))]
}

/// `CONFIG`, led by `instructions` naming the instruction file OpenCode would read in `project`:
/// its `AGENTS.md`, or its `CLAUDE.md` when it has no `AGENTS.md`. OpenCode 1.19.4 read a file
/// named there by its full path with `OPENCODE_DISABLE_PROJECT_CONFIG` set, and ignored a path
/// relative to the project.
fn config_for(project: &Path) -> String {
    let Some(file) = ["AGENTS.md", "CLAUDE.md"].into_iter().map(|name| project.join(name)).find(|file| file.is_file()) else {
        return CONFIG.to_string();
    };
    let named = serde_json::json!([file.to_string_lossy().replace('\\', "/")]);
    format!(r#"{{"instructions":{named},{}"#, &CONFIG[1..])
}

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
                return Some(Err(format!("{REPORTED_ERROR} {}", quote_error(&said))));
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

/// How a failure starts when OpenCode reported an error event.
const REPORTED_ERROR: &str = "OpenCode reported an error:";

/// Why an OpenCode run of a seat with `flags` failed, as its turn's notice says it: `reason`, then,
/// when OpenCode reported an error and the seat asked for a model, that model. OpenCode 1.19.4
/// reports a model it doesn't know only as "Unexpected server error", the same words as any other
/// server error, and names the model in its server log alone, so the notice says the cause may be
/// that model rather than that it is.
pub fn failure_for_seat(reason: &str, flags: &[String]) -> String {
    match asked_model(flags) {
        Some(model) if reason.starts_with(REPORTED_ERROR) => format!(
            "{reason} This seat asked for the model {model}, and OpenCode couldn't run it. The cause may be that model, \
             such as a name OpenCode doesn't know."
        ),
        _ => reason.to_string(),
    }
}

/// The model a seat's `flags` ask for: the value of its last `-m`, `--model` or `--model=`, as
/// `seat_setup` keeps them.
fn asked_model(flags: &[String]) -> Option<&str> {
    let mut model = None;
    let mut flags = flags.iter();
    while let Some(flag) = flags.next() {
        if flag == "-m" || flag == "--model" {
            model = flags.next().map(String::as_str);
        } else if let Some(value) = flag.strip_prefix("--model=") {
            model = Some(value);
        }
    }
    model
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
