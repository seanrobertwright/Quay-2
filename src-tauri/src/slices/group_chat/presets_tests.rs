//! The preset store's tests, which follow the `SwarmStore` tests: a store over a file in a fresh
//! folder, driven through `list`, `save` and `remove`.

use super::*;
use crate::test_support::TempDir;

/// A store whose file is in a fresh folder, which goes when the `TempDir` drops.
fn temp_store() -> (PresetStore, PathBuf, TempDir) {
    let dir = TempDir::new("group-chat-presets");
    let path = dir.join("group-chat-presets.json");
    (PresetStore::at(path.clone()), path, dir)
}

#[test]
fn a_missing_presets_file_reads_as_no_saved_presets() {
    let (store, path, _dir) = temp_store();
    assert!(!path.exists());

    assert_eq!(store.list().unwrap(), Vec::<GroupChatPreset>::new());
}

fn seat(perspective: &str) -> PresetSeat {
    PresetSeat { perspective: perspective.to_string(), cli: None, flags: String::new() }
}

fn draft(title: &str, seats: Vec<PresetSeat>) -> PresetDraft {
    PresetDraft {
        title: title.to_string(),
        description: "Our usual review".to_string(),
        seats,
        team_cli: Cli::Claude,
        team_flags: "--model opus".to_string(),
        synthesizer: PresetSynthesizer::default(),
        round_cap: 2,
        turn_timeout_minutes: 15,
        budget_usd: Some(12.5),
        debate: false,
    }
}

#[test]
fn a_first_save_stores_the_preset_with_an_id() {
    let (store, _, _dir) = temp_store();
    let mut tester = seat("Testing");
    tester.cli = Some(Cli::Codex);
    tester.flags = "-m o3".to_string();
    let mut team = draft("Our Review", vec![seat("Security"), tester]);
    team.synthesizer = PresetSynthesizer { cli: Some(Cli::Pig), flags: "--thinking high".to_string() };

    let saved = store.save(team.clone()).unwrap();

    assert_eq!(saved.len(), 1);
    assert!(!saved[0].id.is_empty());
    assert_eq!(saved[0].team, team);
    assert_eq!(store.list().unwrap(), saved);
}

#[test]
fn saving_under_an_existing_name_replaces_that_preset_and_keeps_its_id() {
    let (store, _, _dir) = temp_store();
    let first = store.save(draft("Our Review", vec![seat("Security"), seat("Testing")])).unwrap();
    store.save(draft("Other Team", vec![seat("Speed"), seat("Cost")])).unwrap();
    let original_id = first[0].id.clone();

    let mut update = draft("  our review ", vec![seat("Security"), seat("Testing"), seat("Docs")]);
    update.round_cap = 4;
    let saved = store.save(update).unwrap();

    let titles: Vec<&str> = saved.iter().map(|p| p.team.title.as_str()).collect();
    assert_eq!(titles, vec!["our review", "Other Team"]);
    assert_eq!(saved[0].id, original_id);
    assert_eq!(saved[0].team.round_cap, 4);
    assert_eq!(saved[0].team.seats.len(), 3);
    assert_eq!(store.list().unwrap(), saved);
}

#[test]
fn a_blank_name_is_refused_and_nothing_is_written() {
    let (store, path, _dir) = temp_store();

    for blank in ["", "   "] {
        let err = store.save(draft(blank, vec![seat("Security"), seat("Testing")])).unwrap_err();
        assert_eq!(err, "Give the preset a name.");
    }
    assert!(!path.exists());
}

#[test]
fn a_built_in_preset_title_is_refused_in_any_case() {
    let (store, _, _dir) = temp_store();
    store.save(draft("Our Review", vec![seat("Security"), seat("Testing")])).unwrap();

    for taken in ["Codebase Review", "  bug TRIAGE ", "architecture review"] {
        let err = store.save(draft(taken, vec![seat("Security"), seat("Testing")])).unwrap_err();
        assert!(err.contains("built-in preset"), "unexpected error: {err}");
    }
    let titles: Vec<String> = store.list().unwrap().into_iter().map(|p| p.team.title).collect();
    assert_eq!(titles, vec!["Our Review"]);
}

#[test]
fn builtin_titles_match_the_dialog() {
    let source_path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/slices/group-chat/presets.ts");
    let source = std::fs::read_to_string(&source_path).unwrap();
    let dialog_titles: Vec<&str> = source
        .lines()
        .filter_map(|line| line.trim().strip_prefix("builtIn(\""))
        .filter_map(|rest| rest.split("\", \"").nth(1))
        .collect();

    assert_eq!(dialog_titles, BUILTIN_PRESET_TITLES.to_vec());
}

#[test]
fn length_limits_match_the_dialog() {
    let source_path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/slices/group-chat/presets.ts");
    let source = std::fs::read_to_string(&source_path).unwrap();
    let limit = |name: &str| -> usize {
        let prefix = format!("export const {name} = ");
        let line = source.lines().find_map(|line| line.trim().strip_prefix(prefix.as_str()));
        line.unwrap_or_else(|| panic!("presets.ts has no {name}")).trim_end_matches(';').parse().unwrap()
    };

    assert_eq!(limit("MAX_PRESET_TITLE_CHARS"), MAX_TITLE_CHARS);
    assert_eq!(limit("MAX_PRESET_DESCRIPTION_CHARS"), MAX_DESCRIPTION_CHARS);
}

#[test]
fn an_empty_roster_is_refused() {
    let (store, path, _dir) = temp_store();

    let err = store.save(draft("Our Review", Vec::new())).unwrap_err();
    assert!(err.contains("2 to 9"), "unexpected error: {err}");
    assert!(!path.exists());
}

