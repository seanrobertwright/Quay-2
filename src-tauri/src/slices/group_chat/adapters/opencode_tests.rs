//! The OpenCode adapter against output captured from `opencode run --format json --agent plan
//! --pure` (OpenCode 1.19.4), with the prompt on standard input and `OPENCODE_CONFIG_CONTENT`
//! denying `bash` and `edit`. Each capture ran until a few seconds after its first `step_finish`
//! with reason `stop`, when it was killed: OpenCode never exited by itself. The scratch folder's
//! path is replaced. The empty reply is the captured first run with the reply's text emptied, the
//! broken JSON is the captured first run cut off partway through its `step_finish` line, and the
//! error is a captured run that loaded the operator's plugins and failed with a server error. The
//! unknown model is a captured run with `--model opencode/no-such-model-xyz` and an OpenCode home of
//! its own, which printed one error event and exited by itself.

use super::super::{test_input, Cli, CliCommand};
use super::{command, failure_for_seat, parse, read_to_the_end, CONFIG};
use crate::slices::group_chat::run_failure::failure_notice;
use crate::test_support::TempDir;

const FIRST: &str = include_str!("../fixtures/opencode/first.jsonl");
const RESUMED: &str = include_str!("../fixtures/opencode/resumed.jsonl");
const TOOLS: &str = include_str!("../fixtures/opencode/tools.jsonl");
const SHELL: &str = include_str!("../fixtures/opencode/shell.jsonl");
const EMPTY: &str = include_str!("../fixtures/opencode/empty.jsonl");
const BROKEN: &str = include_str!("../fixtures/opencode/broken.jsonl");
const ERROR: &str = include_str!("../fixtures/opencode/error.jsonl");
const SESSION: &str = "ses_dcfa7d6cbffetMhChCMWjeMnCX";

const READ_ONLY: [&str; 6] = ["run", "--format", "json", "--agent", "plan", "--pure"];

fn args(cmd: &CliCommand) -> Vec<&str> {
    cmd.args.iter().map(String::as_str).collect()
}

#[test]
fn a_first_run_is_headless_json_in_the_plan_agent_with_the_prompt_on_stdin() {
    let cmd = command(&test_input("Name a colour.\n\"quoted\" & | > text", None));
    assert_eq!(cmd.program, "opencode");
    assert_eq!(args(&cmd), READ_ONLY);
    assert_eq!(cmd.stdin, "Name a colour.\n\"quoted\" & | > text");
}

#[test]
fn a_resumed_run_adds_the_seat_s_session_id() {
    let cmd = command(&test_input("Again.", Some(SESSION)));
    let mut expected = READ_ONLY.to_vec();
    expected.extend(["-s", SESSION]);
    assert_eq!(args(&cmd), expected);
    assert_eq!(cmd.stdin, "Again.");
}

#[test]
fn every_run_is_launched_with_the_override_and_without_the_project_folder_s_own_configuration() {
    let launch = Cli::OpenCode.launch();
    assert_eq!(launch.env, [("OPENCODE_DISABLE_PROJECT_CONFIG", "1")]);
    let project = TempDir::new("gc-project");
    assert_eq!((launch.project_env)(&project), [("OPENCODE_CONFIG_CONTENT", CONFIG.to_string())]);
}

/// The override a run in `project` is launched with, as JSON.
fn override_in(project: &std::path::Path) -> serde_json::Value {
    let vars = (Cli::OpenCode.launch().project_env)(project);
    let (_, config) = vars.iter().find(|(name, _)| *name == "OPENCODE_CONFIG_CONTENT").expect("the override is set");
    serde_json::from_str(config).expect("the override is JSON")
}

/// `name` in `project`, as the override names it: its full path with forward slashes.
fn full_path(project: &std::path::Path, name: &str) -> String {
    project.join(name).to_string_lossy().replace('\\', "/")
}

