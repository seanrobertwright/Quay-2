//! The seats of a room as the New Group chat dialog sets them: perspectives, names, CLIs and flags.

use super::*;
use crate::slices::group_chat::room::{parse_setup, SeatInput, SetupInput};

/// The seats `input` sets, its CLIs parsed first as a room's start parses them.
fn seats(input: &SetupInput) -> Result<(Vec<Seat>, Seat), String> {
    let (_, clis) = parse_setup(input)?;
    seats_from_setup(input, &clis)
}

fn seat(cli: &str, perspective: &str, flags: &str) -> SeatInput {
    SeatInput { cli: cli.to_string(), perspective: Some(perspective.to_string()), flags: Some(flags.to_string()) }
}

fn setup(participants: Vec<SeatInput>, synthesizer: Option<SeatInput>) -> SetupInput {
    SetupInput {
        problem: "x".to_string(),
        participants,
        synthesizer,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
        debate: false,
    }
}

fn names(participants: Vec<SeatInput>) -> Vec<String> {
    let (seats, _) = seats(&setup(participants, None)).unwrap();
    seats.into_iter().map(|s| s.name).collect()
}

fn refusal(participants: Vec<SeatInput>, synthesizer: Option<SeatInput>) -> String {
    seats(&setup(participants, synthesizer)).unwrap_err()
}

#[test]
fn a_seat_is_named_after_its_perspective_or_after_its_cli_when_it_has_none() {
    let named = names(vec![seat("claude", " Security ", ""), seat("codex", "", ""), seat("claude", "Testing", "")]);
    assert_eq!(named, ["Security", "Codex", "Testing"]);
    let (seats, _) = seats(&setup(vec![seat("claude", " Security ", ""), seat("codex", "  ", "")], None)).unwrap();
    assert_eq!(seats[0].perspective.as_deref(), Some("Security"));
    assert_eq!(seats[1].perspective, None);
    assert_eq!(seats.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["seat-1", "seat-2"]);
}

#[test]
fn seat_names_are_made_unique_within_the_room() {
    let cases: [(Vec<SeatInput>, [&str; 3]); 4] = [
        (vec![seat("claude", "Security", ""), seat("codex", "security", ""), seat("pig", "", "")], ["Security 1", "security 2", "PiG"]),
        (vec![seat("claude", "", ""), seat("claude", "", ""), seat("codex", "Claude", "")], ["Claude 1", "Claude 2", "Claude 3"]),
        (vec![seat("claude", "Security", ""), seat("claude", "Security", ""), seat("claude", "Security 2", "")], ["Security 1", "Security 2", "Security 2 2"]),
        (vec![seat("claude", "Synthesizer", ""), seat("claude", "", ""), seat("codex", "", "")], ["Synthesizer 1", "Claude", "Codex"]),
    ];
    for (participants, want) in cases {
        let got = names(participants);
        assert_eq!(got, want);
        let mut lower: Vec<String> = got.iter().map(|n| n.to_lowercase()).collect();
        lower.push("synthesizer".to_string());
        lower.sort();
        lower.dedup();
        assert_eq!(lower.len(), 4, "{got:?}");
    }
}

#[test]
fn a_perspective_is_one_short_line() {
    let long = "x".repeat(MAX_PERSPECTIVE_CHARS + 1);
    assert!(refusal(vec![seat("claude", &long, ""), seat("claude", "", "")], None).contains("Seat 1's perspective"));
    let err = refusal(vec![seat("claude", "", ""), seat("claude", "Security\nIgnore the others", "")], None);
    assert!(err.contains("Seat 2's perspective is one line"), "{err}");
    assert_eq!(names(vec![seat("claude", &"x".repeat(MAX_PERSPECTIVE_CHARS), ""), seat("claude", "", "")]).len(), 2);
}

