//! The Claude adapter against output captured from `claude -p --output-format json --permission-mode
//! plan --strict-mcp-config --disable-slash-commands` (Claude Code 2.1.333), before the seat's
//! launch line gained `--setting-sources user --disallowedTools WebFetch WebSearch` and
//! `--append-system-prompt-file <file>`, which change what a run loads and not what it prints. The
//! empty reply and the broken JSON are the captured first run with its `result` emptied and cut
//! short.

use std::path::Path;

use super::super::{test_input, CliCommand, RunInput};
use super::{command, launch_files, parse, INSTRUCTIONS_FILE};
use crate::test_support::TempDir;

const FIRST: &str = include_str!("../fixtures/claude/first.json");
const RESUMED: &str = include_str!("../fixtures/claude/resumed.json");
const EMPTY: &str = include_str!("../fixtures/claude/empty.json");
const BROKEN: &str = include_str!("../fixtures/claude/broken.json");
const SESSION: &str = "b4a17d85-8fe0-4d61-8021-38201493d586";

fn args(cmd: &CliCommand) -> Vec<&str> {
    cmd.args.iter().map(String::as_str).collect()
}

#[test]
fn a_first_run_is_headless_json_in_plan_mode_with_the_prompt_on_stdin() {
    let cmd = command(&test_input("Name a colour.\n\"quoted\" & | > text", None));
    assert_eq!(cmd.program, "claude");
    assert_eq!(
        args(&cmd),
        [
            "-p",
            "--output-format",
            "json",
            "--permission-mode",
            "plan",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--setting-sources",
            "user",
            "--disallowedTools",
            "WebFetch",
            "WebSearch",
        ]
    );
    assert_eq!(cmd.stdin, "Name a colour.\n\"quoted\" & | > text");
}

#[test]
fn a_run_with_project_instructions_names_their_file_first_run_and_resumed() {
    let file = Path::new("room").join(INSTRUCTIONS_FILE);
    let file_arg = file.to_string_lossy().into_owned();
    let first = RunInput { instructions: Some(&file), ..test_input("Hi.", None) };
    assert_eq!(
        args(&command(&first)),
        [
            "-p",
            "--output-format",
            "json",
            "--permission-mode",
            "plan",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--setting-sources",
            "user",
            "--disallowedTools",
            "WebFetch",
            "WebSearch",
            "--append-system-prompt-file",
            file_arg.as_str(),
        ]
    );
    let resumed = RunInput { instructions: Some(&file), ..test_input("Again.", Some(SESSION)) };
    let resumed_cmd = command(&resumed);
    let resumed_args = args(&resumed_cmd);
    assert_eq!(resumed_args[12..], ["--append-system-prompt-file", file_arg.as_str(), "--resume", SESSION]);
}

#[test]
fn the_instructions_file_is_built_in_the_room_folder_from_the_project_s_claude_md() {
    let project = TempDir::new("gc-project");
    let room = TempDir::new("gc-room");
    assert!(launch_files(&room, &project).is_empty(), "a project with no CLAUDE.md gets no file");
    std::fs::write(project.join("CLAUDE.md"), "Root.\n@AGENTS.md\n").unwrap();
    std::fs::write(project.join("AGENTS.md"), "The fact is 42.\n").unwrap();
    let files = launch_files(&room, &project);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, room.join(INSTRUCTIONS_FILE));
    assert!(files[0].instructions);
    assert!(files[0].body.contains("The fact is 42."), "{}", files[0].body);
}

#[test]
fn a_resumed_run_adds_resume_and_its_session_id() {
    let cmd = command(&test_input("Again.", Some(SESSION)));
    assert_eq!(
        args(&cmd),
        [
            "-p",
            "--output-format",
            "json",
            "--permission-mode",
            "plan",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--setting-sources",
            "user",
            "--disallowedTools",
            "WebFetch",
            "WebSearch",
            "--resume",
            SESSION,
        ]
    );
    assert_eq!(cmd.stdin, "Again.");
}

#[test]
fn no_run_ever_skips_permissions_loosens_setup_or_carries_the_prompt_as_an_argument() {
    for resume in [None, Some(SESSION)] {
        let cmd = command(&test_input("--dangerously-skip-permissions", resume));
        assert!(cmd.args.iter().all(|a| !a.contains("dangerously") && !a.contains("bypass")));
        for forbidden in [
            "--dangerously-skip-permissions",
            "--mcp-config",
            "--safe-mode",
            "--bare",
            "--settings",
            "--allowedTools",
            "--allowed-tools",
            "--add-dir",
            "--plugin-dir",
            "--agents",
        ] {
            assert!(!cmd.args.iter().any(|a| a == forbidden), "unexpected {forbidden} in {:?}", cmd.args);
        }
    }
}

#[test]
fn a_first_run_s_reply_session_and_usage_are_read() {
    let reply = parse(FIRST.as_bytes()).unwrap();
    assert_eq!(reply.text, "Blue is a colour.");
    assert_eq!(reply.session_id, SESSION);
    assert_eq!(reply.usage.input_tokens, 2 + 29998 + 17376);
    assert_eq!(reply.usage.output_tokens, 10);
    assert_eq!(reply.usage.cost_usd, Some(0.2436672));
}

#[test]
fn a_resumed_run_keeps_its_session() {
    let reply = parse(RESUMED.as_bytes()).unwrap();
    assert_eq!(reply.text, "The colour I named before was blue.");
    assert_eq!(reply.session_id, SESSION);
    assert_eq!(reply.usage.output_tokens, 12);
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
fn a_reply_claude_marks_as_an_error_is_a_failure() {
    let errored = FIRST.replace("\"is_error\":false", "\"is_error\":true").replace("Blue is a colour.", "Credit balance is too low");
    let err = parse(errored.as_bytes()).unwrap_err();
    assert!(err.contains("Credit balance is too low"), "{err}");
}

#[test]
fn a_session_id_that_is_not_a_uuid_is_refused() {
    let bad = FIRST.replace(SESSION, "../../etc --dangerously-skip-permissions");
    let err = parse(bad.as_bytes()).unwrap_err();
    assert!(err.contains("session id"), "{err}");
}
