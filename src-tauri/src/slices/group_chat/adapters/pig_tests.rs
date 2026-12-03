//! The PiG adapter against output captured from `pig -p --mode json --tools read,grep,find,ls
//! --no-mcp` (PiG 0.5.1), before the launch line gained `--no-approve`, which leaves out the
//! project's own PiG files and doesn't change what a run prints, with the prompt on standard
//! input. The system prompt in each capture is cut to its preamble and tool list, and the scratch folder's path is replaced. The empty reply is
//! the captured resumed run with the assistant's text emptied, the broken JSON is the captured first
//! run cut off partway through its `agent_end` line, and the error is a captured run on a model the
//! provider doesn't have.

use super::super::{test_input, CliCommand};
use super::{command, parse, spent_on_failure};

const FIRST: &str = include_str!("../fixtures/pig/first.jsonl");
const RESUMED: &str = include_str!("../fixtures/pig/resumed.jsonl");
const EMPTY: &str = include_str!("../fixtures/pig/empty.jsonl");
const BROKEN: &str = include_str!("../fixtures/pig/broken.jsonl");
const ERROR: &str = include_str!("../fixtures/pig/error.jsonl");
const SESSION: &str = "01a22f1b-003a-75ae-8461-484d8591f7f5";

const READ_ONLY: [&str; 7] = ["-p", "--mode", "json", "--tools", "read,grep,find,ls", "--no-mcp", "--no-approve"];

fn args(cmd: &CliCommand) -> Vec<&str> {
    cmd.args.iter().map(String::as_str).collect()
}

#[test]
fn a_first_run_is_headless_json_with_the_read_only_tool_list_no_mcp_and_the_prompt_on_stdin() {
    let cmd = command(&test_input("Name a colour.\n\"quoted\" & | > text", None));
    assert_eq!(cmd.program, "pig");
    assert_eq!(args(&cmd), READ_ONLY);
    assert_eq!(cmd.stdin, "Name a colour.\n\"quoted\" & | > text");
}

#[test]
fn a_resumed_run_names_the_seat_s_session_with_the_flag_that_fails_when_it_is_missing() {
    let cmd = command(&test_input("Again.", Some(SESSION)));
    let mut expected = READ_ONLY.to_vec();
    expected.extend(["--session", SESSION]);
    assert_eq!(args(&cmd), expected);
    assert_eq!(cmd.stdin, "Again.");
}

#[test]
fn no_run_passes_the_flag_that_creates_a_missing_session() {
    // `--session-id` starts a new session under a missing id and exits with success
    for resume in [None, Some(SESSION)] {
        let cmd = command(&test_input("Again.", resume));
        assert!(args(&cmd).iter().all(|a| *a != "--session-id"), "{:?}", cmd.args);
    }
}

#[test]
fn no_run_ever_gets_a_write_tool_or_carries_the_prompt_as_an_argument() {
    for resume in [None, Some(SESSION)] {
        let cmd = command(&test_input("--tools bash,edit,write", resume));
        let tools = cmd.args.iter().position(|a| a == "--tools").expect("a tool list");
        assert_eq!(cmd.args[tools + 1], "read,grep,find,ls");
        assert_eq!(cmd.args.iter().filter(|a| *a == "--tools").count(), 1);
        assert!(cmd.args.iter().any(|a| a == "--no-mcp"));
        assert!(cmd.args.iter().any(|a| a == "--no-approve"));
        assert!(cmd.args.iter().all(|a| a != "--approve" && a != "-a"));
        assert!(cmd.args.iter().all(|a| !a.contains("bash") && !a.contains("dangerously")));
    }
}

#[test]
fn a_first_run_s_reply_session_tokens_and_dollars_are_read() {
    let reply = parse(FIRST.as_bytes()).unwrap();
    assert_eq!(reply.text, "Blue is a calm and classic colour.");
    assert_eq!(reply.session_id, SESSION);
    // input + cacheRead + cacheWrite, as PiG's usage reports them
    assert_eq!(reply.usage.input_tokens, 2 + 22086);
    assert_eq!(reply.usage.output_tokens, 15);
    assert_eq!(reply.usage.cost_usd, Some(0.1384225));
}

#[test]
fn a_resumed_run_keeps_its_session_and_reports_only_its_own_turn() {
    let reply = parse(RESUMED.as_bytes()).unwrap();
    assert_eq!(reply.text, "I named blue before.");
    assert_eq!(reply.session_id, SESSION);
    assert_eq!(reply.usage.input_tokens, 2 + 22086 + 35);
    assert_eq!(reply.usage.output_tokens, 8);
    assert_eq!(reply.usage.cost_usd, Some(0.01147175));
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
fn a_run_cut_off_before_agent_end_has_no_reply_yet() {
    // The seat runner parses what has arrived at each line end, so a run still going must not count
    let at = FIRST.find("{\"type\":\"agent_end\"").unwrap();
    let err = parse(FIRST[..at].as_bytes()).unwrap_err();
    assert!(err.contains("ended"), "{err}");
}

#[test]
fn a_run_pig_reports_as_an_error_is_a_failure_that_quotes_it() {
    let err = parse(ERROR.as_bytes()).unwrap_err();
    assert!(err.contains("PiG reported an error"), "{err}");
    assert!(err.contains("not_found_error"), "{err}");
}

#[test]
fn a_session_id_that_is_not_a_uuid_is_refused() {
    let bad = FIRST.replace(SESSION, "../../etc --tools bash");
    let err = parse(bad.as_bytes()).unwrap_err();
    assert!(err.contains("session id"), "{err}");
}

#[test]
fn a_cost_that_is_not_a_dollar_figure_is_refused() {
    let bad = RESUMED.replace("\"total\":0.01147175", "\"total\":-1");
    let err = parse(bad.as_bytes()).unwrap_err();
    assert!(err.contains("cost"), "{err}");
}

#[test]
fn a_run_that_failed_after_spending_still_reports_what_it_spent() {
    // The captured first run, ended in an error: PiG still reports the run's usage in agent_end
    let failed = FIRST.replace("\"stopReason\":\"stop\"", "\"stopReason\":\"error\"");
    assert!(parse(failed.as_bytes()).is_err());
    let spent = spent_on_failure(failed.as_bytes()).expect("the failed run's usage");
    assert_eq!((spent.input_tokens, spent.output_tokens, spent.cost_usd), (2 + 22086, 15, Some(0.1384225)));
    // The captured error on a model the provider doesn't have spent nothing
    assert_eq!(spent_on_failure(ERROR.as_bytes()).map(|u| u.cost_usd), Some(Some(0.0)));
}

#[test]
fn a_failed_run_with_no_usage_record_or_unreadable_output_reports_none() {
    let at = FIRST.find("{\"type\":\"agent_end\"").unwrap();
    for output in [&FIRST[..at], BROKEN, "", "not json at all\n"] {
        assert_eq!(spent_on_failure(output.as_bytes()), None, "{:?}", &output[..output.len().min(40)]);
    }
    let bad_cost = RESUMED.replace("\"total\":0.01147175", "\"total\":-1");
    assert_eq!(spent_on_failure(bad_cost.as_bytes()), None, "a cost that isn't a dollar figure is never a guess");
}