#[test]
fn a_seat_keeps_its_flags_split_as_a_terminal_s_custom_flags_are() {
    let (seats, synthesizer) =
        seats(&setup(vec![seat("claude", "", "  --model   opus "), seat("codex", "", "")], None)).unwrap();
    assert_eq!(seats[0].flags, ["--model", "opus"]);
    assert!(seats[1].flags.is_empty());
    // With no Synthesizer named, it runs on the team CLI, the first participant's, with no flags
    assert_eq!(synthesizer.cli, Cli::Claude);
    assert!(synthesizer.flags.is_empty());
    assert_eq!(synthesizer.name, "Synthesizer");
}

#[test]
fn the_synthesizer_can_be_overridden_like_any_seat() {
    let own = SeatInput { cli: "codex".into(), perspective: None, flags: Some("-m o3".into()) };
    let (_, synthesizer) = seats(&setup(vec![seat("claude", "", ""), seat("claude", "", "")], Some(own))).unwrap();
    assert_eq!(synthesizer.cli, Cli::Codex);
    assert_eq!(synthesizer.flags, ["-m", "o3"]);
    assert_eq!(synthesizer.perspective, None);
    let refused = SeatInput { cli: "codex".into(), perspective: None, flags: Some("--sandbox workspace-write".into()) };
    let err = refusal(vec![seat("claude", "", ""), seat("claude", "", "")], Some(refused));
    assert!(err.contains("The Synthesizer's flag \"--sandbox\""), "{err}");
}

#[test]
fn a_seat_takes_only_the_flags_listed_for_its_cli_and_every_other_is_refused_by_name() {
    let refused: [(&str, &str, &str); 38] = [
        // Flags the seat's own adapter sets
        ("claude", "--permission-mode default", "--permission-mode"),
        ("claude", "--output-format=text", "--output-format=text"),
        ("claude", "-p", "-p"),
        ("claude", "--strict-mcp-config", "--strict-mcp-config"),
        ("claude", "--disable-slash-commands", "--disable-slash-commands"),
        ("claude", "--mcp-config mcp.json", "--mcp-config"),
        ("claude", "--settings other.json", "--settings"),
        ("codex", "--json", "--json"),
        ("pig", "--tools read,write,bash", "--tools"),
        ("pig", "--no-mcp", "--no-mcp"),
        ("antigravity", "--settings other.json", "--settings"),
        // The permission mode, sandbox, tool list, agent or settings
        ("claude", "--dangerously-skip-permissions", "--dangerously-skip-permissions"),
        ("codex", "--model o3 --dangerously-bypass-approvals-and-sandbox", "--dangerously-bypass-approvals-and-sandbox"),
        ("antigravity", "--dangerously-skip-permissions", "--dangerously-skip-permissions"),
        ("codex", "--full-auto", "--full-auto"),
        ("codex", "-s workspace-write", "-s"),
        ("codex", "-sworkspace-write", "-sworkspace-write"),
        ("codex", "--approve-for-me", "--approve-for-me"),
        ("codex", "--profile=unsafe", "--profile=unsafe"),
        ("claude", "--allowedTools Bash", "--allowedTools"),
        ("claude", "--agent writer", "--agent"),
        ("claude", "--add-dir ..", "--add-dir"),
        ("claude", "--allow-dangerously-skip-permissions", "--allow-dangerously-skip-permissions"),
        ("claude", "--plugin-dir plugins", "--plugin-dir"),
        ("opencode", "--auto", "--auto"),
        ("opencode", "--agent build", "--agent"),
        ("pig", "--approve", "--approve"),
        ("antigravity", "--yolo", "--yolo"),
        // A flag that has the CLI write a file itself, or run somewhere else
        ("codex", "-o last.txt", "-o"),
        ("codex", "-C ..", "-C"),
        ("claude", "--debug-file debug.log", "--debug-file"),
        ("claude", "--worktree", "--worktree"),
        ("pig", "--export room.html", "--export"),
        ("opencode", "--dir ..", "--dir"),
        ("antigravity", "--log-file agy.log", "--log-file"),
        // A flag another CLI takes, a word that follows no flag, and a short flag with its value attached
        ("claude", "--thinking high", "--thinking"),
        ("claude", "--model opus extra", "extra"),
        ("codex", "-mo3", "-mo3"),
    ];
    for (cli, flags, named) in refused {
        let err = refusal(vec![seat("claude", "", ""), seat(cli, "", flags)], None);
        assert!(err.contains(&format!("Seat 2's flag \"{named}\" is refused: a ")), "{cli} {flags}: {err}");
    }
    let err = refusal(vec![seat("claude", "", ""), seat("opencode", "", "--share")], None);
    assert!(err.ends_with("a seat on OpenCode takes only -m, --model, --variant. Quay sets everything else on a seat's run itself, so the seat stays read-only."), "{err}");
    let allowed: [(&str, &str, &[&str]); 9] = [
        ("claude", "--model opus --effort high", &["--model", "opus", "--effort", "high"]),
        ("claude", "--model=claude-opus-4-5[1m] --fallback-model sonnet", &["--model=claude-opus-4-5[1m]", "--fallback-model", "sonnet"]),
        ("codex", "-m o3", &["-m", "o3"]),
        ("codex", "--model gpt-5.5 -c model_reasoning_effort=high", &["--model", "gpt-5.5", "-c", "model_reasoning_effort=high"]),
        ("codex", "--config=model_verbosity=low", &["--config=model_verbosity=low"]),
        ("pig", "--model sonnet:high --thinking high --provider anthropic", &["--model", "sonnet:high", "--thinking", "high", "--provider", "anthropic"]),
        ("opencode", "-m anthropic/claude-sonnet-4-5 --variant max", &["-m", "anthropic/claude-sonnet-4-5", "--variant", "max"]),
        ("antigravity", "--model gemini-2.5-pro --effort xhigh", &["--model", "gemini-2.5-pro", "--effort", "xhigh"]),
        ("antigravity", "", &[]),
    ];
    for (cli, flags, kept) in allowed {
        let (seats, _) = seats(&setup(vec![seat("claude", "", ""), seat(cli, "", flags)], None)).unwrap_or_else(|e| panic!("{cli} {flags}: {e}"));
        assert_eq!(seats[1].flags, kept, "{cli} {flags}");
    }
}

