//! Antigravity, headless: `agy -p <prompt> --output-format json --disable-slash-commands --settings
//! <file>`, with `--conversation <id>` after the seat's first run. Neither `--mode plan` nor
//! `--sandbox` stops a file write, so the adapter relies on neither: every run gets a settings file
//! in the room's own folder that pins the default agent mode and `request-review`, denies every
//! action that writes a file, runs a shell command, calls an MCP tool or fetches a URL, allows every
//! file read, and replaces the operator's allow and ask lists. Denying `command(*)` outright returns
//! a tool error so the seat can still write its reply, whereas an action left to `request-review`
//! aborts a headless run with an empty reply. See `settings_file` for each rule. The adapter never passes
//! `--dangerously-skip-permissions`.
//!
//! Two kinds of tool no rule can name stay open, and neither writes a file: `search_web`, which
//! searches on Antigravity's own service, and `list_resources` and `read_resource`, which read what
//! the operator's MCP servers list. Subagents a seat starts run under the same settings.
//!
//! A seat reads the project's `AGENTS.md` and `.agents/rules`. A run would also run the project's
//! `.agents/hooks.json` hooks and offer its `.agents/agents` custom agents: neither the settings file
//! nor a flag keeps them out, and such a hook runs its own command outside the rules above. So an
//! Antigravity seat can't run in a project that has them: see `project_refusal`.
//!
//! `-p` takes the prompt as its value and doesn't read standard input, so the prompt is an argument,
//! always the one right after `-p`, which reads it as text even when it starts with `-`. Slash
//! command and skill expansion is off, so a prompt that starts with `/` stays text. Antigravity
//! reports tokens and no dollars, so its seats are unpriced.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use super::{
    canonical_session_id, quote_error, CliAdapter, CliCommand, Counted, LaunchFile, ParsedReply, RunInput, Usage, UsageCounting,
};

/// The settings file's name in the room's folder.
pub const SETTINGS_FILE: &str = "antigravity-settings.json";

/// Antigravity as a seat runs it. Its `usage` tokens are taken as the run's own: the captured resumed
/// run reports 60,094 input tokens over the two model turns it took to run one command, each of
/// which reads the conversation so far, and the first run's 28,718 plus one such turn can't reach
/// that. It reports no dollars.
pub const ADAPTER: CliAdapter = CliAdapter {
    id: "antigravity",
    display_name: "Antigravity",
    launch_files,
    command,
    parse,
    usage: UsageCounting { tokens: Counted::PerRun, dollars: None },
    runs_commands: false,
};

/// The command for one run of an Antigravity seat. The settings file it names is one of the run's
/// `launch_files`, which the seat runner writes before the run starts.
pub fn command(input: &RunInput) -> CliCommand {
    let settings = settings_path(input.launch_dir).to_string_lossy().into_owned();
    let mut args: Vec<String> =
        ["-p", input.prompt, "--output-format", "json", "--disable-slash-commands", "--settings", settings.as_str()]
            .into_iter()
            .map(str::to_string)
            .collect();
    if let Some(session) = input.resume {
        args.push("--conversation".to_string());
        args.push(session.to_string());
    }
    CliCommand { program: "agy", args, stdin: String::new() }
}

fn settings_path(launch_dir: &Path) -> PathBuf {
    launch_dir.join(SETTINGS_FILE)
}

/// The files every run is launched with: its settings file alone.
fn launch_files(launch_dir: &Path, _project: &Path) -> Vec<LaunchFile> {
    vec![settings_file(launch_dir)]
}

