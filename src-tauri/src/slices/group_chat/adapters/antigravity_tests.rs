//! The Antigravity adapter against output captured from `agy -p <prompt> --output-format json
//! --settings <file>` (Antigravity CLI 1.5.20), run in an empty scratch folder with a settings file
//! that denies `write_file(*)`. The first run's prompt was `-`, which showed that `-p` takes its
//! prompt as its value and doesn't read standard input. The write-refused reply is a captured run
//! asked to create a file, with the scratch folder's path replaced. The empty reply is the captured
//! first run with its response emptied, the denied action is a captured run with its response
//! emptied and a `denied_actions` list added (no capture printed one; the research note saw one and
//! didn't record its shape), and the broken JSON is the captured first run cut short.

use std::path::Path;

use super::super::{CliCommand, LaunchFile, RunInput};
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

#[test]
fn a_first_run_is_print_mode_json_with_the_room_s_deny_settings_and_the_prompt_as_p_s_value() {
    let prompt = "Name a colour.\n\"quoted\" & | > text";
    let cmd = command(&RunInput { prompt, resume: None, windows_sandbox: None, launch_dir: room_dir() });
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
    let cmd = command(&RunInput { prompt: "Again.", resume: Some(SESSION), windows_sandbox: None, launch_dir: room_dir() });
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
        let cmd = command(&RunInput { prompt, resume, windows_sandbox: None, launch_dir: room_dir() });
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
    let LaunchFile { path, body } = settings_file(room_dir());
    assert_eq!(path, room_dir().join(SETTINGS_FILE));
    let settings: serde_json::Value = serde_json::from_str(&body).unwrap();
    let deny: Vec<&str> = settings["permissions"]["deny"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    assert!(deny.contains(&"write_file(*)"), "{deny:?}");
    assert!(deny.contains(&"mcp(*)"), "{deny:?}");
}

#[test]
fn the_settings_allow_read_only_git_commands_by_explicit_rule_and_nothing_that_writes() {
    let body = settings_file(room_dir()).body;
    let settings: serde_json::Value = serde_json::from_str(&body).unwrap();
    let allow: Vec<&str> = settings["permissions"]["allow"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    assert!(!allow.is_empty());
    for rule in &allow {
        assert!(rule.starts_with("command(regex:git ("), "{rule}");
        // No shell operator can join a second command to an allowed one, or redirect its output
        assert!(rule.contains("[^>|;&$<`\\r\\n]"), "{rule}");
        for writes in ["commit", "push", "checkout", "reset", "add", "rm", "apply", "stash"] {
            assert!(!rule.contains(&format!("|{writes}|")) && !rule.contains(&format!("({writes}|")), "{rule} allows {writes}");
        }
    }
    let all = allow.join(" ");
    for reads in ["log", "show", "diff", "status", "blame", "ls-files"] {
        assert!(all.contains(reads), "{reads} isn't allowed");
    }
    assert!(!body.contains("command(*)"), "a command rule for everything would allow writes through the shell");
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