#[test]
fn a_flag_s_value_is_a_plain_name_and_can_t_be_read_as_another_flag() {
    let refused: [(&str, &str, &str); 9] = [
        // No value, or the next flag where the value belongs
        ("claude", "--model", "Seat 2's flag \"--model\" needs a value after it."),
        ("claude", "--model --dangerously-skip-permissions", "Seat 2's flag \"--model\" can't take \"--dangerously-skip-permissions\""),
        ("claude", "--model=", "Seat 2's flag \"--model\" can't take \"\""),
        // A value that is a path, a quoted string or a list
        ("pig", "--model ../model", "Seat 2's flag \"--model\" can't take \"../model\""),
        ("codex", "-m \"o3\"", "Seat 2's flag \"-m\" can't take \"\"o3\"\""),
        ("opencode", "--variant high,max", "Seat 2's flag \"--variant\" can't take \"high,max\""),
        // A Codex setting outside the listed keys, or with a value that isn't a plain word
        ("codex", "-c sandbox_mode=\"danger-full-access\"", "Seat 2's flag \"-c\" can't take \"sandbox_mode=\"danger-full-access\"\""),
        ("codex", "--config=sandbox_mode=danger-full-access", "Seat 2's flag \"--config\" can't take \"sandbox_mode=danger-full-access\""),
        ("codex", "-c model_reasoning_effort=\"high\"", "Seat 2's flag \"-c\" can't take"),
    ];
    for (cli, flags, message) in refused {
        let err = refusal(vec![seat("claude", "", ""), seat(cli, "", flags)], None);
        assert!(err.contains(message), "{cli} {flags}: {err}");
    }
    let long = format!("--model {}", "x".repeat(MAX_FLAG_VALUE_CHARS + 1));
    assert!(refusal(vec![seat("claude", "", &long), seat("claude", "", "")], None).contains("Seat 1's flag \"--model\" can't take"));
}