/// The settings file every run is launched with: its path in `launch_dir`, the room's own folder,
/// and its contents. Each key replaces the operator's own value for this run only:
///
/// - `agentMode` is the default mode. A headless run would otherwise start in Auto mode, which runs
///   actions no rule names instead of refusing them.
/// - `toolPermission` is `request-review`, so an action in neither list still waits
///   for an approval that a headless run can't give, rather than running.
/// - `deny` names every action that writes a file (`write_file`, which file edits are checked
///   against too), runs a shell command (`command`), calls an MCP tool (`mcp`) or fetches a URL
///   (`read_url`, `execute_url`, `download_url`). Deny wins over allow, and returns a tool error so
///   the model can adapt and still reply, rather than aborting the turn with an empty response as
///   `request-review` does for an unallowed command.
/// - `allow` holds every file read (`read_file`). Without it a read inside the project's `.git` needs
///   an approval, which ends a headless turn with an empty reply. It lets a seat read what
///   `.git/config` holds; files outside the project could be read without it.
/// - `ask` is empty. Either list, left out, would be the operator's own.
pub fn settings_file(launch_dir: &Path) -> LaunchFile {
    let settings = serde_json::json!({
        "agentMode": "",
        "toolPermission": "request-review",
        "permissions": {
            "deny": ["write_file(*)", "command(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "download_url(*)"],
            "allow": ["read_file(*)"],
            "ask": [],
        }
    });
    LaunchFile { path: settings_path(launch_dir), body: serde_json::to_string_pretty(&settings).unwrap_or_default() }
}

/// The folders Antigravity reads workspace customizations from: `.agents`, and the singular
/// `.agent`, which its changelog says it reads the same way (paths in a `.agent/` manifest resolve
/// "matching `.agents/`").
const CUSTOMIZATION_DIRS: [&str; 2] = [".agents", ".agent"];

/// A workspace customization that every Antigravity run loads from a project, and that no setting
/// or flag keeps out of a run, up to `agy` 1.5.23.
struct Customization {
    /// What it is, as the dialog and the refusal both name it.
    name: &'static str,
    /// Where it was found in the project.
    path: String,
}

/// The customizations `project` has, hooks first: a `hooks.json` file, and an `agents` folder
/// that holds anything, each in `.agents` or `.agent` (the first found is named).
fn workspace_customizations(project: &Path) -> Vec<Customization> {
    let hooks = CUSTOMIZATION_DIRS.iter().map(|dir| format!("{dir}/hooks.json")).find(|file| project.join(file).exists());
    let agents = CUSTOMIZATION_DIRS
        .iter()
        .map(|dir| format!("{dir}/agents"))
        .find(|folder| std::fs::read_dir(project.join(folder)).is_ok_and(|mut entries| entries.next().is_some()));
    [("workspace hooks", hooks), ("custom agents", agents)]
        .into_iter()
        .filter_map(|(name, path)| path.map(|path| Customization { name, path }))
        .collect()
}

/// What `project` has that keeps an Antigravity seat out of it, as the New Group chat dialog
/// shows it beside the CLI: `Project has workspace hooks`, `Project has custom agents`, or both.
/// None when an Antigravity seat can run there.
pub fn project_off_reason(project: &Path) -> Option<String> {
    let found = workspace_customizations(project);
    (!found.is_empty()).then(|| format!("Project has {}", found.iter().map(|it| it.name).collect::<Vec<_>>().join(" and ")))
}

/// Why the room manager refuses an Antigravity seat, participant or Synthesizer, in `project`, or
/// None when it can run there: the project has workspace hooks or custom agents, named as
/// `project_off_reason` names them and with their paths, which every run loads and which act
/// outside the seat's read-only rules.
pub fn project_refusal(project: &Path) -> Option<String> {
    let found = workspace_customizations(project);
    if found.is_empty() {
        return None;
    }
    let named: Vec<String> = found.iter().map(|it| format!("{} ({})", it.name, it.path)).collect();
    Some(format!(
        "Antigravity can't run a seat in this project: the project has {}, which Antigravity loads into every run with no setting to keep them out, and which act outside a seat's read-only rules. Pick another CLI.",
        named.join(" and ")
    ))
}

/// The JSON envelope `--output-format json` prints once, on one line, as far as Quay reads it.
#[derive(Deserialize)]
struct Envelope {
    conversation_id: Option<String>,
    status: Option<String>,
    response: Option<String>,
    /// Only on a run that failed: its message, as text or as an object.
    error: Option<serde_json::Value>,
    #[serde(default)]
    usage: EnvelopeUsage,
    /// The actions headless mode refused because no one could approve them.
    denied_actions: Option<serde_json::Value>,
}

/// `usage`. Cache reads are counted inside `input_tokens`, so they aren't added again; thinking is
/// counted apart from `output_tokens`, so it is added to the seat's output.
#[derive(Deserialize, Default)]
struct EnvelopeUsage {
    #[serde(default)]
    input_tokens: u64,
    #[serde(default)]
    output_tokens: u64,
    #[serde(default)]
    thinking_tokens: u64,
}

/// Reads what an Antigravity run printed: the reply from `response`, the session from
/// `conversation_id` and the tokens from `usage`. A run that printed nothing, broken JSON, a status
/// other than `SUCCESS`, an empty response (with or without `denied_actions`) or a conversation id
/// that isn't a UUID fails, with the reason.
pub fn parse(stdout: &[u8]) -> Result<ParsedReply, String> {
    let text = String::from_utf8_lossy(stdout);
    if text.trim().is_empty() {
        return Err("Antigravity printed nothing.".to_string());
    }
    let envelope: Envelope = serde_json::from_str(text.trim())
        .map_err(|e| format!("Antigravity's output couldn't be read as its JSON envelope: {e}"))?;
    match envelope.status.as_deref() {
        Some("SUCCESS") => {}
        Some(status) => {
            let said = match &envelope.error {
                Some(serde_json::Value::String(said)) => said.clone(),
                Some(other) => other.to_string(),
                None => String::new(),
            };
            return Err(format!("Antigravity's run ended as {}: {}", quote_error(status), quote_error(&said)));
        }
        None => return Err("Antigravity didn't say how its run ended.".to_string()),
    }
    let reply = envelope.response.unwrap_or_default();
    if reply.trim().is_empty() {
        return Err(match envelope.denied_actions.as_ref().and_then(describe_denied_actions) {
            Some(denied) => {
                format!("Antigravity returned an empty reply; it was denied: {}.", quote_error(&denied))
            }
            None => "Antigravity returned an empty reply.".to_string(),
        });
    }
    let session_id = canonical_session_id(
        envelope.conversation_id.as_deref().ok_or_else(|| "Antigravity's reply carried no session id.".to_string())?,
        "Antigravity",
    )?;
    let usage = envelope.usage;
    Ok(ParsedReply {
        text: reply,
        session_id,
        usage: Usage {
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens.saturating_add(usage.thinking_tokens),
            cost_usd: None,
        },
    })
}

/// Formats `denied_actions` in plain text for a failed turn's notice, or None when it lists
/// nothing. Duplicates are collapsed in order.
fn describe_denied_actions(denied: &serde_json::Value) -> Option<String> {
    let items: Vec<&serde_json::Value> = match denied {
        serde_json::Value::Null => return None,
        serde_json::Value::Array(items) => items.iter().collect(),
        other => vec![other],
    };
    let mut parts: Vec<String> = Vec::new();
    for item in items {
        let Some(label) = describe_denied_item(item) else { continue };
        if !parts.contains(&label) {
            parts.push(label);
        }
    }
    (!parts.is_empty()).then(|| parts.join(", "))
}

/// One entry of `denied_actions` in plain text: `display_name (action)` for Antigravity's
/// `{"action":"command","display_name":"Bash"}`, `tool (target)` for `{"tool":...,"target":...}`,
/// a trimmed string, or compact JSON for any unknown shape.
fn describe_denied_item(item: &serde_json::Value) -> Option<String> {
    match item {
        serde_json::Value::Null => None,
        serde_json::Value::String(said) => {
            let trimmed = said.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        serde_json::Value::Object(fields) if fields.is_empty() => None,
        serde_json::Value::Object(fields) => {
            let field = |name| fields.get(name).and_then(serde_json::Value::as_str).map(str::trim).filter(|s| !s.is_empty());
            if let Some(label) = named_pair(field("display_name"), field("action"))
                .or_else(|| named_pair(field("tool"), field("target")))
            {
                return Some(label);
            }
            Some(item.to_string())
        }
        other => Some(other.to_string()),
    }
}

/// Formats a primary label and optional detail as `primary (detail)`, or whichever one is present.
fn named_pair(primary: Option<&str>, detail: Option<&str>) -> Option<String> {
    match (primary, detail) {
        (Some(p), Some(d)) if p != d => Some(format!("{p} ({d})")),
        (Some(p), _) => Some(p.to_string()),
        (None, Some(d)) => Some(d.to_string()),
        (None, None) => None,
    }
}

#[cfg(test)]
#[path = "antigravity_tests.rs"]
mod tests;
