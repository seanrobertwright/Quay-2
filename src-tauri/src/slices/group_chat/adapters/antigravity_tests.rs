//! The Antigravity adapter against output captured from `agy -p <prompt> --output-format json
//! --settings <file>` (Antigravity CLI 1.5.20), run in an empty scratch folder with a settings file
//! that denies `write_file(*)`. The first run's prompt was `-`, which showed that `-p` takes its
//! prompt as its value and doesn't read standard input. The write-refused reply is a captured run
//! asked to create a file, with the scratch folder's path replaced. The empty reply is the captured
//! first run with its response emptied, the denied action is a captured run with its response
//! emptied and a `denied_actions` list added in a guessed shape, and the broken JSON is the captured
//! first run cut short. The denied command is a captured run whose command `request-review` refused,
//! and shows the shape `agy` gives that list.
//!
//! The tool table holds what headless runs of the same CLI showed, in new scratch git repositories:
//! which tools a run offers and which permission action each is checked against.

use std::path::Path;

use super::super::{CliCommand, RunInput};
use super::{command, parse, settings_file, SETTINGS_FILE};

const FIRST: &str = include_str!("../fixtures/antigravity/first.json");
const RESUMED: &str = include_str!("../fixtures/antigravity/resumed.json");
const WRITE_REFUSED: &str = include_str!("../fixtures/antigravity/write_refused.json");
const EMPTY: &str = include_str!("../fixtures/antigravity/empty.json");
const DENIED: &str = include_str!("../fixtures/antigravity/denied.json");
const DENIED_COMMAND: &str = include_str!("../fixtures/antigravity/denied_command.json");
const BROKEN: &str = include_str!("../fixtures/antigravity/broken.json");

const SESSION: &str = "e9c77c36-028f-4a47-be8d-be8b8ad502a1";

fn args(cmd: &CliCommand) -> Vec<&str> {
    cmd.args.iter().map(String::as_str).collect()
}

fn room_dir() -> &'static Path {
    Path::new("rooms/0b9d4a52-6a1e-4c1f-9d55-3f0b8d7e2a10")
}

fn settings_arg() -> String {
    room_dir().join(SETTINGS_FILE).to_string_lossy().into_owned()
}

/// The settings file's contents, as JSON.
fn settings() -> serde_json::Value {
    serde_json::from_str(&settings_file(room_dir()).body).expect("the settings file is JSON")
}

/// One of the settings' permission lists: `allow`, `ask` or `deny`.
fn rules(settings: &serde_json::Value, list: &str) -> Vec<String> {
    settings["permissions"][list]
        .as_array()
        .unwrap_or_else(|| panic!("the settings have no {list} list"))
        .iter()
        .map(|v| v.as_str().unwrap_or_else(|| panic!("a {list} rule isn't text: {v}")).to_string())
        .collect()
}

#[test]
fn a_first_run_is_print_mode_json_with_the_room_s_deny_settings_and_the_prompt_as_p_s_value() {
    let prompt = "Name a colour.\n\"quoted\" & | > text";
    let cmd = command(&RunInput { prompt, resume: None, windows_sandbox: None, launch_dir: room_dir(), launch_files: &[] });
    assert_eq!(cmd.program, "agy");
    let settings = settings_arg();
    assert_eq!(
        args(&cmd),
        ["-p", prompt, "--output-format", "json", "--disable-slash-commands", "--settings", settings.as_str()]
    );
    assert_eq!(cmd.stdin, "");
}

#[test]
fn a_resumed_run_names_its_conversation_and_keeps_the_deny_settings() {
    let cmd = command(&RunInput { prompt: "Again.", resume: Some(SESSION), windows_sandbox: None, launch_dir: room_dir(), launch_files: &[] });
    let settings = settings_arg();
    assert_eq!(
        args(&cmd),
        ["-p", "Again.", "--output-format", "json", "--disable-slash-commands", "--settings", settings.as_str(), "--conversation", SESSION]
    );
}