#[test]
fn the_override_brings_back_the_project_s_agents_md_by_its_full_path_and_nothing_else() {
    let project = TempDir::new("gc-project");
    std::fs::write(project.join("AGENTS.md"), "fact").unwrap();
    std::fs::write(project.join("CLAUDE.md"), "other").unwrap();
    let config = override_in(&project);
    assert_eq!(config["instructions"], serde_json::json!([full_path(&project, "AGENTS.md")]));
    let base: serde_json::Value = serde_json::from_str(CONFIG).unwrap();
    for key in ["permission", "agent", "mode"] {
        assert_eq!(config[key], base[key], "{key}");
    }
    assert_eq!(config.as_object().unwrap().len(), 4, "{config}");
}

#[test]
fn a_project_with_only_a_claude_md_has_it_read_as_opencode_would() {
    let project = TempDir::new("gc-project");
    std::fs::write(project.join("CLAUDE.md"), "fact").unwrap();
    assert_eq!(override_in(&project)["instructions"], serde_json::json!([full_path(&project, "CLAUDE.md")]));
}

/// One tool an OpenCode headless run can offer the model.
struct Tool {
    /// What the tool is, for a failing assertion's message.
    name: &'static str,
    /// The permission key the tool asks under.
    key: &'static str,
    /// Whether the tool can change a file, run a command or reach the network.
    mutates: bool,
    /// Whether OpenCode itself provides the tool, so the override can name its key.
    built_in: bool,
}

/// Every tool an OpenCode 1.19.4 headless run can offer the model, from its tool registry.
/// `edit`, `write` and `apply_patch` all ask under `edit`. An MCP server's or a plugin's tool asks
/// under its own name, so one made-up name stands for them.
const OPENCODE_TOOLS: [Tool; 19] = [
    Tool { name: "read", key: "read", mutates: false, built_in: true },
    Tool { name: "grep", key: "grep", mutates: false, built_in: true },
    Tool { name: "glob", key: "glob", mutates: false, built_in: true },
    Tool { name: "bash", key: "bash", mutates: true, built_in: true },
    Tool { name: "edit", key: "edit", mutates: true, built_in: true },
    Tool { name: "write", key: "edit", mutates: true, built_in: true },
    Tool { name: "apply_patch", key: "edit", mutates: true, built_in: true },
    Tool { name: "task", key: "task", mutates: true, built_in: true },
    Tool { name: "webfetch", key: "webfetch", mutates: true, built_in: true },
    Tool { name: "websearch", key: "websearch", mutates: true, built_in: true },
    Tool { name: "todowrite", key: "todowrite", mutates: true, built_in: true },
    Tool { name: "skill", key: "skill", mutates: true, built_in: true },
    Tool { name: "question", key: "question", mutates: true, built_in: true },
    Tool { name: "lsp", key: "lsp", mutates: true, built_in: true },
    Tool { name: "plan_exit", key: "plan_exit", mutates: true, built_in: true },
    Tool { name: "execute", key: "execute", mutates: true, built_in: true },
    Tool { name: "an MCP server's tool", key: "github_create_pull_request", mutates: true, built_in: false },
    Tool { name: "a reach outside the project folder", key: "external_directory", mutates: true, built_in: true },
    Tool { name: "a repeated identical call", key: "doom_loop", mutates: true, built_in: true },
];

/// Whether `text` matches an OpenCode permission pattern, where `*` stands for any run of characters.
fn wildcard(text: &str, pattern: &str) -> bool {
    match pattern.split_once('*') {
        None => text == pattern,
        Some((head, rest)) => {
            text.starts_with(head) && (0..=text.len() - head.len()).any(|i| wildcard(&text[head.len() + i..], rest))
        }
    }
}

