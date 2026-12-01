//! The OpenCode adapter against output captured from `opencode run --format json --agent plan
//! --pure` (OpenCode 1.19.4), with the prompt on standard input and `OPENCODE_CONFIG_CONTENT`
//! denying `bash` and `edit`. Each capture ran until a few seconds after its first `step_finish`
//! with reason `stop`, when it was killed: OpenCode never exited by itself. The scratch folder's
//! path is replaced. The empty reply is the captured first run with the reply's text emptied, the
//! broken JSON is the captured first run cut off partway through its `step_finish` line, and the
//! error is a captured run that loaded the operator's plugins and failed with a server error.

use super::super::{Cli, CliCommand, RunInput};
use super::{command, parse, read_to_the_end, CONFIG};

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
    let cmd = command(&RunInput { prompt: "Name a colour.\n\"quoted\" & | > text", resume: None });
    assert_eq!(cmd.program, "opencode");
    assert_eq!(args(&cmd), READ_ONLY);
    assert_eq!(cmd.stdin, "Name a colour.\n\"quoted\" & | > text");
}

#[test]
fn a_resumed_run_adds_the_seat_s_session_id() {
    let cmd = command(&RunInput { prompt: "Again.", resume: Some(SESSION) });
    let mut expected = READ_ONLY.to_vec();
    expected.extend(["-s", SESSION]);
    assert_eq!(args(&cmd), expected);
    assert_eq!(cmd.stdin, "Again.");
}

#[test]
fn every_run_is_launched_with_a_config_override_that_denies_the_shell_and_file_edits() {
    let launch = Cli::OpenCode.launch();
    assert_eq!(launch.env, [("OPENCODE_CONFIG_CONTENT", CONFIG)]);
    let config: serde_json::Value = serde_json::from_str(CONFIG).expect("the override is JSON");
    assert_eq!(config["permission"]["bash"], "deny");
    assert_eq!(config["permission"]["edit"], "deny");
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
        let cmd = command(&RunInput { prompt: "--agent build --auto", resume });
        assert_eq!(cmd.args.iter().filter(|a| *a == "--agent").count(), 1);
        assert!(cmd.args.iter().all(|a| a != "--auto" && a != "build" && !a.contains("dangerously")));
        assert!(cmd.args.iter().all(|a| !a.contains("--agent build")));
    }
}