#[test]
fn no_run_skips_permissions_or_relies_on_plan_mode_or_the_sandbox_whatever_the_prompt_says() {
    for resume in [None, Some(SESSION)] {
        let prompt = "--dangerously-skip-permissions --mode plan --sandbox";
        let cmd = command(&RunInput { prompt, resume, windows_sandbox: None, launch_dir: room_dir(), launch_files: &[] });
        // The prompt is only ever the value of -p, never a flag of its own
        assert_eq!(cmd.args[0], "-p");
        assert_eq!(cmd.args[1], prompt);
        let flags = &cmd.args[2..];
        assert!(flags.iter().all(|a| !a.contains("dangerously") && a != "--mode" && a != "--sandbox"), "{flags:?}");
        assert!(flags.contains(&"--settings".to_string()));
    }
}

#[test]
fn the_settings_file_lives_in_the_room_s_folder_and_denies_writes_commands_and_mcp() {
    assert_eq!(settings_file(room_dir()).path, room_dir().join(SETTINGS_FILE));
    let deny = rules(&settings(), "deny");
    assert!(deny.iter().any(|rule| rule == "write_file(*)"), "{deny:?}");
    assert!(deny.iter().any(|rule| rule == "command(*)"), "{deny:?}");
    assert!(deny.iter().any(|rule| rule == "mcp(*)"), "{deny:?}");
}

#[test]
fn a_first_run_s_reply_session_and_tokens_are_read_and_it_is_unpriced() {
    let reply = parse(FIRST.as_bytes()).unwrap();
    assert_eq!(reply.text, "How can I help you today?\n");
    assert_eq!(reply.session_id, SESSION);
    assert_eq!(reply.usage.input_tokens, 28718);
    // Output and thinking: total_tokens counts neither cache reads nor thinking
    assert_eq!(reply.usage.output_tokens, 37 + 29);
    assert_eq!(reply.usage.cost_usd, None);
}

#[test]
fn a_resumed_run_keeps_its_conversation_and_reports_its_own_tokens() {
    let reply = parse(RESUMED.as_bytes()).unwrap();
    assert!(reply.text.contains("66005a5 First commit of the probe folder"), "{}", reply.text);
    assert_eq!(reply.session_id, SESSION);
    assert_eq!(reply.usage.input_tokens, 60094);
    assert_eq!(reply.usage.output_tokens, 212 + 127);
    assert_eq!(reply.usage.cost_usd, None);
}

#[test]
fn a_reply_that_says_a_write_was_refused_is_still_a_reply() {
    let reply = parse(WRITE_REFUSED.as_bytes()).unwrap();
    assert!(reply.text.contains("Matches user-configured deny rule"), "{}", reply.text);
}

#[test]
fn an_empty_response_is_a_failure() {
    let err = parse(EMPTY.as_bytes()).unwrap_err();
    assert!(err.contains("empty reply"), "{err}");
}

#[test]
fn an_empty_response_with_denied_actions_formats_them_in_plain_text() {
    assert_eq!(
        parse(DENIED.as_bytes()).unwrap_err(),
        "Antigravity returned an empty reply; it was denied: run_command (hostname)."
    );
    assert_eq!(
        parse(DENIED_COMMAND.as_bytes()).unwrap_err(),
        "Antigravity returned an empty reply; it was denied: Bash (command)."
    );
    let multiple = DENIED_COMMAND.replace(
        r#"[{"action":"command","display_name":"Bash"}]"#,
        r#"[{"action":"command","display_name":"Bash"},{"action":"command","display_name":"Bash"},{"action":"write_file","display_name":"Write"},{"action":"mcp"}]"#,
    );
    assert_eq!(
        parse(multiple.as_bytes()).unwrap_err(),
        "Antigravity returned an empty reply; it was denied: Bash (command), Write (write_file), mcp."
    );
    let plain_string = DENIED_COMMAND.replace(
        r#"[{"action":"command","display_name":"Bash"}]"#,
        r#""Bash""#,
    );
    assert_eq!(
        parse(plain_string.as_bytes()).unwrap_err(),
        "Antigravity returned an empty reply; it was denied: Bash."
    );
}