/// What one level of the override decides for a permission key and a pattern, the way OpenCode
/// does: the rules in the order written, the last one that matches wins, and none is "ask".
fn decide(level: &serde_json::Value, key: &str, pattern: &str) -> String {
    let mut action = "ask".to_string();
    for (rule_key, value) in level.as_object().expect("a level is an object") {
        if !wildcard(key, rule_key) {
            continue;
        }
        match value {
            serde_json::Value::String(a) => action = a.clone(),
            serde_json::Value::Object(patterns) => {
                for (rule_pattern, a) in patterns {
                    if wildcard(pattern, rule_pattern) {
                        action = a.as_str().expect("an action is text").to_string();
                    }
                }
            }
            other => panic!("{rule_key}: {other}"),
        }
    }
    action
}

/// The override's levels: the top level, the plan agent, and the plan agent's legacy `mode` entry,
/// which OpenCode merges into the agent after every configuration file.
fn levels() -> Vec<(&'static str, serde_json::Value)> {
    let config: serde_json::Value = serde_json::from_str(CONFIG).expect("the override is JSON");
    vec![
        ("top level", config["permission"].clone()),
        ("plan agent", config["agent"]["plan"]["permission"].clone()),
        ("plan mode", config["mode"]["plan"]["permission"].clone()),
    ]
}

#[test]
fn the_override_denies_every_tool_that_can_change_a_file_run_a_command_or_reach_the_network() {
    for (level, rules) in levels() {
        for tool in &OPENCODE_TOOLS {
            let action = decide(&rules, tool.key, "*");
            let expected = if tool.mutates { "deny" } else { "allow" };
            assert_eq!(action, expected, "{level}: {}", tool.name);
        }
    }
}

#[test]
fn the_override_names_each_built_in_tool_it_denies_so_a_rule_written_after_its_wildcard_can_t_allow_it() {
    // OpenCode merges files key by key, keeping an earlier file's key order, so a key the override
    // doesn't name could land after its "*" rule and win
    for (level, rules) in levels() {
        for tool in OPENCODE_TOOLS.iter().filter(|tool| tool.built_in && tool.mutates) {
            assert_eq!(rules[tool.key], "deny", "{level}: {}", tool.name);
        }
    }
}

#[test]
fn a_seat_reads_files_in_the_project_but_not_secrets_or_an_mcp_server_s_resources() {
    for (level, rules) in levels() {
        for (pattern, expected) in [
            ("src/main.rs", "allow"),
            ("notes.txt", "allow"),
            (".env", "deny"),
            ("config/.env.local", "deny"),
            (".env.example", "allow"),
            ("mcp:github:*", "deny"),
        ] {
            assert_eq!(decide(&rules, "read", pattern), expected, "{level}: {pattern}");
        }
    }
}

#[test]
fn a_run_starts_in_the_room_s_folder_whatever_folder_quay_s_own_environment_names() {
    // OpenCode takes its folder from an inherited PWD over the folder it was started in
    assert_eq!(Cli::OpenCode.launch().env_remove, ["PWD"]);
}

#[test]
fn quay_reads_an_opencode_run_only_up_to_its_first_stop_then_kills_it() {
    let read_to_the_end = Cli::OpenCode.launch().read_to_the_end.expect("OpenCode never exits by itself");
    assert!(read_to_the_end(FIRST.as_bytes()));
}

#[test]
fn a_run_is_read_to_the_end_once_its_first_stop_has_arrived_whether_or_not_its_reply_parses() {
    // OpenCode never exits, so a reply that fails at its stop fails the turn there and then,
    // not at the turn timeout
    let bad_session = FIRST.replace(SESSION, "ses_short");
    let bad_cost = FIRST.replacen("\"cost\":0}", "\"cost\":-1}", 1);
    for (name, out) in [("first", FIRST), ("empty", EMPTY), ("session", &bad_session), ("cost", &bad_cost)] {
        assert!(read_to_the_end(out.as_bytes()), "{name}");
    }
    assert!(parse(EMPTY.as_bytes()).is_err());
}