#[test]
fn a_draft_outside_what_a_room_takes_is_refused_with_a_message_and_nothing_is_written() {
    let (store, path, _dir) = temp_store();
    let two = || vec![seat("Security"), seat("Testing")];
    let cases: Vec<(PresetDraft, &str)> = vec![
        (draft("Our Review", vec![seat("A"); 10]), "2 to 9"),
        (draft("Our Review", vec![seat("Solo")]), "2 to 9"),
        (PresetDraft { round_cap: 0, ..draft("Our Review", two()) }, "round cap"),
        (PresetDraft { round_cap: 6, ..draft("Our Review", two()) }, "round cap"),
        (PresetDraft { turn_timeout_minutes: 1, ..draft("Our Review", two()) }, "turn timeout"),
        (PresetDraft { turn_timeout_minutes: 31, ..draft("Our Review", two()) }, "turn timeout"),
        (PresetDraft { budget_usd: Some(0.0), ..draft("Our Review", two()) }, "budget"),
        (PresetDraft { budget_usd: Some(10_000.5), ..draft("Our Review", two()) }, "budget"),
        (draft("Our Review", vec![seat("Security"), seat(&"x".repeat(81))]), "perspective"),
        (draft("Our Review", vec![seat("Security"), seat("two\nlines")]), "perspective"),
        (PresetDraft { team_flags: "--dangerously-skip-permissions".to_string(), ..draft("Our Review", two()) }, "refused"),
        (PresetDraft { title: "x".repeat(81), ..draft("Our Review", two()) }, "name"),
        (PresetDraft { description: "x".repeat(201), ..draft("Our Review", two()) }, "description"),
    ];
    for (bad, expected) in cases {
        let err = store.save(bad).unwrap_err();
        assert!(err.contains(expected), "expected {expected:?} in {err:?}");
    }
    assert!(!path.exists());
}

#[test]
fn a_draft_with_an_unknown_cli_is_refused_where_it_arrives() {
    let parse = |cli: &str| {
        serde_json::from_value::<PresetDraft>(serde_json::json!({
            "title": "Our Review",
            "seats": [{ "perspective": "Security" }, { "perspective": "Testing", "cli": cli }],
            "teamCli": "claude",
            "roundCap": 3,
            "turnTimeoutMinutes": 10,
            "budgetUsd": null,
        }))
    };

    assert!(parse("opencode").is_ok());
    assert!(parse("antigravity").is_ok());
    assert!(parse("notepad").is_err());
}

#[test]
fn remove_deletes_only_the_named_preset() {
    let (store, _, _dir) = temp_store();
    store.save(draft("Our Review", vec![seat("Security"), seat("Testing")])).unwrap();
    let both = store.save(draft("Other Team", vec![seat("Speed"), seat("Cost")])).unwrap();

    let left = store.remove(&both[0].id).unwrap();

    assert_eq!(left, vec![both[1].clone()]);
    assert_eq!(store.list().unwrap(), left);
}

#[test]
fn a_built_in_preset_cannot_be_removed() {
    let (store, _, _dir) = temp_store();
    store.save(draft("Our Review", vec![seat("Security"), seat("Testing")])).unwrap();

    for builtin in ["codebase-review", "architecture-review", "bug-triage"] {
        assert!(store.remove(builtin).is_err());
    }
    assert_eq!(store.list().unwrap().len(), 1);
}

#[test]
fn an_unreadable_presets_file_is_reported_and_left_alone() {
    let (store, path, _dir) = temp_store();
    std::fs::write(&path, "not json").unwrap();

    assert!(store.list().is_err());
    assert!(store.save(draft("Our Review", vec![seat("Security"), seat("Testing")])).is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "not json");
}

#[test]
fn swarm_presets_are_another_catalog_in_another_file() {
    // Tri-Agent Council stays a swarm preset: it is no built-in Group chat preset, so its title is
    // free here, and this store never reads or writes the swarms' file.
    assert!(!BUILTIN_PRESET_TITLES.iter().any(|t| same_name(t, "Tri-Agent Council")));
    let (store, _, _dir) = temp_store();
    assert!(store.save(draft("Tri-Agent Council", vec![seat("Security"), seat("Testing")])).is_ok());
    assert_eq!(PresetStore::new().path.file_name().unwrap(), "group-chat-presets.json");
}

#[test]
fn a_preset_keeps_its_debate_round() {
    let (store, _, _dir) = temp_store();
    let mut team = draft("Debaters", vec![seat("Security"), seat("Testing")]);
    team.debate = true;

    let saved = store.save(team).unwrap();

    assert!(saved[0].team.debate);
    assert!(store.list().unwrap()[0].team.debate);
}

#[test]
fn a_preset_saved_before_the_debate_round_reads_with_it_off() {
    let (store, path, _dir) = temp_store();
    let old = r#"{"presets":[{"id":"custom-1","title":"Our Review","description":"","seats":[{"perspective":"Security"},{"perspective":"Testing"}],"teamCli":"claude","teamFlags":"","synthesizer":{},"roundCap":2,"turnTimeoutMinutes":15,"budgetUsd":null}]}"#;
    std::fs::write(&path, old).unwrap();

    let presets = store.list().unwrap();

    assert_eq!(presets.len(), 1);
    assert!(!presets[0].team.debate);
}

#[test]
fn a_draft_sent_without_the_debate_round_saves_it_off() {
    let (store, _, _dir) = temp_store();
    let mut sent = serde_json::to_value(draft("Our Review", vec![seat("Security"), seat("Testing")])).unwrap();
    sent.as_object_mut().unwrap().remove("debate");

    let saved = store.save(serde_json::from_value(sent).unwrap()).unwrap();

    assert!(!saved[0].team.debate);
}
