//! Messages to a Claude Code terminal launched with a launch prompt, whose event-bridge plugin may
//! report late (#1400). The plugin silence clock can run out while the turn the launch prompt
//! started still runs, and the plugin's events for that turn come after. A message sent meanwhile
//! waits for that turn's end and is answered by the turn it starts. A terminal whose plugin never
//! reports gets its messages once `LAUNCH_HOLD_LIMIT` has passed.

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::models::Envelope;
use super::routes::{apply_event, AppContext};
use super::BridgeState;
use crate::slices::machina::MachinaManager;
use crate::slices::orchestrator::{A2ADispatchRequest, A2AMessage, A2AMessageStatus, A2ARouter};
use crate::slices::pty::manager::PtyManager;
use crate::slices::pty::models::{test_terminal, ClaudeStatus, RunKind};
use crate::slices::orchestrator::router::WaitOutcome;
use crate::slices::pty::plugin_watch::{LaunchRef, EVENT_BRIDGE_INSTALL_LINE, LAUNCH_HOLD_LIMIT, PLUGIN_SILENCE};
use crate::slices::surface::SurfaceTools;
use crate::test_support::TempDir;
use crate::webview::WebviewEvents;

const TARGET: &str = "term-slow-plugin";
const SENDER: &str = "term-slow-lead";
const JOB: &str = "[Peer agent (term-slow-lead)]: Build the parser";

/// A Claude terminal `TARGET`, launched with a launch prompt and printing, its plugin not heard
/// yet, and an idle sender.
struct Slow {
    ctx: Arc<AppContext>,
    launch: LaunchRef,
    first_output: Instant,
    seq: u64,
    _machina_dir: TempDir,
}

impl Slow {
    fn open() -> Self {
        Self::launched(true)
    }

    /// `open`, with or without a launch prompt.
    fn launched(launch_prompt: bool) -> Self {
        let machina_dir = TempDir::new("slow-plugin");
        let ctx = Arc::new(AppContext {
            bridge_state: BridgeState::new(),
            pty_manager: PtyManager::new(),
            a2a_router: A2ARouter::new(),
            machina_manager: MachinaManager::with_paths(machina_dir.join("state.json"), machina_dir.join("vault")),
            surfaces: SurfaceTools::new(),
            webview: WebviewEvents::to(|_, _| {}),
        });
        let pty = &ctx.pty_manager;
        {
            // As lib.rs wires it: a terminal that stops holding its messages takes them
            let router = ctx.a2a_router.clone();
            let terminals = pty.clone();
            pty.set_status_watcher(move |id| router.deliver_held(id, &terminals));
        }
        pty.insert_test_terminal(test_terminal(SENDER, RunKind::Claude, ClaudeStatus::Idle));
        pty.open_test_input(TARGET);
        let launch = pty.begin_launch(TARGET, RunKind::Claude);
        if launch_prompt {
            pty.expect_launch_turn(&launch);
        }
        pty.insert_launched(&launch, test_terminal(TARGET, RunKind::Claude, ClaudeStatus::Starting));
        let first_output = Instant::now();
        pty.note_first_output(&launch, first_output);
        pty.apply_first_output_status(&launch);
        Self { ctx, launch, first_output, seq: 0, _machina_dir: machina_dir }
    }

    /// The plugin silence clock runs out, as the first-output hook checks it.
    fn silence_runs_out(&self) {
        self.ctx.pty_manager.check_plugin_silence(&self.launch, self.first_output + PLUGIN_SILENCE);
        assert!(self.info_status() == ClaudeStatus::Unknown, "the terminal shows Unknown with the plugin hint");
    }

    /// `LAUNCH_HOLD_LIMIT` runs out, as the first-output hook checks it.
    fn hold_limit_passes(&self) {
        self.ctx.pty_manager.check_launch_holds(&self.launch, self.first_output + LAUNCH_HOLD_LIMIT);
    }

    fn info_status(&self) -> ClaudeStatus {
        self.ctx.pty_manager.get_info(TARGET).unwrap().claude_status
    }

    fn send(&self) -> A2AMessage {
        let request = A2ADispatchRequest {
            from_terminal: SENDER.to_string(),
            to_terminal: TARGET.to_string(),
            prompt: "Build the parser".to_string(),
            as_user: Some(false),
        };
        self.ctx.a2a_router.dispatch(request, Some(&self.ctx.pty_manager)).unwrap()
    }

