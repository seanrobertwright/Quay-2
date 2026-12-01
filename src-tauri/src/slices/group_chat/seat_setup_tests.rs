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
fn a_flag_that_could_turn_a_seat_s_read_only_mode_off_is_refused_by_name() {
    let refused: [(&str, &str, &str); 20] = [
        // Flags the seat's own adapter sets
        ("claude", "--permission-mode default", "--permission-mode"),
        ("claude", "--output-format=text", "--output-format=text"),
        ("claude", "-p", "-p"),
        ("codex", "--json", "--json"),
        ("codex", "-c sandbox_mode=\"danger-full-access\"", "-c"),
        ("pig", "--tools read,write,bash", "--tools"),
        ("pig", "--no-mcp", "--no-mcp"),
        ("antigravity", "--settings other.json", "--settings"),
        // Anything starting --dangerously, on any CLI
        ("claude", "--dangerously-skip-permissions", "--dangerously-skip-permissions"),
        ("codex", "--model o3 --dangerously-bypass-approvals-and-sandbox", "--dangerously-bypass-approvals-and-sandbox"),
        ("antigravity", "--dangerously-skip-permissions", "--dangerously-skip-permissions"),
        // The permission mode, sandbox, tool list, agent or settings
        ("codex", "--full-auto", "--full-auto"),
        ("codex", "-s workspace-write", "-s"),
        ("codex", "-sworkspace-write", "-sworkspace-write"),
        ("claude", "--allowedTools Bash", "--allowedTools"),
        ("claude", "--agent writer", "--agent"),
        ("claude", "--add-dir ..", "--add-dir"),
        ("antigravity", "--yolo", "--yolo"),
        ("codex", "--profile=unsafe", "--profile=unsafe"),
        ("claude", "--allow-dangerously-skip-permissions", "--allow-dangerously-skip-permissions"),
    ];
    for (cli, flags, named) in refused {
        let err = refusal(vec![seat("claude", "", ""), seat(cli, "", flags)], None);
        assert!(err.contains(&format!("Seat 2's flag \"{named}\"")), "{cli} {flags}: {err}");
    }
    let allowed = [("claude", "--model opus"), ("codex", "-m o3"), ("pig", "--model sonnet:high --thinking high"), ("antigravity", "--model gemini-2.5-pro")];
    for (cli, flags) in allowed {
        assert!(seats(&setup(vec![seat("claude", "", ""), seat(cli, "", flags)], None)).is_ok(), "{cli} {flags}");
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
