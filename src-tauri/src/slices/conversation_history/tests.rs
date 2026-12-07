use super::capture;
use super::store::*;
use crate::slices::bridge::models::Envelope;
use crate::slices::pty::models::{ALL_RUN_KINDS, ClaudeStatus, RunKind, test_terminal};
use crate::test_support::TempDir;

fn conversation(id: &str, folder: &str) -> Conversation {
    Conversation {
        id: id.into(),
        folder: folder.into(),
        title: "A2A".into(),
        source: "a2a".into(),
        notice: "Capture starts here".into(),
        started_at: 1_000,
    }
}
fn entry(key: &str, at: i64) -> Entry {
    Entry {
        id: 0,
        key: key.into(),
        at,
        speaker: "Ada".into(),
        participant: "ada".into(),
        recipient: "bob".into(),
        detail: "Direct message".into(),
        content: "Hello Bob".into(),
        chars: 0,
    }
}

#[test]
fn history_survives_restart_deduplicates_source_events_and_isolates_folders() {
    let dir = TempDir::new("conversation-history");
    let path = dir.join("history.sqlite");
    let mut store = Store::open(&path, 1_000).unwrap();
    store
        .record(&conversation("a", "project"), &entry("one", 1_000), 1_000)
        .unwrap();
    store
        .record(&conversation("a", "project"), &entry("one", 1_000), 1_000)
        .unwrap();
    store
        .record(&conversation("b", "worktree"), &entry("two", 1_000), 1_000)
        .unwrap();
    drop(store);
    let store = Store::open(&path, 1_000).unwrap();
    let page = store.page("a", None, "").unwrap();
    assert_eq!(page.len(), 1);
    assert_eq!(page[0].content, "Hello Bob");
    assert_eq!(store.page("b", None, "").unwrap()[0].key, "two");
}

#[test]
fn smaller_limits_need_a_fresh_decision_and_successful_export() {
    let dir = TempDir::new("history-export");
    let path = dir.join("history.sqlite");
    let mut store = Store::open(&path, DAY * 3).unwrap();
    store
        .record(&conversation("a", "project"), &entry("old", DAY), DAY * 3)
        .unwrap();
    store
        .record(
            &conversation("a", "project"),
            &entry("new", DAY * 3),
            DAY * 3,
        )
        .unwrap();
    let limits = Limits {
        days: 1,
        bytes: 1073741824,
    };
    let preview = store.preview(limits, DAY * 3).unwrap();
    assert_eq!(preview.entries, 1);
    assert!(
        store
            .apply(&preview.token, Some(&dir.join("absent/export.md")))
            .is_err()
    );
    assert_eq!(store.limits().unwrap().days, 90);
    assert_eq!(store.page("a", None, "").unwrap().len(), 2);
    store
        .record(
            &conversation("a", "project"),
            &entry("arrival", DAY * 3),
            DAY * 3,
        )
        .unwrap();
    assert!(store.apply(&preview.token, None).is_err());
    let preview = store.preview(limits, DAY * 3).unwrap();
    store
        .apply(&preview.token, Some(&dir.join("export.md")))
        .unwrap();
    let markdown = std::fs::read_to_string(dir.join("export.md")).unwrap();
    assert_eq!(
        markdown.matches("Hello Bob").count(),
        3,
        "export includes retained context, not only the old entry"
    );
    drop(store);
    let store = Store::open(&path, DAY * 3).unwrap();
    assert_eq!(store.limits().unwrap().days, 1);
    assert_eq!(store.page("a", None, "").unwrap().len(), 2);
    assert!(store.conversation("a").unwrap().notice.contains("removed"));
}

