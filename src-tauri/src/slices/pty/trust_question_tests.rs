//! A terminal stopped at its CLI's folder-trust question, at the PTY manager's seam: its output
//! goes through a screen recorder, as a session's does, and the manager's trust-question hook
//! reads the screen. The fixtures are what each CLI printed in a new folder, captured once by
//! hand without answering; each names the CLI version it came from.

use std::cell::Cell;
use std::sync::Arc;

use parking_lot::Mutex;
use serde_json::Value;

use super::manager::PtyManager;
use super::osc7501::TurnReport;
use super::models::{test_terminal, ClaudeStatus, PermissionMode, RunKind, TerminalInfo};
use super::plugin_watch::LaunchRef;
use super::screen::ScreenRecorder;
use super::session::TrustQuestionHook;
use crate::webview::WebviewEvents;

const CLAUDE: &str = include_str!("fixtures/trust_question/claude.json");
const CODEX: &str = include_str!("fixtures/trust_question/codex.json");
const PIG: &str = include_str!("fixtures/trust_question/pig.json");

/// What a fixture's CLI printed.
fn output_of(fixture: &str) -> String {
    let fixture: Value = serde_json::from_str(fixture).unwrap();
    fixture["output"].as_str().unwrap().to_string()
}

/// Claude Code's screen once the question is gone: the first lines of the session it starts,
/// drawn on a cleared screen. A stand-in, since nothing here answers the question.
const CLAUDE_SESSION: &str = "\x1b[2J\x1b[H \u{259b}\u{2588}\u{2588}\u{2588}\u{259c} Claude Code v2.1.335\r\n\r\n\u{276f} \r\n";

fn terminal(id: &str, run_kind: RunKind) -> TerminalInfo {
    TerminalInfo {
        permission_mode: PermissionMode::Normal,
        live_mode: PermissionMode::Normal,
        ..test_terminal(id, run_kind, ClaudeStatus::Starting)
    }
}

/// A launched terminal's pane as its PTY reader drives it: each chunk goes to the screen, then
/// to the manager's trust-question hook.
struct Pane {
    launch: LaunchRef,
    screen: ScreenRecorder,
    hook: Option<TrustQuestionHook>,
    /// The statuses sent as `terminal-status`.
    sent: Arc<Mutex<Vec<String>>>,
    /// How many times the hook has read the screen.
    reads: Cell<usize>,
}

/// A pane's size, in character cells.
#[derive(Clone, Copy)]
struct PaneSize {
    rows: u16,
    cols: u16,
}

/// The size the fixtures were captured at.
const CAPTURED_SIZE: PaneSize = PaneSize { rows: 30, cols: 110 };

/// Too short for Claude's whole trust dialog: its header scrolls off.
const SHORT_SIZE: PaneSize = PaneSize { rows: 12, cols: 110 };

/// The terminal a test opens a pane on, and the pane's size.
struct PaneSpec<'a> {
    id: &'a str,
    run_kind: RunKind,
    size: PaneSize,
}

impl<'a> PaneSpec<'a> {
    /// A pane on terminal `id`, running `run_kind`'s CLI, at the size the fixtures were captured at.
    fn new(id: &'a str, run_kind: RunKind) -> Self {
        Self { id, run_kind, size: CAPTURED_SIZE }
    }

    fn sized(self, size: PaneSize) -> Self {
        Self { size, ..self }
    }
}

impl Pane {
    fn launch(manager: &PtyManager, spec: PaneSpec) -> Self {
        let PaneSpec { id, run_kind, size } = spec;
        let launch = manager.begin_launch(id, run_kind);
        manager.insert_launched(&launch, terminal(id, run_kind));
        manager.open_test_input(id);
        let sent = Arc::new(Mutex::new(Vec::new()));
        let log = sent.clone();
        let events = WebviewEvents::to(move |event, payload| {
            if event == "terminal-status" {
                log.lock().push(payload["claude_status"].as_str().unwrap_or_default().to_string());
            }
        });
        let hook = manager.trust_question_hook(run_kind, &launch, events);
        Self { launch, screen: ScreenRecorder::new(size.rows, size.cols), hook, sent, reads: Cell::new(0) }
    }

    fn resize(&mut self, size: PaneSize) {
        self.screen.resize(size.rows, size.cols);
    }

    fn print(&mut self, text: &str) {
        self.screen.feed(text);
        let screen = &self.screen;
        let reads = &self.reads;
        if let Some(hook) = self.hook.as_mut() {
            hook(&|| {
                reads.set(reads.get() + 1);
                screen.visible_text()
            });
        }
    }
}

