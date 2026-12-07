//! P24's status rules, tested by replaying the Claude Code sessions recorded in
//! `fixtures/p24_hook_recordings` (see its README) into a Normal-mode Claude terminal. Each
//! recorded envelope goes through `apply_event`, and each recorded permission request goes
//! through `decide_permission`, answered at its `permission.answered` and dropped at its
//! `permission.abandoned`. A replay gives the terminal's status after every record and the
//! `terminal-status` payloads the window was sent.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde_json::{json, Value};
use tokio::task::JoinHandle;

use super::models::{Envelope, PermissionRequestPayload};
use super::routes::{apply_event, decide_permission, AppContext, AuthenticatedTerminal};
use super::BridgeState;
use crate::slices::machina::MachinaManager;
use crate::slices::orchestrator::A2ARouter;
use crate::slices::pty::manager::PtyManager;
use crate::slices::pty::models::{test_terminal, ClaudeStatus, PermissionMode, RunKind};
use crate::slices::surface::SurfaceTools;
use crate::test_support::TempDir;
use crate::webview::WebviewEvents;

/// The tag every recording's envelopes carry.
const TERMINAL: &str = "term-p24-recording";

/// A recorded session, as `fixtures/p24_hook_recordings/<case>.json` holds it.
fn recording(case: &str) -> Value {
    let path: PathBuf = [env!("CARGO_MANIFEST_DIR"), "src", "slices", "bridge", "fixtures", "p24_hook_recordings"]
        .iter()
        .collect::<PathBuf>()
        .join(format!("{case}.json"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|err| panic!("{}: {err}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("{}: {err}", path.display()))
}

/// What a replay saw.
struct Timeline {
    /// The terminal's status after each record, with the record it followed.
    after_each: Vec<(String, ClaudeStatus)>,
    /// Every `terminal-status` payload the window was sent for the terminal, in order.
    sent: Vec<ClaudeStatus>,
}

impl Timeline {
    /// The statuses alone, one per record.
    fn statuses(&self) -> Vec<ClaudeStatus> {
        self.after_each.iter().map(|(_, status)| status.clone()).collect()
    }
}

/// A Normal-mode Claude terminal tagged `TERMINAL`, launched and printing, and the app around it.
struct Replay {
    ctx: Arc<AppContext>,
    sent: Arc<Mutex<Vec<(String, Value)>>>,
    /// Each permission request `decide_permission` still waits on, by request id.
    asked: Vec<(String, JoinHandle<()>)>,
    _machina_dir: TempDir,
}

impl Replay {
    fn open() -> Self {
        let machina_dir = TempDir::new("p24-replay");
        let sent = Arc::new(Mutex::new(Vec::new()));
        let log = sent.clone();
        let ctx = AppContext {
            bridge_state: BridgeState::new(),
            pty_manager: PtyManager::new(),
            a2a_router: A2ARouter::new(),
            machina_manager: MachinaManager::with_paths(machina_dir.join("state.json"), machina_dir.join("vault")),
            surfaces: SurfaceTools::new(),
            webview: WebviewEvents::to(move |event, payload| log.lock().push((event.to_string(), payload))),
        };
        ctx.a2a_router.follow_turns(&ctx.pty_manager);
        ctx.pty_manager.open_test_input(TERMINAL);
        let launch = ctx.pty_manager.begin_launch(TERMINAL, RunKind::Claude);
        let mut info = test_terminal(TERMINAL, RunKind::Claude, ClaudeStatus::Starting);
        info.permission_mode = PermissionMode::Normal;
        info.live_mode = PermissionMode::Normal;
        ctx.pty_manager.insert_launched(&launch, info);
        ctx.pty_manager.note_first_output(&launch, Instant::now());
        ctx.pty_manager.apply_first_output_status(&launch);
        Self { ctx: Arc::new(ctx), sent, asked: Vec::new(), _machina_dir: machina_dir }
    }

    /// Replays every record of the recording `case`, in order.
    async fn case(case: &str) -> Timeline {
        let mut replay = Self::open();
        let recorded = recording(case);
        let mut after_each = Vec::new();
        for record in recorded["records"].as_array().expect("records") {
            let label = replay.play(record).await;
            after_each.push((label, replay.status()));
        }
        Timeline { after_each, sent: replay.statuses_sent() }
    }

    /// Plays one record, and returns a label for it.
    async fn play(&mut self, record: &Value) -> String {
        match record["kind"].as_str().expect("kind") {
            "event" => {
                let envelope: Envelope = serde_json::from_value(record["envelope"].clone()).expect("envelope");
                let label = describe(&envelope);
                self.event(envelope);
                label
            }
            "permission.asked" => {
                let request: PermissionRequestPayload =
                    serde_json::from_value(record["request"].clone()).expect("request");
                let label = format!("permission.asked {}", request.tool);
                self.ask(request).await;
                label
            }
            "permission.answered" => {
                let id = record["requestId"].as_str().expect("requestId");
                let decision = record["decision"].as_str().expect("decision");
                self.answer(id, decision).await;
                format!("permission.answered {decision}")
            }
            "permission.abandoned" => {
                self.abandon(record["requestId"].as_str().expect("requestId")).await;
                "permission.abandoned".to_string()
            }
            other => panic!("a record of unknown kind {other}"),
        }
    }

    fn event(&self, envelope: Envelope) {
        apply_event(&self.ctx, envelope);
    }

    /// Sends `request` through `decide_permission`, and returns once it waits on the operator.
    async fn ask(&mut self, request: PermissionRequestPayload) {
        let id = request.request_id.clone();
        let ctx = self.ctx.clone();
        let handle = tokio::spawn(async move {
            let caller = AuthenticatedTerminal::for_test(TERMINAL);
            decide_permission(&ctx, &caller, request).await.expect("decide_permission");
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        while !self.was_shown(&id) {
            assert!(Instant::now() < deadline, "permission request {id} never reached the operator");
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        self.asked.push((id, handle));
    }

    /// Whether the window was shown permission request `id`.
    fn was_shown(&self, id: &str) -> bool {
        self.sent
            .lock()
            .iter()
            .any(|(event, payload)| event == "permission-requested" && payload["requestId"] == id)
    }

    /// The operator answers request `id` on Quay's permission card.
    async fn answer(&mut self, id: &str, decision: &str) {
        let handle = self.take_asked(id);
        self.ctx.bridge_state.resolve_permission(id, decision, None, false).expect("answer delivered");
        handle.await.expect("decide_permission finished");
    }

    /// The plugin hangs up on request `id`, which drops its route.
    async fn abandon(&mut self, id: &str) {
        let handle = self.take_asked(id);
        handle.abort();
        assert!(handle.await.unwrap_err().is_cancelled());
    }

    fn take_asked(&mut self, id: &str) -> JoinHandle<()> {
        let at = self.asked.iter().position(|(asked, _)| asked == id).expect("request was asked");
        self.asked.remove(at).1
    }

    fn status(&self) -> ClaudeStatus {
        self.ctx.pty_manager.get_info(TERMINAL).unwrap().claude_status
    }

    fn statuses_sent(&self) -> Vec<ClaudeStatus> {
        self.sent
            .lock()
            .iter()
            .filter(|(event, payload)| event == "terminal-status" && payload["terminal_id"] == TERMINAL)
            .map(|(_, payload)| serde_json::from_value(payload["claude_status"].clone()).expect("claude_status"))
            .collect()
    }
}

/// An envelope's type, with its notification type or tool and whether a subagent sent it.
fn describe(envelope: &Envelope) -> String {
    let data = &envelope.data;
    let mut label = envelope.event_type.clone();
    if envelope.event_type == "attention.notification" {
        label.push_str(&format!(" {}", data.get("notificationType").and_then(Value::as_str).unwrap_or("(none)")));
    }
    if let Some(tool) = data.get("tool").and_then(Value::as_str) {
        label.push_str(&format!(" {tool}"));
    }
    if data.get("agentId").is_some() {
        label.push_str(" (subagent)");
    }
    label
}

use ClaudeStatus::{Exited, Idle, Waiting, Working};

/// Asserts the replay's status after each record is `expected`, and that the window was sent
/// one status for each event envelope, the status that envelope left.
fn assert_timeline(timeline: &Timeline, expected: &[ClaudeStatus]) {
    assert_eq!(timeline.statuses(), expected, "{:#?}", timeline.after_each);
    let after_events: Vec<ClaudeStatus> = timeline
        .after_each
        .iter()
        .filter(|(label, _)| !label.starts_with("permission."))
        .map(|(_, status)| status.clone())
        .collect();
    assert_eq!(timeline.sent, after_events, "terminal-status payloads; {:#?}", timeline.after_each);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unknown_notification_type_and_one_with_no_type_leave_the_status_as_it_was() {
    let timeline = Replay::case("unknown-notification-type").await;

    // session.started, turn.started, turn.completed, then the two hand-written notifications
    assert_timeline(&timeline, &[Idle, Working, Idle, Idle, Idle]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_plain_turn_replays_as_it_did_before_the_allowlist() {
    let timeline = Replay::case("plain-turn").await;

    // session.started, turn.started, turn.completed, idle_prompt, session.ended
    assert_timeline(&timeline, &[Idle, Working, Idle, Idle, Exited]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_foreground_long_command_replays_as_it_did_before_the_allowlist() {
    let timeline = Replay::case("foreground-long-command").await;

    // session.started, turn.started, tool.started, permission asked and answered on the card,
    // tool.finished, turn.completed, idle_prompt, session.ended
    assert_timeline(&timeline, &[Idle, Working, Working, Waiting, Working, Working, Idle, Idle, Exited]);
}

#[tokio::test(flavor = "multi_thread")]
async fn permissions_answered_by_the_host_replay_as_they_did_before_the_allowlist() {
    let timeline = Replay::case("permission-answered-by-host").await;

    // Two tool calls, each asked and answered on the card, then the turn's end
    assert_timeline(
        &timeline,
        &[Idle, Working, Working, Waiting, Working, Working, Working, Waiting, Working, Working, Idle, Idle, Exited],
    );
}

/// A Claude terminal partway through a turn, as `Replay` opens it, with the plugin's events in it.
struct Turn {
    replay: Replay,
    seq: u64,
}

impl Turn {
    fn start() -> Self {
        let mut turn = Self { replay: Replay::open(), seq: 0 };
        turn.sends("session.started", json!({ "source": "startup" }));
        turn.sends("turn.started", json!({ "prompt": "Do the thing" }));
        turn
    }

    fn sends(&mut self, event_type: &str, data: Value) {
        self.seq += 1;
        self.replay.event(Envelope {
            v: 1,
            boot: "p24-unit".to_string(),
            seq: self.seq,
            ts: 0,
            session_id: "session-1".to_string(),
            tag: Some(TERMINAL.to_string()),
            event_type: event_type.to_string(),
            data,
        });
    }

    fn notifies(&mut self, notification_type: &str, agent: Option<&str>) {
        let mut data = json!({ "notificationType": notification_type, "message": "A notification" });
        if let Some(agent) = agent {
            data["agentId"] = json!(agent);
        }
        self.sends("attention.notification", data);
    }

    fn status(&self) -> ClaudeStatus {
        self.replay.status()
    }
}

const BLOCKING: [&str; 5] =
    ["permission_prompt", "elicitation_dialog", "elicitation_url_dialog", "quota_auto_resume_stale", "agent_needs_input"];

#[tokio::test(flavor = "multi_thread")]
async fn each_blocking_notification_makes_the_terminal_waiting_from_the_main_agent_or_a_subagent() {
    for agent in [None, Some("a1b2c3d4e5f60718")] {
        for kind in BLOCKING {
            let mut turn = Turn::start();

            turn.notifies(kind, agent);

            assert_eq!(turn.status(), Waiting, "{kind} from {agent:?}");
            assert_eq!(turn.replay.statuses_sent().last(), Some(&Waiting), "{kind} from {agent:?}");
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn no_other_notification_moves_the_status() {
    let informational = [
        "idle_prompt",
        "auth_success",
        "auth_storage_failure",
        "elicitation_complete",
        "elicitation_response",
        "agent_completed",
        "quota_auto_resume_fired",
        "quota_auto_resume_disabled",
        "plugin_notification",
        "something_new",
    ];
    for agent in [None, Some("a1b2c3d4e5f60718")] {
        for kind in informational {
            let mut turn = Turn::start();

            turn.notifies(kind, agent);

            assert_eq!(turn.status(), Working, "{kind} from {agent:?}");
        }
    }
}
