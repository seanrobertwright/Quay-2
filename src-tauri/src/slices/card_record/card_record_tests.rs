//! The card record with a temporary folder: what `record_card_event` takes and what its files hold.

use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::CardRecord;
use crate::dates::parse_timestamp_ms;
use crate::slices::pty::commands::save_link;
use crate::slices::pty::manager::PtyManager;
use crate::slices::pty::models::{test_terminal, ClaudeStatus, LinkRef, LinkSlot, LinkSource, RunKind, TerminalLink};
use crate::test_support::{CapturedLog, TempDir};

const NOON: &str = "2026-12-06T12:00:00.000Z";
const CARD_ID: &str = "0193a5b2-7c4d-7e8f-9a0b-1c2d3e4f5a6b";
const HEAD: &str = "0123456789abcdef0123456789abcdef01234567";

/// A record in a temporary folder whose time stands still until a test moves it.
struct Recorded {
    record: CardRecord,
    dir: TempDir,
    now: Arc<AtomicI64>,
}

impl Recorded {
    fn start() -> Self {
        Self::start_in(TempDir::new("card-record"))
    }

    fn start_in(dir: TempDir) -> Self {
        Self::start_at(dir, NOON)
    }

    fn start_at(dir: TempDir, time: &str) -> Self {
        let now = Arc::new(AtomicI64::new(parse_timestamp_ms(time).unwrap()));
        let clock = now.clone();
        let record = CardRecord::default();
        record.keep(dir.join("cards"), Arc::new(move || clock.load(Ordering::SeqCst)));
        Self { record, dir, now }
    }

    fn folder(&self) -> PathBuf {
        self.dir.join("cards")
    }

    fn at(&self, time: &str) {
        self.now.store(parse_timestamp_ms(time).unwrap(), Ordering::SeqCst);
    }

    /// The names of the files in the folder, in order, once what was handed over is written.
    fn files(&self) -> Vec<String> {
        self.record.finish(Duration::from_secs(20));
        let mut names: Vec<_> = std::fs::read_dir(self.folder())
            .map(|files| files.map(|file| file.unwrap().file_name().into_string().unwrap()).collect())
            .unwrap_or_default();
        names.sort();
        names
    }

    /// Every line of every file, in order.
    fn lines(&self) -> Vec<Value> {
        let text: String = self.files().iter().map(|name| std::fs::read_to_string(self.folder().join(name)).unwrap()).collect();
        text.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }
}

/// An Implement card's event `event`, with `more` fields beside what every one holds.
fn implement(event: &str, more: Value) -> Value {
    let mut fields = json!({ "event": event, "card_id": CARD_ID, "card_type": "implement", "repo": "octo/quay", "ticket": 1118 });
    fields.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    fields
}

#[test]
fn a_card_event_is_a_line_of_the_utc_days_file_with_the_time_quay_stamped() {
    let on = Recorded::start();
    on.record.record(&implement("opened", json!({}))).unwrap();
    assert_eq!(on.files(), ["cards.2026-12-06.jsonl"]);
    assert_eq!(
        on.lines(),
        [json!({ "time": NOON, "event": "opened", "card_id": CARD_ID, "card_type": "implement", "repo": "octo/quay", "ticket": 1118 })]
    );
}

/// A Review card's event `event`, with `more` fields beside what every one holds.
fn review(event: &str, more: Value) -> Value {
    let mut fields = json!({ "event": event, "card_id": CARD_ID, "card_type": "review", "repo": "octo/quay", "pull_request": 1132, "head_sha": HEAD });
    fields.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    fields
}

/// `event` as its line holds it, after the time.
fn without_time(mut line: Value) -> Value {
    line.as_object_mut().unwrap().shift_remove("time");
    line
}