fn status_of(manager: &PtyManager, id: &str) -> ClaudeStatus {
    manager.get_info(id).unwrap().claude_status
}

#[test]
fn a_claude_terminal_waits_on_the_operator_while_its_trust_question_shows() {
    let manager = PtyManager::new();
    let moved = Arc::new(Mutex::new(Vec::new()));
    let log = moved.clone();
    manager.set_status_watcher(move |id| log.lock().push(id.to_string()));
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-claude", RunKind::Claude));

    pane.print(&output_of(CLAUDE));
    assert_eq!(status_of(&manager, "term-trust-claude"), ClaudeStatus::Waiting);
    assert_eq!(*pane.sent.lock(), ["waiting"]);

    pane.print(CLAUDE_SESSION);
    assert_eq!(status_of(&manager, "term-trust-claude"), ClaudeStatus::Starting);
    assert_eq!(*pane.sent.lock(), ["waiting", "starting"]);
    // Each move tells the status watcher, so the attention queue and held messages follow it
    assert_eq!(moved.lock().len(), 2);
    // Quay never answers the question
    assert!(manager.test_input("term-trust-claude").is_empty());
}

#[test]
fn a_codex_terminal_waits_while_its_trust_question_shows_and_is_ready_after() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-codex", RunKind::Codex));
    manager.note_first_output(&pane.launch, std::time::Instant::now());
    manager.apply_first_output_status(&pane.launch);
    assert_eq!(status_of(&manager, "term-trust-codex"), ClaudeStatus::Idle);

    pane.print(&output_of(CODEX));
    assert_eq!(status_of(&manager, "term-trust-codex"), ClaudeStatus::Waiting);

    pane.print("\x1b[2J\x1b[H\u{203a} Ask Codex to do anything\r\n");
    assert_eq!(status_of(&manager, "term-trust-codex"), ClaudeStatus::Idle);
    assert_eq!(*pane.sent.lock(), ["waiting", "idle"]);
}

#[test]
fn a_pig_terminal_waits_while_its_trust_question_shows() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-pig", RunKind::Pig));

    pane.print(&output_of(PIG));
    assert_eq!(status_of(&manager, "term-trust-pig"), ClaudeStatus::Waiting);

    pane.print("\x1b[2J\x1b[HC:\\scratch\r\n");
    assert_eq!(status_of(&manager, "term-trust-pig"), ClaudeStatus::Starting);
}

#[test]
fn a_status_set_while_the_question_shows_is_the_one_shown_once_it_goes() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-under", RunKind::Claude));
    pane.print(&output_of(CLAUDE));

    manager.apply_plugin_event("term-trust-under", "session.started", None);
    assert_eq!(status_of(&manager, "term-trust-under"), ClaudeStatus::Waiting);

    pane.print(CLAUDE_SESSION);
    assert_eq!(status_of(&manager, "term-trust-under"), ClaudeStatus::Idle);
}

#[test]
fn a_terminal_whose_cli_exits_at_the_question_shows_exited() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-exit", RunKind::Claude));
    pane.print(&output_of(CLAUDE));

    manager.exit_launch(&pane.launch, Some(1));
    assert_eq!(status_of(&manager, "term-trust-exit"), ClaudeStatus::Exited);
    // The PTY's last chunk clears the screen; the terminal stays Exited
    pane.print("\x1b[2J\x1b[H");
    assert_eq!(status_of(&manager, "term-trust-exit"), ClaudeStatus::Exited);
}

#[test]
fn a_question_shown_before_the_terminal_is_listed_shows_once_it_is() {
    let manager = PtyManager::new();
    let launch = manager.begin_launch("term-trust-early", RunKind::Claude);
    let mut hook = manager.trust_question_hook(RunKind::Claude, &launch, WebviewEvents::to(|_, _| ())).unwrap();
    let mut screen = ScreenRecorder::new(30, 110);
    let question = output_of(CLAUDE);
    screen.feed(&question);
    hook(&|| screen.visible_text());

    let listed = manager.insert_launched(&launch, terminal("term-trust-early", RunKind::Claude));
    assert_eq!(listed.claude_status, ClaudeStatus::Waiting);
}