#[test]
fn a_run_is_read_to_the_end_at_an_error_event_or_a_whole_line_that_isn_t_json() {
    assert!(read_to_the_end(ERROR.as_bytes()));
    assert!(read_to_the_end(b"not json at all
"));
}

#[test]
fn a_run_short_of_its_first_stop_or_partway_through_a_line_is_not_read_to_the_end() {
    let at = FIRST.find("{\"type\":\"step_finish\"").unwrap();
    assert!(!read_to_the_end(&FIRST.as_bytes()[..at]));
    // A line still arriving is not yet broken JSON
    assert!(!read_to_the_end(BROKEN.trim_end().as_bytes()));
    assert!(!read_to_the_end(b""));
}

#[test]
fn a_first_run_s_reply_session_tokens_and_dollars_are_read_from_the_events_up_to_its_first_stop() {
    // The capture goes on past the stop with a compaction summary and a synthetic "Continue" turn
    let reply = parse(FIRST.as_bytes()).unwrap();
    assert_eq!(reply.text, "The colour is blue. I'll remember the code word HERON.");
    assert_eq!(reply.session_id, SESSION);
    // input + cache read + cache write, and output + reasoning, over the steps up to the stop
    assert_eq!(reply.usage.input_tokens, 295_856 + 1_792);
    assert_eq!(reply.usage.output_tokens, 15 + 57);
    assert_eq!(reply.usage.cost_usd, Some(0.0));
}

#[test]
fn a_resumed_run_keeps_its_session_and_remembers_the_first_run() {
    let reply = parse(RESUMED.as_bytes()).unwrap();
    assert_eq!(reply.text, "You asked me to remember the code word HERON.");
    assert_eq!(reply.session_id, SESSION);
    assert_eq!(reply.usage.input_tokens, 620 + 297_216);
    assert_eq!(reply.usage.output_tokens, 12 + 50);
}

#[test]
fn a_run_that_calls_a_tool_reads_the_step_that_stopped_and_counts_every_step_up_to_it() {
    // The tool step ends in reason "tool-calls", which is not the end of the turn
    let at = TOOLS.find("\"reason\":\"stop\"").unwrap();
    let up_to_tool_step = &TOOLS[..TOOLS[..at].rfind("{\"type\":\"step_start\"").unwrap()];
    assert!(parse(up_to_tool_step.as_bytes()).unwrap_err().contains("ended before its reply"));

    let reply = parse(TOOLS.as_bytes()).unwrap();
    assert!(reply.text.contains("The answer is 42"), "{}", reply.text);
    assert!(!reply.text.contains("End of file"), "the tool's output is not the reply");
    assert_eq!(reply.usage.input_tokens, 442 + 297_600 + 608);
    assert_eq!(reply.usage.output_tokens, 62 + 43 + 204);
}

#[test]
fn text_the_model_wrote_before_a_tool_call_is_not_part_of_the_reply() {
    // The captured tool step has no text of its own, so one is added under the tool step's message
    let tool_message = "msg_2305b5136002JSYGVEfDZ6Fi53";
    let narration = format!(
        "{{\"type\":\"text\",\"sessionID\":\"{SESSION}\",\"part\":{{\"messageID\":\"{tool_message}\",\"type\":\"text\",\"text\":\"Let me read it.\"}}}}\n"
    );
    let at = TOOLS.find("{\"type\":\"tool_use\"").unwrap();
    let with_narration = format!("{}{narration}{}", &TOOLS[..at], &TOOLS[at..]);
    let reply = parse(with_narration.as_bytes()).unwrap();
    assert!(!reply.text.contains("Let me read it."), "{}", reply.text);
}

#[test]
fn a_run_asked_to_use_the_shell_has_no_shell_and_says_so() {
    let reply = parse(SHELL.as_bytes()).unwrap();
    assert_eq!(
        reply.text,
        "I can't run that in plan mode, and I don't have a bash tool available here anyway \u{2014} so the file was not created."
    );
}

#[test]
fn an_empty_reply_is_a_failure() {
    let err = parse(EMPTY.as_bytes()).unwrap_err();
    assert!(err.contains("empty reply"), "{err}");
}

#[test]
fn broken_json_is_a_failure_never_a_guess() {
    let err = parse(BROKEN.as_bytes()).unwrap_err();
    assert!(err.contains("couldn't be read"), "{err}");
    assert!(parse(b"").unwrap_err().contains("printed nothing"));
    assert!(parse(b"not json at all\n").unwrap_err().contains("couldn't be read"));
}

#[test]
fn a_run_that_has_not_reached_its_first_stop_has_no_reply_yet() {
    // The seat runner parses what has arrived at each line end and reads on until the output is
    // read to the end, so a run that never stops runs into the turn timeout
    let at = FIRST.find("{\"type\":\"step_finish\"").unwrap();
    let err = parse(FIRST[..at].as_bytes()).unwrap_err();
    assert!(err.contains("ended before its reply"), "{err}");
}

#[test]
fn a_run_opencode_reports_as_an_error_is_a_failure_that_quotes_it() {
    let err = parse(ERROR.as_bytes()).unwrap_err();
    assert_eq!(err, "OpenCode reported an error: Unexpected server error. Check server logs for details.");
}

#[test]
fn a_session_id_not_in_opencode_s_form_is_refused() {
    for bad in ["../../etc --agent build", "ses_short", "-s", "ses_dcfa7d6cbffetMhChCMWjeMn-X"] {
        let err = parse(FIRST.replace(SESSION, bad).as_bytes()).unwrap_err();
        assert!(err.contains("session id"), "{bad}: {err}");
    }
}

#[test]
fn a_cost_that_is_not_a_dollar_figure_is_refused() {
    let bad = FIRST.replacen("\"cost\":0}", "\"cost\":-1}", 1);
    let err = parse(bad.as_bytes()).unwrap_err();
    assert!(err.contains("cost"), "{err}");
}

#[test]
fn no_run_gets_a_shell_a_permission_bypass_or_the_prompt_as_an_argument() {
    for resume in [None, Some(SESSION)] {
        let cmd = command(&test_input("--agent build --auto", resume));
        assert_eq!(cmd.args.iter().filter(|a| *a == "--agent").count(), 1);
        assert!(cmd.args.iter().all(|a| a != "--auto" && a != "build" && !a.contains("dangerously")));
        assert!(cmd.args.iter().all(|a| !a.contains("--agent build")));
    }
}

/// What OpenCode 1.19.4 printed for `opencode run --format json --agent plan --pure --model
/// opencode/no-such-model-xyz`, run headless as a seat is: one error event, nothing on its error
/// stream, and exit code 1. The model it couldn't find is named only in its server log.
const UNKNOWN_MODEL: &str = include_str!("../fixtures/opencode/unknown_model.jsonl");

#[test]
fn a_run_for_a_model_opencode_can_t_run_names_the_model_the_seat_asked_for() {
    let flags = |f: &[&str]| f.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let reason = parse(UNKNOWN_MODEL.as_bytes()).unwrap_err();
    for asked in [
        flags(&["--model", "opencode/no-such-model-xyz"]),
        flags(&["-m", "opencode/no-such-model-xyz"]),
        flags(&["--model=opencode/no-such-model-xyz"]),
        flags(&["--model", "anthropic/claude-x", "--variant", "high", "-m", "opencode/no-such-model-xyz"]),
    ] {
        assert_eq!(
            failure_notice(&failure_for_seat(&reason, &asked)),
            "OpenCode reported an error: Unexpected server error. Check server logs for details. This seat asked for \
             the model opencode/no-such-model-xyz, and OpenCode couldn't run it. The cause may be that model, such as \
             a name OpenCode doesn't know.",
            "{asked:?}"
        );
    }
    // A seat that named no model, and a failure OpenCode didn't report as an error, read as before
    assert_eq!(failure_for_seat(&reason, &flags(&["--variant", "high"])), reason);
    let printed_nothing = "OpenCode printed nothing.";
    assert_eq!(failure_for_seat(printed_nothing, &flags(&["-m", "opencode/x"])), printed_nothing);
}