#[test]
fn each_card_event_is_written_with_the_fields_it_holds() {
    let on = Recorded::start();
    let events = [
        implement("shown", json!({ "collapsed": false, "rules": 1 })),
        review("shown", json!({ "collapsed": true, "rules": 2 })),
        implement("edited", json!({})),
        implement("confirmed", json!({ "target_kind": "new_worktree" })),
        review("confirmed", json!({ "target_kind": "lane_terminal" })),
        implement("sent", json!({ "target_kind": "idle_terminal", "prompt_edited": true, "edit_distance": 2000, "branch_renamed": true })),
        review("sent", json!({ "target_kind": "new_terminal_in_folder", "prompt_edited": false, "edit_distance": 0 })),
        implement("refused", json!({ "reason": "branch_taken" })),
        review("refused", json!({ "reason": "changed" })),
        implement("dismissed", json!({})),
        implement("undone", json!({})),
        review("restored", json!({})),
        review("gone", json!({ "reason": "head_moved" })),
    ];
    for event in &events {
        on.record.record(event).unwrap();
    }
    let lines: Vec<Value> = on.lines().into_iter().map(without_time).collect();
    assert_eq!(lines, events);
}

#[test]
fn a_head_sha_in_capitals_is_written_in_lower_case() {
    let on = Recorded::start();
    on.record.record(&review("opened", json!({ "head_sha": HEAD.to_uppercase() }))).unwrap();
    assert_eq!(on.lines()[0]["head_sha"], HEAD);
}

#[test]
fn each_malformed_field_is_refused_and_logged_and_nothing_is_written() {
    let (log, _guard) = CapturedLog::start();
    let on = Recorded::start();
    let refused = [
        (json!("opened"), "a JSON object"),
        (implement("clicked", json!({})), "`event`"),
        (implement("linked", json!({})), "never `linked`"),
        (review("pull_request_linked", json!({})), "never `pull_request_linked`"),
        (implement("opened", json!({ "card_id": "card-1" })), "`card_id`"),
        (implement("opened", json!({ "card_type": "merge" })), "`card_type`"),
        (implement("opened", json!({ "repo": "quay" })), "`repo`"),
        (implement("opened", json!({ "repo": "octo/quay x" })), "`repo`"),
        (implement("opened", json!({ "repo": format!("octo/{}", "q".repeat(140)) })), "`repo`"),
        (implement("opened", json!({ "ticket": 0 })), "`ticket`"),
        (implement("opened", json!({ "ticket": -3 })), "`ticket`"),
        (implement("opened", json!({ "ticket": 1.5 })), "`ticket`"),
        (implement("opened", json!({ "ticket": "1118" })), "`ticket`"),
        (implement("opened", json!({ "ticket": 4_294_967_296_u64 })), "`ticket`"),
        (review("opened", json!({ "head_sha": "0123456" })), "`head_sha`"),
        (review("opened", json!({ "head_sha": "g123456789abcdef0123456789abcdef01234567" })), "`head_sha`"),
        (review("opened", json!({ "pull_request": 0 })), "`pull_request`"),
        (implement("opened", json!({ "pull_request": 1132 })), "holds no `pull_request`"),
        (review("opened", json!({ "ticket": 1118 })), "holds no `ticket`"),
        (implement("confirmed", json!({ "target_kind": "lane_terminal" })), "`target_kind`"),
        (review("confirmed", json!({ "target_kind": "new_worktree" })), "`target_kind`"),
        (implement("sent", json!({ "target_kind": "new_worktree", "prompt_edited": true, "edit_distance": 2001, "branch_renamed": false })), "`edit_distance`"),
        (implement("sent", json!({ "target_kind": "new_worktree", "prompt_edited": "yes", "edit_distance": 3, "branch_renamed": false })), "`prompt_edited`"),
        (implement("sent", json!({ "target_kind": "new_worktree", "prompt_edited": true, "edit_distance": 3 })), "needs `branch_renamed`"),
        (review("sent", json!({ "target_kind": "lane_terminal", "prompt_edited": true, "edit_distance": 3, "branch_renamed": false })), "holds no `branch_renamed`"),
        (implement("shown", json!({ "collapsed": false, "rules": 0 })), "`rules`"),
        (implement("shown", json!({ "rules": 1 })), "needs `collapsed`"),
        (implement("refused", json!({ "reason": "pr_draft" })), "`reason`"),
        (review("gone", json!({ "reason": "target_busy" })), "`reason`"),
        (implement("opened", json!({ "reason": "changed" })), "holds no `reason`"),
        (implement("opened", json!({ "title": "planted-title" })), "holds no `title`"),
        (implement("opened", json!({ "Planted Field": 1 })), "a field it doesn't know"),
        (implement("opened", json!({ "time": NOON })), "holds no time"),
    ];
    for (event, why) in &refused {
        let refusal = on.record.record(event).expect_err(&event.to_string());
        assert!(refusal.contains(why), "{refusal} should say {why}");
        assert!(log.text().contains(&format!("A card event was refused: {refusal}")), "{}", log.text());
    }
    assert!(on.files().is_empty(), "nothing is written");
    assert!(!log.text().contains("planted") && !log.text().contains("Planted"), "{}", log.text());
}