#[test]
fn the_questions_words_quoted_in_a_reply_are_not_the_question() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-quoted", RunKind::Claude));

    pane.print(
        "It shows Accessing workspace: and asks No, exit or Yes, I trust this folder, then Enter to confirm \u{00b7} Esc to cancel.\r\n",
    );
    pane.print("Yes, I trust this folder\r\nNo, exit\r\n");

    assert_eq!(status_of(&manager, "term-trust-quoted"), ClaudeStatus::Starting);
}

#[test]
fn quay_reads_the_trust_question_of_claude_codex_and_pig_alone() {
    let manager = PtyManager::new();
    let launch = LaunchRef { terminal_id: "term-trust-kinds".to_string(), launch: 1 };
    let reads: Vec<RunKind> = super::models::ALL_RUN_KINDS
        .into_iter()
        .filter(|run_kind| manager.trust_question_hook(*run_kind, &launch, WebviewEvents::to(|_, _| ())).is_some())
        .collect();
    // Antigravity reports its trust question in its OSC 7501 sequences; OpenCode 1.19.4 asks none
    assert_eq!(reads, [RunKind::Claude, RunKind::Codex, RunKind::Pig]);
}

#[test]
fn a_plugin_event_that_leaves_the_status_as_it_was_leaves_the_one_under_the_question() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-heard", RunKind::Claude));
    pane.print(&output_of(CLAUDE));

    // Hearing the plugin moves a Starting terminal to Idle, whatever the event
    manager.apply_plugin_event("term-trust-heard", "tool.completed", None);

    pane.print(CLAUDE_SESSION);
    assert_eq!(status_of(&manager, "term-trust-heard"), ClaudeStatus::Idle);
}

#[test]
fn a_short_claude_pane_still_waits_when_the_trust_question_header_scrolls_off() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(
        &manager,
        PaneSpec::new("term-trust-claude-short", RunKind::Claude).sized(SHORT_SIZE),
    );

    pane.print(&output_of(CLAUDE));
    assert!(!pane.screen.visible_text().contains("Accessing workspace:"));
    assert_eq!(status_of(&manager, "term-trust-claude-short"), ClaudeStatus::Waiting);

    pane.print(CLAUDE_SESSION);
    assert_eq!(status_of(&manager, "term-trust-claude-short"), ClaudeStatus::Starting);
}

#[test]
fn a_claude_pane_resized_shorter_stays_waiting_when_the_dialog_redraws() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-claude-resized", RunKind::Claude));

    pane.print(&output_of(CLAUDE));
    assert_eq!(status_of(&manager, "term-trust-claude-resized"), ClaudeStatus::Waiting);

    pane.resize(SHORT_SIZE);
    pane.print("\r\n  No, exit\r\n\u{276f} Yes, I trust this folder\r\n\r\nEnter to confirm \u{00b7} Esc to cancel\r\n");
    assert!(!pane.screen.visible_text().contains("Accessing workspace:"));
    assert_eq!(status_of(&manager, "term-trust-claude-resized"), ClaudeStatus::Waiting);
    assert_eq!(*pane.sent.lock(), ["waiting"]);

    pane.print(CLAUDE_SESSION);
    assert_eq!(status_of(&manager, "term-trust-claude-resized"), ClaudeStatus::Starting);
}

/// `output`, split into chunks so that every `Trust` or `trust` in it crosses a chunk boundary
/// (`Tru` | `st`), as ConPTY may split a redraw across reads.
fn split_through_every_trust(output: &str) -> Vec<String> {
    let lower = output.to_ascii_lowercase();
    let mut cuts: Vec<usize> = lower.match_indices("trust").map(|(at, _)| at + 3).collect();
    assert!(!cuts.is_empty(), "the fixture shows no Trust to split");
    cuts.push(output.len());
    let mut from = 0;
    cuts.into_iter()
        .map(|to| {
            let chunk = output[from..to].to_string();
            from = to;
            chunk
        })
        .collect()
}

fn print_split(pane: &mut Pane, output: &str) {
    let chunks = split_through_every_trust(output);
    assert!(chunks.iter().all(|chunk| !chunk.to_ascii_lowercase().contains("trust")));
    for chunk in chunks {
        pane.print(&chunk);
    }
}

#[test]
fn a_codex_terminal_waits_when_every_trust_of_its_question_is_split_across_chunks() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-codex-split", RunKind::Codex));
    manager.note_first_output(&pane.launch, std::time::Instant::now());
    manager.apply_first_output_status(&pane.launch);

    print_split(&mut pane, &output_of(CODEX));
    assert_eq!(status_of(&manager, "term-trust-codex-split"), ClaudeStatus::Waiting);
}