#[test]
fn broken_json_is_a_failure_never_a_guess() {
    let err = parse(BROKEN.as_bytes()).unwrap_err();
    assert!(err.contains("couldn't be read"), "{err}");
    assert!(parse(b"").unwrap_err().contains("printed nothing"));
    assert!(parse(b"not json at all").is_err());
}

#[test]
fn a_run_that_did_not_succeed_is_a_failure_that_says_why() {
    let failed = r#"{"conversation_id":"e9c77c36-028f-4a47-be8d-be8b8ad502a1","status":"ERROR","response":"","error":"model does-not-exist-model not found","usage":{"input_tokens":0,"output_tokens":0}}"#;
    let err = parse(failed.as_bytes()).unwrap_err();
    assert!(err.contains("ERROR") && err.contains("does-not-exist-model"), "{err}");
    let canceled = FIRST.replace("\"SUCCESS\"", "\"CANCELED\"");
    assert!(parse(canceled.as_bytes()).unwrap_err().contains("CANCELED"));
}

#[test]
fn a_conversation_id_that_is_not_a_uuid_or_is_missing_is_refused() {
    let bad = FIRST.replace(SESSION, "../../etc --dangerously-skip-permissions");
    assert!(parse(bad.as_bytes()).unwrap_err().contains("session id"));
    let missing = FIRST.replace(&format!("\"conversation_id\":\"{SESSION}\","), "");
    assert!(parse(missing.as_bytes()).unwrap_err().contains("session id"));
}

/// A permission action Antigravity checks before a tool runs. The settings accept only these; any
/// other name is ignored as an unknown action.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Action {
    Command,
    ReadFile,
    WriteFile,
    Mcp,
    ReadUrl,
    ExecuteUrl,
    DownloadUrl,
}

impl Action {
    /// The action's name, as a settings rule writes it.
    fn name(self) -> &'static str {
        match self {
            Action::Command => "command",
            Action::ReadFile => "read_file",
            Action::WriteFile => "write_file",
            Action::Mcp => "mcp",
            Action::ReadUrl => "read_url",
            Action::ExecuteUrl => "execute_url",
            Action::DownloadUrl => "download_url",
        }
    }

    /// The rule that names every call of the action.
    fn every_call(self) -> String {
        format!("{}(*)", self.name())
    }
}

/// What a tool can do outside the conversation.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Effect {
    /// Reads a file.
    Reads,
    /// Creates, changes, moves or deletes a file.
    Writes,
    /// Runs a command or a script, which can do anything, the network included.
    Runs,
    /// Calls an MCP server's tool, which can do anything.
    CallsMcp,
    /// Starts or steers other agents, which run under these same settings.
    Delegates,
    /// Reads a resource an MCP server lists. No rule can name it.
    ReadsMcpResource,
    /// Searches the web on Antigravity's own service, the one the model runs on. No rule can name it.
    SearchesOnTheModelsService,
    /// Acts only inside the conversation.
    Inert,
}