    /// The plugin's event `event_type` for `TARGET`, with `data`, through the bridge's route.
    fn event(&mut self, event_type: &str, data: Value) {
        self.seq += 1;
        let envelope = Envelope {
            v: 1,
            boot: "boot-slow".to_string(),
            seq: self.seq,
            ts: 0,
            session_id: "session-slow".to_string(),
            tag: Some(TARGET.to_string()),
            event_type: event_type.to_string(),
            data,
        };
        apply_event(&self.ctx, envelope);
    }

    fn typed(&self) -> Vec<String> {
        self.ctx.pty_manager.test_input(TARGET)
    }

    fn message(&self, id: &str) -> A2AMessage {
        self.ctx.a2a_router.get_messages().into_iter().find(|m| m.id == id).unwrap()
    }

    /// Waits until the message `id` has `status`: a turn end types held messages off the route.
    async fn until_status(&self, id: &str, status: A2AMessageStatus) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while self.message(id).status != status {
            assert!(Instant::now() < deadline, "{id} stayed {:?}, not {status:?}", self.message(id).status);
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_sent_during_a_slow_plugins_first_turn_waits_for_that_turn_and_is_answered_by_its_own() {
    let mut slow = Slow::open();
    slow.silence_runs_out();

    let sent = slow.send();
    assert_eq!(sent.status, A2AMessageStatus::Queued, "held while Quay may yet hear the plugin");
    assert!(slow.typed().is_empty(), "nothing typed into the first turn: {:?}", slow.typed());

    // The plugin reports late: the session, then the first turn, the launch prompt's
    slow.event("session.started", json!({}));
    slow.event("turn.started", json!({ "prompt": "Confirm your role" }));
    assert!(slow.typed().is_empty(), "nothing typed while the first turn runs: {:?}", slow.typed());
    slow.event("turn.completed", json!({ "answer": "I am the CLI developer." }));

    slow.until_status(&sent.id, A2AMessageStatus::Dispatched).await;
    assert_eq!(slow.typed(), [JOB, "\r"]);

    // The turn the message starts answers it
    slow.event("turn.started", json!({ "prompt": JOB }));
    slow.event("turn.completed", json!({ "answer": "Parser built." }));
    let done = slow.message(&sent.id);
    assert_eq!(done.status, A2AMessageStatus::Completed);
    assert_eq!(done.response.as_deref(), Some("Parser built."));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_claude_terminal_whose_plugin_never_reports_gets_its_messages_once_quay_stops_waiting() {
    let slow = Slow::open();
    slow.silence_runs_out();
    let held = slow.send();
    assert_eq!(held.status, A2AMessageStatus::Queued);

    slow.hold_limit_passes();

    slow.until_status(&held.id, A2AMessageStatus::Dispatched).await;
    assert_eq!(slow.typed(), [JOB, "\r"]);
    assert_eq!(slow.info_status(), ClaudeStatus::Unknown, "still shown as a listener");

    // A later message is typed in at once, as to any listener
    let later = slow.send();
    assert_eq!(later.status, A2AMessageStatus::Dispatched);
    assert_eq!(slow.typed().len(), 4);
}

#[tokio::test(flavor = "multi_thread")]
async fn quay_waits_for_the_plugin_no_longer_than_its_bound() {
    let slow = Slow::open();
    slow.silence_runs_out();
    slow.send();

    // Just short of the bound the message still waits
    slow.ctx.pty_manager.check_launch_holds(&slow.launch, slow.first_output + LAUNCH_HOLD_LIMIT - Duration::from_millis(1));
    assert!(slow.typed().is_empty());

    slow.hold_limit_passes();
    let deadline = Instant::now() + Duration::from_secs(10);
    while slow.typed().is_empty() {
        assert!(Instant::now() < deadline, "the message waited past the bound");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn once_the_plugin_is_heard_late_later_messages_follow_the_normal_hold_rules() {
    let mut slow = Slow::launched(false);
    slow.silence_runs_out();
    slow.event("session.started", json!({}));
    assert_eq!(slow.info_status(), ClaudeStatus::Idle);

    // Idle: typed at once
    let first = slow.send();
    assert_eq!(first.status, A2AMessageStatus::Dispatched);
    slow.event("turn.started", json!({ "prompt": JOB }));

    // Working: held until the turn ends, and the hold limit passing doesn't release it
    let second = slow.send();
    assert_eq!(second.status, A2AMessageStatus::Queued);
    slow.hold_limit_passes();
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(slow.message(&second.id).status, A2AMessageStatus::Queued);

    slow.event("turn.completed", json!({ "answer": "first done" }));
    slow.until_status(&second.id, A2AMessageStatus::Dispatched).await;
    assert_eq!(slow.message(&first.id).response.as_deref(), Some("first done"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wait_on_a_terminal_whose_plugin_is_late_is_told_at_once_that_the_message_is_held() {
    let mut slow = Slow::open();
    slow.silence_runs_out();
    let request = A2ADispatchRequest {
        from_terminal: SENDER.to_string(),
        to_terminal: TARGET.to_string(),
        prompt: "Build the parser".to_string(),
        as_user: Some(false),
    };

    let outcome = tokio::time::timeout(
        Duration::from_secs(10),
        slow.ctx.a2a_router.dispatch_and_wait(request, Some(&slow.ctx.pty_manager), 60),
    )
    .await
    .expect("the sender isn't kept waiting on a plugin that may be missing")
    .unwrap();

    let WaitOutcome::NoReply(answer) = outcome else {
        panic!("no reply can be returned: {outcome:?}");
    };
    assert!(answer.contains("has your message queued"), "{answer}");
    assert!(answer.contains("2 minutes after"), "{answer}");
    assert!(answer.contains(EVENT_BRIDGE_INSTALL_LINE), "{answer}");
    assert!(slow.typed().is_empty());

    // The plugin reports late: the message still goes in after the running turn, and its own turn
    // answers it in the trail
    slow.event("turn.started", json!({ "prompt": "Confirm your role" }));
    slow.event("turn.completed", json!({ "answer": "I am the CLI developer." }));
    let id = slow.ctx.a2a_router.get_messages()[0].id.clone();
    slow.until_status(&id, A2AMessageStatus::Dispatched).await;
    slow.event("turn.started", json!({ "prompt": JOB }));
    slow.event("turn.completed", json!({ "answer": "Parser built." }));
    assert_eq!(slow.message(&id).response.as_deref(), Some("Parser built."));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_sent_between_a_late_session_start_and_the_launch_turns_start_waits_for_that_turn() {
    let mut slow = Slow::open();
    slow.silence_runs_out();
    let early = slow.send();

    // Slow session hooks: the plugin's session start comes, and the launch prompt's turn not yet
    slow.event("session.started", json!({}));
    assert_eq!(slow.info_status(), ClaudeStatus::Idle);
    let late = slow.send();
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(slow.typed().is_empty(), "nothing typed before the launch turn ran: {:?}", slow.typed());
    assert_eq!(late.status, A2AMessageStatus::Queued);

    slow.event("turn.started", json!({ "prompt": "Confirm your role" }));
    slow.event("turn.completed", json!({ "answer": "I am the CLI developer." }));
    slow.until_status(&early.id, A2AMessageStatus::Dispatched).await;
    assert_eq!(slow.typed(), [JOB, "\r"], "one message per turn");

    slow.event("turn.started", json!({ "prompt": JOB }));
    slow.event("turn.completed", json!({ "answer": "Parser built." }));
    assert_eq!(slow.message(&early.id).response.as_deref(), Some("Parser built."));
    slow.until_status(&late.id, A2AMessageStatus::Dispatched).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_held_for_a_late_plugin_goes_in_when_the_plugin_is_heard_at_a_prompt() {
    // No launch prompt: the plugin is heard late with no turn running, after a /reload-plugins
    let mut slow = Slow::launched(false);
    slow.silence_runs_out();
    let held = slow.send();
    assert_eq!(held.status, A2AMessageStatus::Queued);

    slow.event("session.started", json!({}));

    slow.until_status(&held.id, A2AMessageStatus::Dispatched).await;
    assert_eq!(slow.typed(), [JOB, "\r"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_launch_prompts_turn_holds_messages_on_a_normal_start_too() {
    let mut slow = Slow::open();
    // The plugin reports in time, but its session start comes before the launch turn's start
    slow.event("session.started", json!({}));
    let sent = slow.send();
    assert_eq!(sent.status, A2AMessageStatus::Queued);

    slow.event("turn.started", json!({ "prompt": "Confirm your role" }));
    slow.event("turn.completed", json!({ "answer": "I am the CLI developer." }));
    slow.until_status(&sent.id, A2AMessageStatus::Dispatched).await;
    slow.event("turn.started", json!({ "prompt": JOB }));
    slow.event("turn.completed", json!({ "answer": "Parser built." }));
    assert_eq!(slow.message(&sent.id).response.as_deref(), Some("Parser built."));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_launch_turn_never_heard_ending_holds_messages_no_longer_than_the_limit() {
    let mut slow = Slow::open();
    slow.event("session.started", json!({}));
    let sent = slow.send();
    assert_eq!(sent.status, A2AMessageStatus::Queued);

    slow.hold_limit_passes();

    slow.until_status(&sent.id, A2AMessageStatus::Dispatched).await;
}
