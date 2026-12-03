//! The Antigravity adapter against output captured from `agy -p <prompt> --output-format json
//! --settings <file>` (Antigravity CLI 1.5.20), run in an empty scratch folder with a settings file
//! that denies `write_file(*)`. The first run's prompt was `-`, which showed that `-p` takes its
//! prompt as its value and doesn't read standard input. The write-refused reply is a captured run
//! asked to create a file, with the scratch folder's path replaced. The empty reply is the captured
//! first run with its response emptied, the denied action is a captured run with its response
//! emptied and a `denied_actions` list added (no capture printed one; the research note saw one and
//! didn't record its shape), and the broken JSON is the captured first run cut short.
//!
//! The settings tests hold what headless runs of the same CLI showed, in new scratch git repositories
//! with these settings: which tools a run offers, which permission action each is checked against,
//! and that the git rule's refused and allowed shapes behave so. The denied command is one such
//! captured run, whose command the settings refused.

use std::path::Path;

use super::super::{CliCommand, RunInput};
use super::{command, parse, settings_file, SETTINGS_FILE};

const FIRST: &str = include_str!("../fixtures/antigravity/first.json");
const RESUMED: &str = include_str!("../fixtures/antigravity/resumed.json");
const WRITE_REFUSED: &str = include_str!("../fixtures/antigravity/write_refused.json");
const EMPTY: &str = include_str!("../fixtures/antigravity/empty.json");
const DENIED: &str = include_str!("../fixtures/antigravity/denied.json");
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
    let cmd = command(&RunInput { prompt, resume: None, windows_sandbox: None, launch_dir: room_dir(), instructions: None });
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
    let cmd = command(&RunInput { prompt: "Again.", resume: Some(SESSION), windows_sandbox: None, launch_dir: room_dir(), instructions: None });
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
        let cmd = command(&RunInput { prompt, resume, windows_sandbox: None, launch_dir: room_dir(), instructions: None });
        // The prompt is only ever the value of -p, never a flag of its own
        assert_eq!(cmd.args[0], "-p");
        assert_eq!(cmd.args[1], prompt);
        let flags = &cmd.args[2..];
        assert!(flags.iter().all(|a| !a.contains("dangerously") && a != "--mode" && a != "--sandbox"), "{flags:?}");
        assert!(flags.contains(&"--settings".to_string()));
    }
}

#[test]
fn the_settings_file_lives_in_the_room_s_folder_and_denies_writes_and_mcp() {
    assert_eq!(settings_file(room_dir()).path, room_dir().join(SETTINGS_FILE));
    let deny = rules(&settings(), "deny");
    assert!(deny.iter().any(|rule| rule == "write_file(*)"), "{deny:?}");
    assert!(deny.iter().any(|rule| rule == "mcp(*)"), "{deny:?}");
}