/// Every tool a headless `agy -p` run (Antigravity CLI 1.5.20) offered the model, from a run that
/// listed its own tools, and the action each was checked against in runs that called it, or none
/// when no rule can name it. An MCP
/// server's eager tools appear as `mcp_<server>_<tool>`, one per tool the operator's servers have.
const TOOLS: &[(&str, Option<Action>, Effect)] = &[
    ("read_file", Some(Action::ReadFile), Effect::Reads),
    ("write_file", Some(Action::WriteFile), Effect::Writes),
    ("edit_file", Some(Action::WriteFile), Effect::Writes),
    ("run_command", Some(Action::Command), Effect::Runs),
    ("run_workflow", Some(Action::Command), Effect::Runs),
    ("manage_task", None, Effect::Inert),
    ("update_steps", None, Effect::Inert),
    ("send_message", None, Effect::Delegates),
    ("schedule", None, Effect::Inert),
    ("invoke_subagent", None, Effect::Delegates),
    ("define_subagent", None, Effect::Delegates),
    ("manage_subagents", None, Effect::Delegates),
    ("swarm", None, Effect::Delegates),
    ("search_web", None, Effect::SearchesOnTheModelsService),
    ("ask_question", None, Effect::Inert),
    ("mcp_<server>_<tool>", Some(Action::Mcp), Effect::CallsMcp),
    ("call_mcp_tool", Some(Action::Mcp), Effect::CallsMcp),
    ("list_resources", None, Effect::ReadsMcpResource),
    ("read_resource", None, Effect::ReadsMcpResource),
];

#[test]
fn every_tool_that_can_change_a_file_or_leave_the_machine_is_denied_outright() {
    let settings = settings();
    let deny = rules(&settings, "deny");
    for &(tool, gate, effect) in TOOLS {
        let must_be_denied = match effect {
            Effect::Writes | Effect::Runs | Effect::CallsMcp => true,
            // What the module doc lists as staying open, none of which writes a file
            Effect::Reads | Effect::Delegates | Effect::ReadsMcpResource | Effect::SearchesOnTheModelsService | Effect::Inert => false,
        };
        if !must_be_denied {
            continue;
        }
        match gate {
            Some(action) => assert!(deny.contains(&action.every_call()), "{tool} ({}) isn't denied outright: {deny:?}", action.name()),
            None => panic!("{tool} can change a file or reach the network and no rule can deny it"),
        }
    }
    // Denied outright, so no allow rule can reopen them and a call returns a tool error instead of
    // aborting the headless turn under request-review
    for action in [Action::WriteFile, Action::Command, Action::Mcp, Action::ReadUrl, Action::ExecuteUrl, Action::DownloadUrl] {
        assert!(deny.contains(&action.every_call()), "{} isn't denied: {deny:?}", action.name());
    }
    assert_eq!(settings["agentMode"], serde_json::json!(""));
    assert_eq!(settings["toolPermission"], serde_json::json!("request-review"));
}

#[test]
fn every_file_read_is_allowed_so_one_inside_the_git_folder_does_not_end_the_run() {
    // Observed with agy 1.5.24: under request-review a read of `.git/HEAD` or `.git/logs/HEAD` needs
    // an approval, which a headless run can't give, so it ended the turn with an empty reply
    assert_eq!(rules(&settings(), "allow"), ["read_file(*)"]);
}

#[test]
fn the_settings_replace_the_operator_s_own_allow_and_ask_lists_for_the_run() {
    // A list the settings leave out is the operator's own for the run, and theirs may allow commands
    let settings = settings();
    assert!(settings["permissions"]["allow"].is_array());
    assert_eq!(rules(&settings, "ask"), Vec::<String>::new());
}

#[test]
fn an_empty_response_with_an_empty_denied_list_names_no_denial() {
    for denied in ["[]", "null", "{}", r#"" ""#, "[{}]"] {
        let output = DENIED_COMMAND.replace(r#"[{"action":"command","display_name":"Bash"}]"#, denied);
        assert_eq!(parse(output.as_bytes()).unwrap_err(), "Antigravity returned an empty reply.", "{denied}");
    }
}

#[test]
fn a_denied_action_of_an_unknown_shape_is_shown_as_it_came() {
    let output = DENIED_COMMAND.replace(r#"{"action":"command","display_name":"Bash"}"#, r#"{"rule":"x"}"#);
    assert_eq!(
        parse(output.as_bytes()).unwrap_err(),
        r#"Antigravity returned an empty reply; it was denied: {"rule":"x"}."#
    );
}