#[test]
fn ten_thousand_equal_time_entries_page_without_duplicates_and_large_content_is_chunked() {
    let dir = TempDir::new("history-pages");
    let mut store = Store::open(&dir.join("history.sqlite"), 1000).unwrap();
    for i in 0..10_000 {
        store
            .record(
                &conversation("a", "project"),
                &entry(&format!("source-{i}"), 1000),
                1000,
            )
            .unwrap();
    }
    let mut large = entry("large", 1000);
    large.content = "界".repeat(10_000);
    store
        .record(&conversation("a", "project"), &large, 1000)
        .unwrap();
    let latest = store.page("a", None, "ada").unwrap();
    assert_eq!(latest.len(), 40);
    assert_eq!(latest.last().unwrap().content.chars().count(), 2048);
    assert_eq!(latest.last().unwrap().chars, 10_000);
    assert_eq!(
        store
            .chunk("a", latest.last().unwrap().id, 2048)
            .unwrap()
            .chars()
            .count(),
        2048
    );
    store
        .record(&conversation("a", "project"), &entry("live", 1000), 1000)
        .unwrap();
    let mut ids: std::collections::HashSet<i64> = latest.iter().map(|e| e.id).collect();
    let mut before = Some((latest[0].at, latest[0].id));
    loop {
        let page = store.page("a", before, "bob").unwrap();
        if page.is_empty() {
            break;
        }
        assert!(page.len() <= 40);
        before = Some((page[0].at, page[0].id));
        for e in page {
            assert!(ids.insert(e.id), "duplicate page entry");
        }
    }
    assert_eq!(ids.len(), 10_001);
    assert_eq!(store.page("a", None, "nobody").unwrap().len(), 0);
}

#[test]
fn expiry_is_per_entry_and_storage_is_shared_physically_reclaimed_and_oldest_first() {
    let dir = TempDir::new("history-retention");
    let path = dir.join("history.sqlite");
    let mut store = Store::open(&path, DAY * 100).unwrap();
    let mut large = entry("first", DAY * 100);
    large.content = "x".repeat(100_000);
    store
        .record(&conversation("a", "project"), &large, DAY * 100)
        .unwrap();
    large.key = "second".into();
    large.at += 1;
    store
        .record(&conversation("b", "worktree"), &large, DAY * 100)
        .unwrap();
    let before = std::fs::metadata(&path).unwrap().len();
    let preview = store
        .preview(
            Limits {
                days: 90,
                bytes: 400_000,
            },
            DAY * 100,
        )
        .unwrap();
    store.apply(&preview.token, None).unwrap();
    assert!(store.page("a", None, "").unwrap().is_empty());
    assert_eq!(store.page("b", None, "").unwrap().len(), 1);
    assert!(std::fs::metadata(&path).unwrap().len() < before);
    assert!(std::fs::metadata(&path).unwrap().len() <= 400_000);
    store
        .record(
            &conversation("b", "worktree"),
            &entry("later", DAY * 191),
            DAY * 191,
        )
        .unwrap();
    assert_eq!(store.page("b", None, "").unwrap()[0].key, "later");
}

#[test]
fn invalid_limits_and_arrivals_during_export_never_commit_a_smaller_policy() {
    let dir = TempDir::new("history-interrupted-export");
    let path = dir.join("history.sqlite");
    let mut store = Store::open(&path, DAY * 3).unwrap();
    store
        .record(&conversation("a", "project"), &entry("old", DAY), DAY * 3)
        .unwrap();
    assert!(
        store
            .preview(
                Limits {
                    days: 0,
                    bytes: 1_073_741_824
                },
                DAY * 3
            )
            .is_err()
    );
    let preview = store
        .preview(
            Limits {
                days: 1,
                bytes: 1_073_741_824,
            },
            DAY * 3,
        )
        .unwrap();
    assert!(
        store
            .apply_checked(&preview.token, Some(&dir.join("saved.md")), || Err(
                "arrival".into()
            ))
            .is_err()
    );
    drop(store);
    let store = Store::open(&path, DAY * 3).unwrap();
    assert_eq!(store.limits().unwrap().days, 90);
    assert_eq!(store.page("a", None, "").unwrap().len(), 1);
}