#[test]
fn each_utc_day_has_a_file_of_its_own() {
    let on = Recorded::start();
    on.at("2026-12-06T23:59:59.999Z");
    on.record.record(&implement("opened", json!({}))).unwrap();
    on.at("2026-12-07T00:00:00Z");
    on.record.record(&implement("edited", json!({}))).unwrap();
    assert_eq!(on.files(), ["cards.2026-12-06.jsonl", "cards.2026-12-07.jsonl"]);
    let times: Vec<Value> = on.lines().into_iter().map(|line| line["time"].clone()).collect();
    assert_eq!(times, ["2026-12-06T23:59:59.999Z", "2026-12-07T00:00:00.000Z"]);
}

#[test]
fn day_files_older_than_ninety_days_are_deleted_once_a_day_and_nothing_else_is() {
    let dir = TempDir::new("card-record");
    let folder = dir.join("cards");
    std::fs::create_dir_all(&folder).unwrap();
    let others = ["cards.2026-13-01.jsonl", "cards.old.jsonl", "2020-01-01.jsonl", "notes.txt", "cards.2020-01-01.jsonl.bak", "surfaces.2020-01-01.jsonl"];
    let days = ["2020-01-01", "2026-09-07", "2026-09-08", "2026-12-05"].map(|day| format!("cards.{day}.jsonl"));
    for name in others.iter().copied().chain(days.iter().map(String::as_str)) {
        std::fs::write(folder.join(name), "{}\n").unwrap();
    }
    let on = Recorded::start_in(dir);
    let kept = |on: &Recorded| -> Vec<String> { on.files().into_iter().filter(|name| !others.contains(&name.as_str())).collect() };
    assert_eq!(kept(&on), ["cards.2026-09-08.jsonl", "cards.2026-12-05.jsonl"], "as it starts on 2026-12-06");

    std::fs::write(folder.join("cards.2026-09-07.jsonl"), "{}\n").unwrap();
    on.record.record(&implement("opened", json!({}))).unwrap();
    assert!(kept(&on).contains(&"cards.2026-09-07.jsonl".to_string()), "sorted out once a day");

    on.at("2026-12-07T00:00:00Z");
    on.record.record(&implement("opened", json!({}))).unwrap();
    assert_eq!(kept(&on), ["cards.2026-12-05.jsonl", "cards.2026-12-06.jsonl", "cards.2026-12-07.jsonl"]);
    assert_eq!(on.files().len(), 3 + others.len(), "nothing else is deleted");
}

