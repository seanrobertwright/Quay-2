//! The Codex adapter against output captured from `codex exec --json --sandbox read-only
//! --ignore-user-config -` and its resume (Codex CLI 0.172.0), and from a first run with the
//! Windows sandbox set that ran `git log --oneline -3`, before the launch line gained the `-c`
//! overrides that turn off web search, apps, plugins, the browser and hooks, which change the tools
//! a run has and not what it prints. The empty reply and the broken JSON are the captured first run
//! with its message emptied and cut short.

use std::path::Path;

use super::super::{CliCommand, RunInput};
use super::{command, command_for, parse};
use crate::slices::group_chat::codex_sandbox::WindowsSandbox;

const FIRST: &str = include_str!("../fixtures/codex/first.jsonl");
const RESUMED: &str = include_str!("../fixtures/codex/resumed.jsonl");
const EMPTY: &str = include_str!("../fixtures/codex/empty.jsonl");
const BROKEN: &str = include_str!("../fixtures/codex/broken.jsonl");
const COMMAND: &str = include_str!("../fixtures/codex/command.jsonl");

const SESSION: &str = "01a22f19-0017-7572-be17-4ab8519247f1";

fn args(cmd: &CliCommand) -> Vec<&str> {
    cmd.args.iter().map(String::as_str).collect()
}

/// The Windows sandbox override each mode gives, as Codex reads it from `-c`.
const MODES: [(WindowsSandbox, &str); 3] = [
    (WindowsSandbox::Elevated, "windows.sandbox=\"elevated\""),
    (WindowsSandbox::Unelevated, "windows.sandbox=\"unelevated\""),
    (WindowsSandbox::Mxc, "windows.sandbox=\"mxc\""),
];

/// The overrides every run carries that take away web search, the apps connector's web tool, plugins,
/// the browser and hooks.
const NO_NETWORK: [&str; 10] = [
    "-c",
    "web_search=\"disabled\"",
    "-c",
    "features.apps=false",
    "-c",
    "features.plugins=false",
    "-c",
    "features.browser_use=false",
    "-c",
    "features.hooks=false",
];

/// `head`, then `NO_NETWORK`, then `tail`.
fn line<'a>(head: &[&'a str], tail: &[&'a str]) -> Vec<&'a str> {
    head.iter().chain(NO_NETWORK.iter()).chain(tail.iter()).copied().collect()
}

fn first(mode: Option<WindowsSandbox>) -> RunInput<'static> {
    RunInput { prompt: "Name a colour.\n\"quoted\" & | > text", resume: None, windows_sandbox: mode, launch_dir: Path::new("room"), instructions: None }
}

fn resumed(mode: Option<WindowsSandbox>) -> RunInput<'static> {
    RunInput { prompt: "Again.", resume: Some(SESSION), windows_sandbox: mode, launch_dir: Path::new("room"), instructions: None }
}

#[test]
fn a_first_run_on_windows_is_headless_json_in_the_read_only_sandbox_under_the_room_s_mode() {
    for (mode, sandbox) in MODES {
        let cmd = command_for(&first(Some(mode)), true);
        assert_eq!(cmd.program, "codex");
        assert_eq!(args(&cmd), line(&["exec", "--json", "--sandbox", "read-only", "--ignore-user-config"], &["-c", sandbox, "-"]));
        assert_eq!(cmd.stdin, "Name a colour.\n\"quoted\" & | > text");
    }
}

#[test]
fn a_resumed_run_on_windows_keeps_its_session_the_read_only_sandbox_and_the_room_s_mode() {
    for (mode, sandbox) in MODES {
        let cmd = command_for(&resumed(Some(mode)), true);
        assert_eq!(
            args(&cmd),
            line(&["exec", "resume", "--json", "--ignore-user-config", "-c", "sandbox_mode=\"read-only\""], &["-c", sandbox, SESSION, "-"])
        );
        assert_eq!(cmd.stdin, "Again.");
    }
}

#[test]
fn a_room_with_no_mode_passes_no_windows_sandbox_override() {
    assert_eq!(
        args(&command_for(&first(None), true)),
        line(&["exec", "--json", "--sandbox", "read-only", "--ignore-user-config"], &["-"])
    );
    assert_eq!(
        args(&command_for(&resumed(None), true)),
        line(&["exec", "resume", "--json", "--ignore-user-config", "-c", "sandbox_mode=\"read-only\""], &[SESSION, "-"])
    );
}

#[test]
fn off_windows_no_run_passes_a_windows_sandbox_override_whatever_the_room_s_mode() {
    for mode in [None, Some(WindowsSandbox::Elevated), Some(WindowsSandbox::Unelevated), Some(WindowsSandbox::Mxc)] {
        assert_eq!(
            args(&command_for(&first(mode), false)),
            line(&["exec", "--json", "--sandbox", "read-only", "--ignore-user-config"], &["-"])
        );
        let resumed = command_for(&resumed(mode), false);
        assert!(resumed.args.iter().all(|a| !a.contains("windows")), "{:?}", resumed.args);
    }
}

#[test]
fn the_command_a_seat_runs_takes_the_platform_quay_runs_on() {
    let cmd = command(&first(Some(WindowsSandbox::Elevated)));
    assert_eq!(cmd.args.iter().any(|a| a.starts_with("windows.sandbox=")), cfg!(windows));
}

#[test]
fn no_run_ever_bypasses_the_sandbox_or_carries_the_prompt_as_an_argument() {
    for resume in [None, Some(SESSION)] {
        for mode in [None, Some(WindowsSandbox::Unelevated)] {
            let input = RunInput { prompt: "--dangerously-bypass-approvals-and-sandbox", resume, windows_sandbox: mode, launch_dir: Path::new("room"), instructions: None };
            let cmd = command_for(&input, true);
            assert!(cmd.args.iter().all(|a| !a.contains("dangerously") && !a.contains("bypass")));
            assert!(!cmd.args.iter().any(|a| a.contains("workspace-write") || a.contains("danger-full-access")));
            assert!(cmd.args.contains(&"--ignore-user-config".to_string()));
        }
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