#[test]
fn a_claude_terminal_waits_when_every_trust_of_its_question_is_split_across_chunks() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-claude-split", RunKind::Claude));

    print_split(&mut pane, &output_of(CLAUDE));
    assert_eq!(status_of(&manager, "term-trust-claude-split"), ClaudeStatus::Waiting);
}

#[test]
fn a_pig_terminal_waits_when_every_trust_of_its_question_is_split_across_chunks() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-pig-split", RunKind::Pig));

    print_split(&mut pane, &output_of(PIG));
    assert_eq!(status_of(&manager, "term-trust-pig-split"), ClaudeStatus::Waiting);
}

/// A Claude pane of `size` shown its dialog up to the footer's `Enter` in one read, then the rest
/// one character per read, as ConPTY may hand the dialog's last line over. No read after the split prints `trust`, so a hook that read the screen only after a
/// chunk with that word in it never saw the finished dialog.
fn a_claude_pane_waits_once_its_footer_arrives_after_the_choices(size: PaneSize) {
    let id = "term-trust-claude-footer";
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new(id, RunKind::Claude).sized(size));
    let output = output_of(CLAUDE);
    let footer = output.find("Enter").expect("the fixture shows no footer");
    let (choices, rest) = output.split_at(footer);
    assert!(!rest.to_ascii_lowercase().contains("trust"));

    pane.print(choices);
    // The choices without the footer are not the question
    assert_eq!(status_of(&manager, id), ClaudeStatus::Starting);
    assert!(pane.sent.lock().is_empty());

    for read in rest.chars() {
        pane.print(&read.to_string());
    }
    assert_eq!(status_of(&manager, id), ClaudeStatus::Waiting);
    assert_eq!(*pane.sent.lock(), ["waiting"]);

    pane.print(CLAUDE_SESSION);
    assert_eq!(status_of(&manager, id), ClaudeStatus::Starting);
    assert_eq!(*pane.sent.lock(), ["waiting", "starting"]);
}

#[test]
fn a_claude_terminal_waits_when_its_trust_question_footer_arrives_in_later_reads() {
    a_claude_pane_waits_once_its_footer_arrives_after_the_choices(CAPTURED_SIZE);
}

#[test]
fn a_short_claude_terminal_waits_when_its_trust_question_footer_arrives_in_later_reads() {
    a_claude_pane_waits_once_its_footer_arrives_after_the_choices(SHORT_SIZE);
}

#[test]
fn a_claude_terminal_stops_reading_its_screen_once_a_turn_starts() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-claude-turned", RunKind::Claude));
    pane.print(&output_of(CLAUDE));
    pane.print(CLAUDE_SESSION);
    assert!(pane.reads.get() > 0);

    manager.apply_plugin_event("term-trust-claude-turned", "turn.started", None);
    let reads = pane.reads.get();
    pane.print("Reading the folder\r\n");
    pane.print(&output_of(CLAUDE));

    assert_eq!(pane.reads.get(), reads);
    assert_eq!(status_of(&manager, "term-trust-claude-turned"), ClaudeStatus::Working);
}

#[test]
fn a_codex_terminal_stops_reading_its_screen_once_its_output_reports_a_turn() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-codex-turned", RunKind::Codex));
    pane.print(&output_of(CODEX));
    pane.print("\x1b[2J\x1b[H\u{203a} Ask Codex to do anything\r\n");

    let turn = TurnReport { status: Some(ClaudeStatus::Working), starts_turn: true, ..TurnReport::default() };
    manager.apply_turn_report(&pane.launch, &turn);
    let reads = pane.reads.get();
    pane.print("Reading the folder\r\n");

    assert_eq!(pane.reads.get(), reads);
}

#[test]
fn a_terminal_keeps_reading_its_screen_while_no_turn_has_started() {
    let manager = PtyManager::new();
    let mut pane = Pane::launch(&manager, PaneSpec::new("term-trust-unturned", RunKind::Claude));
    // The plugin can be heard while the question shows; that is no turn
    manager.apply_plugin_event("term-trust-unturned", "session.started", None);
    pane.print(CLAUDE_SESSION);
    let reads = pane.reads.get();

    pane.print(&output_of(CLAUDE));
    assert_eq!(pane.reads.get(), reads + 1);
    assert_eq!(status_of(&manager, "term-trust-unturned"), ClaudeStatus::Waiting);
}
