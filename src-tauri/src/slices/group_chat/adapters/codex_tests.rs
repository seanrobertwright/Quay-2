//! The Codex adapter against output captured from `codex exec --json --sandbox read-only
//! --ignore-user-config -` and its resume (Codex CLI 0.172.0), and from a first run with the
//! Windows sandbox set that ran `git log --oneline -3`. The empty reply and the broken JSON are the
//! captured first run with its message emptied and cut short.

use super::super::{CliCommand, RunInput};
use super::{command, parse};

const FIRST: &str = include_str!("../fixtures/codex/first.jsonl");
const RESUMED: &str = include_str!("../fixtures/codex/resumed.jsonl");
const EMPTY: &str = include_str!("../fixtures/codex/empty.jsonl");
const BROKEN: &str = include_str!("../fixtures/codex/broken.jsonl");
const COMMAND: &str = include_str!("../fixtures/codex/command.jsonl");

const SESSION: &str = "01a22f19-0017-7572-be17-4ab8519247f1";

/// Without a Windows sandbox, a read-only run rejects every command before it starts.
const WINDOWS_SANDBOX: &str = "windows.sandbox=\"unelevated\"";

fn args(cmd: &CliCommand) -> Vec<&str> {
    cmd.args.iter().map(String::as_str).collect()
}

#[test]
fn a_first_run_is_headless_json_in_the_read_only_sandbox_with_the_prompt_on_stdin() {
    let cmd = command(&RunInput { prompt: "Name a colour.\n\"quoted\" & | > text", resume: None });
    assert_eq!(cmd.program, "codex");
    assert_eq!(
        args(&cmd),
        ["exec", "--json", "--sandbox", "read-only", "--ignore-user-config", "-c", WINDOWS_SANDBOX, "-"]
    );
    assert_eq!(cmd.stdin, "Name a colour.\n\"quoted\" & | > text");
}

#[test]
fn a_resumed_run_is_exec_resume_with_its_session_and_the_sandbox_still_read_only() {
    let cmd = command(&RunInput { prompt: "Again.", resume: Some(SESSION) });
    assert_eq!(
        args(&cmd),
        [
            "exec",
            "resume",
            "--json",
            "--ignore-user-config",
            "-c",
            "sandbox_mode=\"read-only\"",
            "-c",
            WINDOWS_SANDBOX,
            SESSION,
            "-"
        ]
    );
    assert_eq!(cmd.stdin, "Again.");
}

#[test]
fn no_run_ever_bypasses_the_sandbox_or_carries_the_prompt_as_an_argument() {
    for resume in [None, Some(SESSION)] {
        let cmd = command(&RunInput { prompt: "--dangerously-bypass-approvals-and-sandbox", resume });
        assert!(cmd.args.iter().all(|a| !a.contains("dangerously") && !a.contains("bypass")));
        assert!(!cmd.args.iter().any(|a| a.contains("workspace-write") || a.contains("danger-full-access")));
    }
}

#[test]
fn a_first_run_s_reply_session_and_tokens_are_read_and_it_is_unpriced() {
    let reply = parse(FIRST.as_bytes()).unwrap();
    assert_eq!(reply.text, "I choose blue.");
    assert_eq!(reply.session_id, SESSION);
    assert_eq!(reply.usage.input_tokens, 27952);
    assert_eq!(reply.usage.output_tokens, 8);
    assert_eq!(reply.usage.cost_usd, None);
}

#[test]
fn a_resumed_run_keeps_its_session() {
    let reply = parse(RESUMED.as_bytes()).unwrap();
    assert!(reply.text.starts_with("Creating `probe.txt` didn"), "{}", reply.text);
    assert_eq!(reply.session_id, SESSION);
    assert_eq!(reply.usage.input_tokens, 55936);
    assert_eq!(reply.usage.output_tokens, 34);
    assert_eq!(reply.usage.cost_usd, None);
}

#[test]
fn a_run_that_ran_a_command_replies_with_its_last_message() {
    let reply = parse(COMMAND.as_bytes()).unwrap();
    assert!(
        reply.text.contains("9f3a896 chore: scratch commit two\nf1fc097 chore: scratch commit one"),
        "{}",
        reply.text
    );
    assert!(!reply.text.contains("quote its output exactly"), "{}", reply.text);
    assert_eq!(reply.session_id, "01a23047-25da-7133-bbc5-4c794add822a");
    assert_eq!(reply.usage.input_tokens, 56158);
    assert_eq!(reply.usage.output_tokens, 177);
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
    assert!(parse(b"not json at all").is_err());
}

#[test]
fn output_that_stops_before_the_turn_completes_is_not_yet_a_reply() {
    let cut: String = FIRST.lines().take(3).map(|l| format!("{l}\n")).collect();
    let err = parse(cut.as_bytes()).unwrap_err();
    assert!(err.contains("didn't complete"), "{err}");
}

#[test]
fn a_failed_turn_is_a_failure_that_says_why() {
    let failed = FIRST.lines().take(2).collect::<Vec<_>>().join("\n")
        + "\n{\"type\":\"error\",\"message\":\"Reconnecting... 1/5\"}\n{\"type\":\"turn.failed\",\"error\":{\"message\":\"You've hit your usage limit.\"}}\n";
    let err = parse(failed.as_bytes()).unwrap_err();
    assert!(err.contains("You've hit your usage limit."), "{err}");
}

#[test]
fn an_error_codex_recovered_from_does_not_fail_the_turn() {
    let recovered = FIRST.replacen("{\"type\":\"turn.started\"}", "{\"type\":\"turn.started\"}\n{\"type\":\"error\",\"message\":\"Reconnecting... 1/5\"}", 1);
    assert_eq!(parse(recovered.as_bytes()).unwrap().text, "I choose blue.");
}

#[test]
fn a_session_id_that_is_not_a_uuid_or_is_missing_is_refused() {
    let bad = FIRST.replace(SESSION, "../../etc --dangerously-bypass-approvals-and-sandbox");
    assert!(parse(bad.as_bytes()).unwrap_err().contains("session id"));
    let missing: String = FIRST.lines().skip(1).map(|l| format!("{l}\n")).collect();
    assert!(parse(missing.as_bytes()).unwrap_err().contains("session id"));
}

#[test]
fn the_reply_is_the_last_message_of_the_turn() {
    let two = FIRST.replacen(
        "{\"type\":\"item.completed\"",
        "{\"type\":\"item.completed\",\"item\":{\"id\":\"item_x\",\"type\":\"agent_message\",\"text\":\"Looking first.\"}}\n{\"type\":\"item.completed\",\"item\":{\"id\":\"item_y\",\"type\":\"command_execution\",\"command\":\"git log\"}}\n{\"type\":\"item.completed\"",
        1,
    );
    assert_eq!(parse(two.as_bytes()).unwrap().text, "I choose blue.");
}