#[test]
fn capability_fixtures_keep_real_sessions_separate_and_never_import_codex_earlier_inputs() {
    let fixtures: Vec<Envelope> =
        serde_json::from_str(include_str!("fixtures/dialogue.json")).unwrap();
    let claude = test_terminal("agent", RunKind::Claude, ClaudeStatus::Idle);
    let codex = test_terminal("agent", RunKind::Codex, ClaudeStatus::Idle);
    let (c, prompts) = capture::envelope(&claude, &fixtures[0], None).unwrap();
    assert_eq!(prompts[0].speaker, "Operator");
    assert_eq!(prompts[0].content, "What changed?");
    let (resumed, answers) = capture::envelope(&claude, &fixtures[1], None).unwrap();
    assert_eq!(c.id, resumed.id);
    assert_eq!(answers[0].content, "The tests pass.");
    let (other_provider, codex_entries) = capture::envelope(&codex, &fixtures[2], None).unwrap();
    assert_ne!(c.id, other_provider.id);
    assert_eq!(codex_entries.len(), 2);
    assert_eq!(codex_entries[0].content, "What changed?");
    let mut other_folder = claude.clone();
    other_folder.project_path.push_str("/worktree");
    assert_ne!(
        c.id,
        capture::envelope(&other_folder, &fixtures[0], None)
            .unwrap()
            .0
            .id
    );
    assert_ne!(
        c.id,
        capture::session(&claude, "fresh-session", 1005).unwrap().id
    );
    for kind in ALL_RUN_KINDS {
        let terminal = test_terminal("agent", kind, ClaudeStatus::Idle);
        assert_eq!(
            capture::session(&terminal, "session", 1).is_some(),
            matches!(kind, RunKind::Claude | RunKind::Codex)
        );
        assert!(!capture::capability(kind).is_empty());
    }
    assert!(
        capture::envelope(
            &test_terminal("agent", RunKind::OpenCode, ClaudeStatus::Idle),
            &fixtures[3],
            None
        )
        .is_none()
    );
    assert!(
        capture::envelope(
            &test_terminal("agent", RunKind::Pig, ClaudeStatus::Idle),
            &fixtures[4],
            None
        )
        .is_none()
    );
}

#[test]
fn missing_answers_are_status_not_fabricated_dialogue_and_tools_are_excluded() {
    let terminal = test_terminal("agent", RunKind::Claude, ClaudeStatus::Idle);
    let mut e: Envelope = serde_json::from_str(include_str!("fixtures/dialogue.json"))
        .map(|mut v: Vec<Envelope>| v.remove(1))
        .unwrap();
    e.data = serde_json::json!({"answer":"Turn completed"});
    let (_, entries) = capture::envelope(&terminal, &e, None).unwrap();
    assert_eq!(entries[0].speaker, "Quay");
    assert_eq!(entries[0].detail, "Missing answer");
    e.event_type = "tool.finished".into();
    assert!(capture::envelope(&terminal, &e, None).is_none());
}

#[test]
fn broadcasts_keep_each_recipient_and_peer_inputs_do_not_become_operator_prompts() {
    use crate::slices::orchestrator::models::{A2AMessage, A2AMessageStatus};
    let message = A2AMessage {
        id: "delivery-1".into(),
        from_terminal: "ada".into(),
        to_terminal: "bob".into(),
        from_name: Some("Ada".into()),
        to_name: Some("Bob".into()),
        content: "Review this".into(),
        as_user: true,
        broadcast: true,
        surface_answer: false,
        waited: false,
        timestamp: 1000,
        delivered_at: Some(1000),
        completed_at: Some(1001),
        status: A2AMessageStatus::Completed,
        response: Some("Looks good".into()),
        note: None,
    };
    let (c, entries) = capture::a2a("project", &message);
    assert_eq!(entries[0].recipient, "bob");
    assert!(entries[0].detail.contains("Broadcast"));
    assert_eq!(entries[1].speaker, "Bob");
    assert_eq!(entries[1].recipient, "ada");
    let dir = TempDir::new("history-a2a");
    let mut store = Store::open(&dir.join("history.sqlite"), 1001).unwrap();
    for entry in &entries {
        store.record(&c, entry, 1001).unwrap();
    }
    assert_eq!(store.page(&c.id, None, "ada").unwrap().len(), 2);
    let mut event: Envelope = serde_json::from_str(include_str!("fixtures/dialogue.json"))
        .map(|mut v: Vec<Envelope>| v.remove(0))
        .unwrap();
    event.data = serde_json::json!({"prompt":"Review this"});
    let terminal = test_terminal("bob", RunKind::Claude, ClaudeStatus::Working);
    let (_, entries) = capture::envelope(&terminal, &event, Some(&message)).unwrap();
    assert_eq!(entries[0].speaker, "Ada");
    assert_eq!(entries[0].participant, "ada");
}

