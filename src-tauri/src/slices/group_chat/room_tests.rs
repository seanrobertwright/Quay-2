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
        debate: false,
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
        (input("x", &["claude", "gemini"]), "\"gemini\" can't run a seat yet"),
        (input("x", &["claude", "claude --dangerously-skip-permissions"]), "can't run a seat yet"),
    ];
    for (bad, says) in refused {
        let err = parse_setup(&bad).unwrap_err();
        assert!(err.contains(says), "{err:?} lacks {says:?}");
    }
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
}

#[test]
fn a_seat_can_run_on_pig() {
    let (_, clis) = parse_setup(&input("x", &["pig", "claude"])).unwrap();
    assert_eq!(clis, [Cli::Pig, Cli::Claude]);
}

#[test]
fn a_seat_and_the_synthesizer_can_run_on_antigravity() {
    let (_, clis) = parse_setup(&input("x", &["antigravity", "claude"])).unwrap();
    assert_eq!(clis, [Cli::Antigravity, Cli::Claude]);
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

#[test]
fn the_debate_round_is_off_unless_the_setup_turns_it_on_and_a_room_saved_before_it_had_one_reads_back_off() {
    let sent = |debate: Option<bool>| {
        let mut json = serde_json::json!({ "problem": "x", "participants": [{"cli": "claude"}, {"cli": "claude"}] });
        if let Some(debate) = debate {
            json["debate"] = serde_json::json!(debate);
        }
        let input: SetupInput = serde_json::from_value(json).unwrap();
        parse_setup(&input).unwrap().0.debate
    };
    assert!(!sent(None));
    assert!(!sent(Some(false)));
    assert!(sent(Some(true)));
    // Anything but a boolean is refused at the boundary
    let bad = serde_json::json!({ "problem": "x", "participants": [{"cli": "claude"}, {"cli": "claude"}], "debate": "yes" });
    assert!(serde_json::from_value::<SetupInput>(bad).is_err());
    let saved: RoomSetup = serde_json::from_value(serde_json::json!({ "problem": "x", "roundCap": 2 })).unwrap();
    assert!(!saved.debate);
}

#[test]
fn a_reply_saved_before_debate_replies_reads_back_addressing_no_one_and_only_a_debate_reply_writes_its_targets() {
    let old = serde_json::json!({
        "kind": "reply", "atMs": 1, "phase": "proposals", "round": 0, "seatId": "seat-1", "text": "P",
        "truncated": false, "usage": { "inputTokens": 1, "outputTokens": 1, "costUsd": null }
    });
    let entry: Entry = serde_json::from_value(old.clone()).unwrap();
    assert!(matches!(&entry, Entry::Reply { to, .. } if to.is_empty()));
    // A reply that addressed no one is written as before, so an older Quay still reads it
    let mut written = serde_json::to_value(&entry).unwrap();
    assert!(written.get("to").is_none(), "{written}");
    written["phase"] = serde_json::json!("debate");
    written["to"] = serde_json::json!(["Claude 2"]);
    let debate: Entry = serde_json::from_value(written).unwrap();
    assert!(matches!(&debate, Entry::Reply { phase: Phase::Debate, to, .. } if to == &["Claude 2".to_string()]));
    assert_eq!(serde_json::to_value(&debate).unwrap()["to"], serde_json::json!(["Claude 2"]));
}

#[test]
fn a_draft_saved_before_debate_outcome_reads_back_empty_and_omits_it_when_empty() {
    let old = serde_json::json!({
        "kind": "draft", "atMs": 1, "round": 1, "seatId": "synthesizer", "plan": "## Problem\n\nP",
        "disagreements": "None", "usage": { "inputTokens": 1, "outputTokens": 1, "costUsd": null }
    });
    let entry: Entry = serde_json::from_value(old).unwrap();
    assert!(matches!(&entry, Entry::Draft { debate_outcome, .. } if debate_outcome.is_empty()));
    let mut written = serde_json::to_value(&entry).unwrap();
    assert!(written.get("debateOutcome").is_none(), "{written}");
    written["debateOutcome"] = serde_json::json!("Changed the draft:\n- None");
    let with_outcome: Entry = serde_json::from_value(written).unwrap();
    assert!(matches!(&with_outcome, Entry::Draft { debate_outcome, .. } if debate_outcome == "Changed the draft:\n- None"));
    assert_eq!(serde_json::to_value(&with_outcome).unwrap()["debateOutcome"], serde_json::json!("Changed the draft:\n- None"));
}