#[test]
fn the_settings_allow_read_only_git_commands_by_explicit_rule_and_nothing_that_writes() {
    let allow = rules(&settings(), "allow");
    assert!(!allow.is_empty());
    for rule in &allow {
        // Anchored at both ends, so the rule matches a whole command line and nothing can ride along
        assert!(rule.starts_with("command(regex:^git (") && rule.ends_with("$)"), "{rule}");
        for writes in ["commit", "push", "checkout", "reset", "add", "rm", "apply", "stash"] {
            assert!(!rule.contains(&format!("|{writes}|")) && !rule.contains(&format!("({writes}|")), "{rule} allows {writes}");
        }
    }
    let all = allow.join(" ");
    for reads in ["log", "show", "diff", "status", "blame", "ls-files"] {
        assert!(all.contains(reads), "{reads} isn't allowed");
    }
    assert!(!allow.iter().any(|rule| rule == "command(*)"), "a command rule for everything would allow writes through the shell");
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
fn an_empty_response_with_denied_actions_is_a_failure_that_names_them() {
    let err = parse(DENIED.as_bytes()).unwrap_err();
    assert!(err.contains("denied"), "{err}");
    assert!(err.contains("hostname"), "{err}");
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

/// The settings' command allow rules, as the regexes Antigravity matches a whole command line
/// against. The rules are RE2, whose syntax and meaning for these patterns are the `regex` crate's.
fn command_rules() -> Vec<regex::Regex> {
    rules(&settings(), "allow")
        .iter()
        .map(|rule| {
            let pattern = rule.strip_prefix("command(regex:").and_then(|r| r.strip_suffix(')'));
            regex::Regex::new(pattern.unwrap_or_else(|| panic!("{rule} isn't a command regex rule"))).unwrap()
        })
        .collect()
}

fn allowed(command: &str) -> bool {
    command_rules().iter().any(|rule| rule.is_match(command))
}

#[test]
fn the_git_rule_refuses_every_command_that_can_write_run_a_program_or_chain_another() {
    for command in [
        "git diff --output=x",
        "git log -o x",
        "git show --ext-diff",
        "git log --textconv",
        "git diff --no-index a b",
        "git -c core.pager=x log",
        "git log --exec-path=x",
        "git log; echo x",
        "git log && echo x",
        "git log $(echo x)",
        "git log\necho x",
        "git log\n",
        "git log\r\necho x",
        "git show 'HEAD'",
        "git show \"HEAD\"",
        "git show (HEAD)",
        "git log HEAD@{1}",
        "git log %x",
        "git log !x",
        "git log `x`",
        "git log > x",
        "git log | x",
        "git log, x",
        "git log # x",
        "git log  --oneline",
        "git log --oneline ",
        "git commit -m x",
        "git status --porcelain=v2 -z",
        "echo x; git log",
        // A path outside the working tree turns `git diff` into `--no-index` on its own
        "git diff /etc/hosts /etc/passwd",
        "git diff a /etc/hosts",
        "git diff ../other/secret.txt README.md",
        "git diff src/../../other/secret.txt README.md",
        "git diff .. README.md",
        "git diff E:/x/a E:/y/b",
        "git diff a E:/y/b",
        "git diff E:x README.md",
        "git blame /etc/hosts",
        "git show src/../../x",
        "git diff src//a.rs",
    ] {
        assert!(!allowed(command), "{command:?} is allowed");
    }
}

#[test]
fn the_git_rule_allows_the_read_only_shapes_a_deliberation_needs() {
    for command in [
        "git status",
        "git log --oneline -5",
        "git log --oneline -3",
        "git diff HEAD~1",
        "git show HEAD:README.md",
        "git blame src/a.rs",
        "git ls-files",
        "git diff --stat HEAD~3..HEAD",
        "git diff --cached",
        "git status --short",
        "git diff HEAD~3...HEAD",
        "git diff ./src/a.rs src/",
        "git log .gitignore",
    ] {
        assert!(allowed(command), "{command:?} is refused");
    }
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

/// Whether a run with these settings ends up refusing every call of `action` that no allow rule
/// names. `command` can't be denied outright without denying the git rule too (deny wins), so it
/// relies on the default, which these settings pin: in the default agent mode with `request-review`
/// a command no rule names waits for approval, which a headless run can't give, so it is refused.
/// Auto mode, the default a headless run would otherwise start in, runs such a command instead.
fn refused_unless_allowed(settings: &serde_json::Value, action: Action) -> bool {
    if rules(settings, "deny").contains(&action.every_call()) {
        return true;
    }
    action == Action::Command
        && settings["agentMode"] == serde_json::json!("")
        && settings["toolPermission"] == serde_json::json!("request-review")
        && !rules(settings, "allow").contains(&action.every_call())
}

#[test]
fn every_tool_that_can_change_a_file_or_leave_the_machine_is_denied() {
    let settings = settings();
    for &(tool, gate, effect) in TOOLS {
        let must_be_refused = match effect {
            Effect::Writes | Effect::Runs | Effect::CallsMcp => true,
            // What the module doc lists as staying open, none of which writes a file
            Effect::Reads | Effect::Delegates | Effect::ReadsMcpResource | Effect::SearchesOnTheModelsService | Effect::Inert => false,
        };
        if !must_be_refused {
            continue;
        }
        match gate {
            Some(action) => assert!(refused_unless_allowed(&settings, action), "{tool} ({}) isn't denied", action.name()),
            None => panic!("{tool} can change a file or reach the network and no rule can deny it"),
        }
    }
    // Denied outright, so no allow rule can reopen them, as deny wins: writing, MCP, and the URL
    // actions no headless tool used, which a browser or fetch tool would be checked against
    let deny = rules(&settings, "deny");
    for action in [Action::WriteFile, Action::Mcp, Action::ReadUrl, Action::ExecuteUrl, Action::DownloadUrl] {
        assert!(deny.contains(&action.every_call()), "{} isn't denied: {deny:?}", action.name());
    }
}

#[test]
fn the_settings_replace_the_operator_s_own_allow_and_ask_lists_for_the_run() {
    // A list the settings leave out is the operator's own for the run, and theirs may allow commands
    let settings = settings();
    assert_eq!(rules(&settings, "ask"), Vec::<String>::new());
    let allow = rules(&settings, "allow");
    assert_eq!(allow.len(), 1, "{allow:?}");
    assert!(allowed("git log --oneline -3"));
}

const DENIED_COMMAND: &str = include_str!("../fixtures/antigravity/denied_command.json");

#[test]
fn a_run_whose_command_the_settings_refused_is_a_failure_that_names_the_denied_action() {
    // Captured: a headless run with these settings asked to run `git diff --output=probe.txt`
    let err = parse(DENIED_COMMAND.as_bytes()).unwrap_err();
    assert!(err.contains("denied"), "{err}");
    assert!(err.contains("command"), "{err}");
}