#[test]
fn missing_source_identity_explains_unavailable_or_partial_capture() {
    let terminal = test_terminal("agent", RunKind::Claude, ClaudeStatus::Idle);
    let mut e: Envelope = serde_json::from_str(include_str!("fixtures/dialogue.json"))
        .map(|mut v: Vec<Envelope>| v.remove(0))
        .unwrap();
    e.boot.clear();
    assert!(
        capture::capture_issue(&terminal, &e)
            .unwrap()
            .contains("boot identity")
    );
    e.session_id.clear();
    assert!(
        capture::capture_issue(&terminal, &e)
            .unwrap()
            .contains("History unavailable")
    );
    e.session_id = "real-session".into();
    let codex = test_terminal("agent", RunKind::Codex, ClaudeStatus::Idle);
    assert!(
        capture::capture_issue(&codex, &e)
            .unwrap()
            .contains("turn identity")
    );
    e.event_type = "tool.started".into();
    e.data = serde_json::json!({"tool":"AskUserQuestion", "input":{"questions":["Which option?"]}});
    e.session_id.clear();
    assert!(
        capture::capture_issue(&terminal, &e)
            .unwrap()
            .contains("session identity")
    );
    e.session_id = "real-session".into();
    assert!(
        capture::capture_issue(&terminal, &e)
            .unwrap()
            .contains("boot identity")
    );
}

#[test]
fn retention_commit_never_blocks_capture_and_persists_a_gap_without_fake_dialogue() {
    use std::sync::atomic::Ordering;
    let dir = TempDir::new("history-nonblocking");
    let path = dir.join("history.sqlite");
    let history = super::History::open(&path);
    let guard = history.inner.admission.lock();
    history.capture(
        conversation("a", "project"),
        vec![entry("during-commit", crate::dates::now_ms())],
    );
    assert!(history.error().unwrap().contains("retention change"));
    drop(guard);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while history.inner.pending.load(Ordering::SeqCst) != 0 {
        assert!(
            std::time::Instant::now() < deadline,
            "health did not persist"
        );
        std::thread::yield_now();
    }
    let store = Store::open(&path, crate::dates::now_ms()).unwrap();
    assert!(store.failure().unwrap().contains("retention change"));
    assert!(store.page("a", None, "").unwrap().is_empty());
}

#[test]
fn additional_expiry_while_export_is_pending_requires_a_new_preview() {
    let dir = TempDir::new("history-preview-expiry");
    let mut store = Store::open(&dir.join("history.sqlite"), DAY * 3).unwrap();
    store
        .record(&conversation("a", "project"), &entry("old", DAY), DAY * 3)
        .unwrap();
    store
        .record(
            &conversation("b", "worktree"),
            &entry("almost-old", DAY * 2 + 100),
            DAY * 3,
        )
        .unwrap();
    let preview = store
        .preview(
            Limits {
                days: 1,
                bytes: 1073741824,
            },
            DAY * 3,
        )
        .unwrap();
    assert!(
        store
            .apply_with_clock(
                &preview.token,
                Some(&dir.join("export.md")),
                || DAY * 3 + 101,
                || Ok(())
            )
            .is_err()
    );
    assert_eq!(store.limits().unwrap().days, 90);
    assert_eq!(store.page("b", None, "").unwrap().len(), 1);
}

#[test]
fn a_permission_is_attributed_before_it_can_be_answered_and_keeps_its_original_session() {
    use crate::slices::bridge::{models::PermissionRequestPayload, state::BridgeState};
    let dir = TempDir::new("history-permission");
    let history = super::History::open(&dir.join("history.sqlite"));
    let bridge = BridgeState::new();
    bridge.set_history(history.clone());
    let terminal = test_terminal("agent", RunKind::Claude, ClaudeStatus::Waiting);
    let payload = PermissionRequestPayload {
        request_id: "request".into(),
        session_id: "original-session".into(),
        tag: Some("agent".into()),
        tool: "Bash".into(),
        input: serde_json::json!({"command":"pwd"}),
        agent_id: None,
        reason: None,
    };
    let captured = capture::permission(&terminal, &payload, crate::dates::now_ms()).unwrap();
    let id = captured.0.id.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    bridge
        .register_captured_permission("request".into(), payload, tx, Some(captured))
        .unwrap();
    bridge
        .resolve_permission("request", "allow", None, false)
        .unwrap();
    assert_eq!(rx.blocking_recv().unwrap().decision, "allow");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        let entries = history.read(|s| s.page(&id, None, "")).unwrap();
        if entries.len() == 2 {
            assert_eq!(entries[0].detail, "Permission requested");
            assert_eq!(entries[1].speaker, "Operator");
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "capture did not drain"
        );
        std::thread::yield_now();
    }
    let fresh = capture::session(&terminal, "fresh-session", crate::dates::now_ms()).unwrap();
    assert!(
        history
            .read(|s| s.page(&fresh.id, None, ""))
            .unwrap()
            .is_empty()
    );
}
