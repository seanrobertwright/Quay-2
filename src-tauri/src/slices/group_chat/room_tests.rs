//! The parsers at the room's boundary: its id, and the setup the tab sends.

use super::*;

#[test]
fn a_room_id_is_only_a_hyphenated_lower_case_uuid() {
    let made = RoomId::new().to_string();
    assert_eq!(RoomId::parse(&made).unwrap().to_string(), made);
    for bad in [
        "",
        "..",
        "../state.json",
        r"C:\Windows",
        "0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e6f/..",
        "0193D1F2-7A6B-4C8D-9E0F-1A2B3C4D5E6F",
        "0193d1f27a6b4c8d9e0f1a2b3c4d5e6f",
        "{0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e6f}",
        "urn:uuid:0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e6f",
    ] {
        assert!(RoomId::parse(bad).is_err(), "{bad:?} was taken");
    }
}

fn input(problem: &str, clis: &[&str]) -> SetupInput {
    SetupInput {
        problem: problem.to_string(),
        participants: clis.iter().map(|cli| SeatInput { cli: cli.to_string(), ..Default::default() }).collect(),
        synthesizer: None,
        round_cap: None,
        budget: None,
        turn_timeout_minutes: None,
    }
}

#[test]
fn a_setup_is_parsed_against_the_ranges_a_room_allows() {
    let (setup, clis) = parse_setup(&input("  Why is it slow?\n", &["claude", "claude"])).unwrap();
    assert_eq!(setup.problem, "Why is it slow?");
    assert_eq!(clis, [Cli::Claude, Cli::Claude]);
    assert_eq!(parse_setup(&input("x", &["claude"; 9])).unwrap().1.len(), 9);

    let refused = [
        (input("   ", &["claude", "claude"]), "Write the problem"),
        (input(&"x".repeat(MAX_PROBLEM_CHARS + 1), &["claude", "claude"]), "at most 20000"),
        (input("x", &["claude"]), "2 to 9 participant seats, not 1"),
        (input("x", &["claude"; 10]), "not 10"),
        (input("x", &["claude", "opencode"]), "\"opencode\" can't run a seat yet"),
        (input("x", &["claude", "claude --dangerously-skip-permissions"]), "can't run a seat yet"),
    ];
    for (bad, says) in refused {
        let err = parse_setup(&bad).unwrap_err();
        assert!(err.contains(says), "{err:?} lacks {says:?}");
    }
}

#[test]
fn seats_are_named_after_their_cli_and_numbered_when_they_share_it() {
    let names: Vec<String> = seats_for(&[Cli::Claude, Cli::Claude]).into_iter().map(|s| s.name).collect();
    assert_eq!(names, ["Claude 1", "Claude 2"]);
    let ids: Vec<String> = seats_for(&[Cli::Claude, Cli::Claude]).into_iter().map(|s| s.id).collect();
    assert_eq!(ids, ["seat-1", "seat-2"]);
}

#[test]
fn the_synthesizer_runs_on_the_team_cli_unless_the_setup_names_a_cli_it_can_run_on() {
    let team = input("x", &["claude", "claude"]);
    assert_eq!(synthesizer_cli(&team, &[Cli::Claude, Cli::Claude]), Ok(Cli::Claude));
    let own = SetupInput { synthesizer: Some(SeatInput { cli: "claude".into(), ..Default::default() }), ..team.clone() };
    assert_eq!(synthesizer_cli(&own, &[Cli::Claude, Cli::Claude]), Ok(Cli::Claude));
    let refused = SetupInput { synthesizer: Some(SeatInput { cli: "gemini".into(), ..Default::default() }), ..team };
    assert!(synthesizer_cli(&refused, &[Cli::Claude]).unwrap_err().contains("\"gemini\" can't run the Synthesizer"));
    assert_eq!(synthesizer_seat(Cli::Claude).name, "Synthesizer");
}

#[test]
fn a_seat_can_run_on_codex() {
    let (_, clis) = parse_setup(&input("x", &["codex", "claude", "codex"])).unwrap();
    assert_eq!(clis, [Cli::Codex, Cli::Claude, Cli::Codex]);
    let names: Vec<String> = seats_for(&clis).into_iter().map(|s| s.name).collect();
    assert_eq!(names, ["Codex 1", "Claude", "Codex 2"]);
}

#[test]
fn a_seat_can_run_on_pig() {
    let (_, clis) = parse_setup(&input("x", &["pig", "claude"])).unwrap();
    assert_eq!(clis, [Cli::Pig, Cli::Claude]);
    let names: Vec<String> = seats_for(&[Cli::Pig, Cli::Pig, Cli::Claude]).into_iter().map(|s| s.name).collect();
    assert_eq!(names, ["PiG 1", "PiG 2", "Claude"]);
}

#[test]
fn a_seat_and_the_synthesizer_can_run_on_antigravity() {
    let (_, clis) = parse_setup(&input("x", &["antigravity", "claude"])).unwrap();
    assert_eq!(clis, [Cli::Antigravity, Cli::Claude]);
    let names: Vec<String> = seats_for(&[Cli::Antigravity, Cli::Antigravity]).into_iter().map(|s| s.name).collect();
    assert_eq!(names, ["Antigravity 1", "Antigravity 2"]);
    let own = SetupInput { synthesizer: Some(SeatInput { cli: "antigravity".into(), ..Default::default() }), ..input("x", &["claude", "claude"]) };
    assert_eq!(synthesizer_cli(&own, &[Cli::Claude, Cli::Claude]), Ok(Cli::Antigravity));
}

#[test]
fn the_round_cap_defaults_to_3_and_is_parsed_from_1_to_5() {
    let with_cap = |cap: Option<serde_json::Value>| SetupInput { round_cap: cap, ..input("x", &["claude", "claude"]) };
    assert_eq!(parse_setup(&with_cap(None)).unwrap().0.round_cap, 3);
    for cap in 1..=5 {
        assert_eq!(parse_setup(&with_cap(Some(serde_json::json!(cap)))).unwrap().0.round_cap, cap);
    }
    let refused = [
        serde_json::json!(0),
        serde_json::json!(6),
        serde_json::json!(-1),
        serde_json::json!(2.5),
        serde_json::json!("3"),
        serde_json::json!(true),
        serde_json::json!(u64::MAX),
    ];
    for bad in refused {
        let err = parse_setup(&with_cap(Some(bad.clone()))).unwrap_err();
        assert!(err.contains("The round cap is a whole number of rounds from 1 to 5"), "{bad}: {err:?}");
    }
    // The tab can leave it out, and a JSON null is the same as leaving it out
    let sent: SetupInput = serde_json::from_value(serde_json::json!({
        "problem": "x", "participants": [{"cli": "claude"}, {"cli": "claude"}], "roundCap": 4
    }))
    .unwrap();
    assert_eq!(parse_setup(&sent).unwrap().0.round_cap, 4);
    let unset: SetupInput = serde_json::from_value(serde_json::json!({
        "problem": "x", "participants": [{"cli": "claude"}, {"cli": "claude"}], "roundCap": null
    }))
    .unwrap();
    assert_eq!(parse_setup(&unset).unwrap().0.round_cap, 3);
}

#[test]
fn a_room_saved_before_it_had_a_round_cap_reads_back_with_the_default() {
    let setup: RoomSetup = serde_json::from_value(serde_json::json!({ "problem": "x" })).unwrap();
    assert_eq!(setup.round_cap, 3);
}