#[test]
fn a_days_file_holds_at_most_twenty_thousand_lines_and_the_error_log_says_so_once() {
    let (log, _guard) = CapturedLog::start();
    let dir = TempDir::new("card-record");
    let folder = dir.join("cards");
    std::fs::create_dir_all(&folder).unwrap();
    // Written before a restart
    std::fs::write(folder.join("cards.2026-12-06.jsonl"), "{}\n".repeat(19_999)).unwrap();
    let on = Recorded::start_in(dir);
    for _ in 0..3 {
        on.record.record(&implement("opened", json!({}))).unwrap();
    }
    on.files();
    let text = std::fs::read_to_string(folder.join("cards.2026-12-06.jsonl")).unwrap();
    assert_eq!(text.lines().count(), 20_000);
    assert!(text.ends_with(&format!("\"card_id\":\"{CARD_ID}\",\"card_type\":\"implement\",\"repo\":\"octo/quay\",\"ticket\":1118}}\n")));
    let told = "The card record's file for 2026-12-06 holds 20000 lines";
    assert_eq!(log.text().matches(told).count(), 1, "{}", log.text());

    on.at("2026-12-07T00:00:00Z");
    on.record.record(&implement("opened", json!({}))).unwrap();
    assert_eq!(on.lines().len(), 20_001, "the next day has room");
    assert_eq!(log.text().matches("lines, so its later lines that day are dropped").count(), 1, "{}", log.text());
}

/// A link whose ticket slot holds `number` in `repo`, set by `source`, with an empty pull request slot.
fn ticket_link(repo: Option<&str>, number: u32, source: LinkSource, at: u64) -> TerminalLink {
    let target = LinkRef { repo: repo.map(str::to_string), number };
    let ticket = LinkSlot { target, source, pinned: source == LinkSource::Pin, at, state: None, closes: None };
    TerminalLink { ticket: Some(ticket), pull_request: None, candidates: vec![] }
}

#[test]
fn a_saved_link_writes_linked_only_when_its_ticket_slot_gets_a_ticket_it_did_not_hold() {
    let on = Recorded::start();
    let terminals = PtyManager::new();
    terminals.insert_test_terminal(test_terminal("term-card", RunKind::Claude, ClaudeStatus::Idle));
    terminals.insert_test_terminal(test_terminal("term-archon", RunKind::Archon, ClaudeStatus::Working));
    let save = |id: &str, link: TerminalLink, via_card: bool| save_link(&terminals, &on.record, id, link, via_card, Some("octo/quay"));

    save("term-card", ticket_link(None, 1118, LinkSource::Launch, 1), true).unwrap();
    // The same ticket again, later, with a pull request beside it
    save("term-card", ticket_link(None, 1118, LinkSource::Launch, 2), false).unwrap();
    let mut with_pull_request = ticket_link(None, 1118, LinkSource::Launch, 3);
    with_pull_request.pull_request = ticket_link(None, 1140, LinkSource::Branch, 3).ticket;
    save("term-card", with_pull_request, false).unwrap();
    // Emptied, then filled again
    save("term-card", TerminalLink { ticket: None, pull_request: None, candidates: vec![] }, false).unwrap();
    save("term-card", ticket_link(None, 1118, LinkSource::Activity, 4), false).unwrap();
    // The same number in another repository is another ticket
    save("term-card", ticket_link(Some("octo/other"), 1118, LinkSource::Pin, 5), false).unwrap();
    save("term-card", ticket_link(Some("Octo/Other"), 1118, LinkSource::Pin, 6), false).unwrap();
    save("term-archon", ticket_link(None, 1119, LinkSource::Branch, 7), false).unwrap();
    // Saves that fail write nothing
    assert!(save("term-missing", ticket_link(None, 1120, LinkSource::Launch, 8), true).is_err());
    assert!(save("term-card", ticket_link(Some("not a repo"), 1120, LinkSource::Launch, 9), true).is_err());

    let lines: Vec<Value> = on.lines().into_iter().map(without_time).collect();
    assert_eq!(
        lines,
        [
            json!({ "event": "linked", "repo": "octo/quay", "ticket": 1118, "source": "launch", "via_card": true, "archon": false }),
            json!({ "event": "pull_request_linked", "repo": "octo/quay", "pull_request": 1140, "source": "branch", "via_card": false, "archon": false }),
            json!({ "event": "linked", "repo": "octo/quay", "ticket": 1118, "source": "activity", "via_card": false, "archon": false }),
            json!({ "event": "linked", "repo": "octo/other", "ticket": 1118, "source": "pin", "via_card": false, "archon": false }),
            json!({ "event": "linked", "repo": "octo/quay", "ticket": 1119, "source": "branch", "via_card": false, "archon": true }),
        ]
    );
}