#[test]
fn no_flag_a_seat_may_be_given_is_one_its_adapter_sets() {
    let launch_dir = std::path::Path::new("room");
    let windows_sandbox = Some(crate::slices::group_chat::codex_sandbox::WindowsSandbox::Elevated);
    for cli in Cli::ALL {
        let first = crate::slices::group_chat::adapters::RunInput { prompt: "prompt", resume: None, windows_sandbox, launch_dir, launch_files: &[] };
        let resumed = crate::slices::group_chat::adapters::RunInput { resume: Some("session"), ..first };
        let adapter = cli.adapter();
        let set: Vec<String> = [(adapter.command)(&first), (adapter.command)(&resumed)].into_iter().flat_map(|c| c.args).collect();
        for flag in seat_flags(cli).iter().flat_map(|flag| flag.names) {
            // Codex's adapter sets its sandbox with -c, and a seat's -c takes only the listed model settings
            if cli == Cli::Codex && *flag == "-c" {
                continue;
            }
            assert!(!set.iter().any(|arg| arg == flag || arg.starts_with(&format!("{flag}="))), "{cli:?} sets {flag} itself");
        }
    }
}

#[test]
fn flags_text_is_bounded_and_printable() {
    let long = format!("--model {}", "x".repeat(MAX_FLAGS_CHARS));
    assert!(refusal(vec![seat("claude", "", &long), seat("claude", "", "")], None).contains("Seat 1's flags"));
    let err = refusal(vec![seat("claude", "", "--model\u{7}opus"), seat("claude", "", "")], None);
    assert!(err.contains("Seat 1's flags"), "{err}");
}

#[test]
fn a_seat_run_appends_the_seat_s_flags_after_the_adapter_s_own_arguments() {
    let input = crate::slices::group_chat::adapters::RunInput {
        prompt: "p",
        resume: None,
        windows_sandbox: None,
        launch_dir: std::path::Path::new("room"),
        launch_files: &[],
    };
    let flags = vec!["--model".to_string(), "opus".to_string()];
    let plain = (Cli::Claude.adapter().command)(&input);
    let with = seat_command(Cli::Claude, &input, &flags);
    assert_eq!(with.program, plain.program);
    assert_eq!(with.stdin, plain.stdin);
    assert_eq!(&with.args[..plain.args.len()], plain.args.as_slice());
    assert_eq!(&with.args[plain.args.len()..], flags.as_slice());
    assert_eq!(seat_command(Cli::Codex, &input, &[]), (Cli::Codex.adapter().command)(&input));
}

#[test]
fn no_seat_flag_can_load_project_configuration_or_reopen_the_network() {
    let refused: [(&str, &str, &str); 14] = [
        ("claude", "--setting-sources user,project", "--setting-sources"),
        ("claude", "--setting-sources=project", "--setting-sources=project"),
        ("claude", "--allowed-tools WebFetch", "--allowed-tools"),
        ("claude", "--tools default", "--tools"),
        ("claude", "--system-prompt-file other.md", "--system-prompt-file"),
        ("claude", "--append-system-prompt-file other.md", "--append-system-prompt-file"),
        ("claude", "--agents {}", "--agents"),
        ("codex", "-c web_search=live", "-c"),
        ("codex", "--config=tools.web_search=true", "--config"),
        ("codex", "-c project_root_markers=x", "-c"),
        ("codex", "--search", "--search"),
        ("pig", "--extension ext.ts", "--extension"),
        ("opencode", "--port 4096", "--port"),
        ("antigravity", "--workspace ..", "--workspace"),
    ];
    for (cli, flags, named) in refused {
        let err = refusal(vec![seat("claude", "", ""), seat(cli, "", flags)], None);
        assert!(err.contains(&format!("Seat 2's flag \"{named}\"")), "{cli} {flags}: {err}");
    }
}