/// A link whose pull request slot holds `number` in `repo`, set by `source`, beside `ticket` in the ticket slot.
fn pull_request_link(ticket: Option<u32>, repo: Option<&str>, number: u32, source: LinkSource, at: u64) -> TerminalLink {
    let mut link = ticket.map_or(TerminalLink { ticket: None, pull_request: None, candidates: vec![] }, |t| ticket_link(None, t, LinkSource::Launch, at));
    link.pull_request = ticket_link(repo, number, source, at).ticket;
    link
}

#[test]
fn a_saved_link_writes_pull_request_linked_only_when_its_pull_request_slot_gets_one_it_did_not_hold() {
    let on = Recorded::start();
    let terminals = PtyManager::new();
    terminals.insert_test_terminal(test_terminal("term-card", RunKind::Claude, ClaudeStatus::Idle));
    let save = |link: TerminalLink, via_card: bool| save_link(&terminals, &on.record, "term-card", link, via_card, Some("octo/quay"));

    save(pull_request_link(None, None, 1430, LinkSource::Pin, 1), false).unwrap();
    // The same pull request again, later, with its state read
    let mut merged = pull_request_link(None, None, 1430, LinkSource::Pin, 2);
    merged.pull_request.as_mut().unwrap().state = Some("MERGED".to_string());
    save(merged, false).unwrap();
    // Another pull request, made by a card's send, with a ticket filled beside it in the same save
    save(pull_request_link(Some(1433), None, 1441, LinkSource::Launch, 3), true).unwrap();
    // In another repository, the same number is another pull request
    save(pull_request_link(Some(1433), Some("octo/other"), 1441, LinkSource::Activity, 4), false).unwrap();

    let lines: Vec<Value> = on.lines().into_iter().map(without_time).collect();
    assert_eq!(
        lines,
        [
            json!({ "event": "pull_request_linked", "repo": "octo/quay", "pull_request": 1430, "source": "pin", "via_card": false, "archon": false }),
            json!({ "event": "linked", "repo": "octo/quay", "ticket": 1433, "source": "launch", "via_card": true, "archon": false }),
            json!({ "event": "pull_request_linked", "repo": "octo/quay", "pull_request": 1441, "source": "launch", "via_card": true, "archon": false }),
            json!({ "event": "pull_request_linked", "repo": "octo/other", "pull_request": 1441, "source": "activity", "via_card": false, "archon": false }),
        ]
    );
}

#[test]
fn a_linked_line_has_no_repository_when_the_terminals_own_is_unknown_and_a_malformed_one_saves_nothing() {
    let on = Recorded::start();
    let terminals = PtyManager::new();
    terminals.insert_test_terminal(test_terminal("term-card", RunKind::Claude, ClaudeStatus::Idle));

    assert!(save_link(&terminals, &on.record, "term-card", ticket_link(None, 1118, LinkSource::Launch, 1), true, Some("octo/quay x")).is_err());
    assert!(save_link(&terminals, &on.record, "term-card", ticket_link(None, 1118, LinkSource::Launch, 1), true, Some("")).is_err());
    assert!(terminals.get_info("term-card").unwrap().link.is_none(), "a refused save keeps the link it had");
    save_link(&terminals, &on.record, "term-card", ticket_link(None, 1118, LinkSource::Launch, 2), true, None).unwrap();

    let lines: Vec<Value> = on.lines().into_iter().map(without_time).collect();
    assert_eq!(lines, [json!({ "event": "linked", "ticket": 1118, "source": "launch", "via_card": true, "archon": false })]);
}

#[test]
fn the_record_is_kept_in_a_cards_folder_beside_the_logs_and_the_surface_record() {
    let folder = super::record_folder();
    assert_eq!(folder.file_name().unwrap(), "cards");
    assert_eq!(folder.parent(), crate::slices::logging::logs_dir().parent());
    assert_eq!(folder.parent(), crate::slices::surface::record_folder().parent());
}
