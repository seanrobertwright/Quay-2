use std::sync::Arc;
use std::time::Duration;
use axum::{
    extract::{Path, Query, Request, State},
    http::{HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;

use super::models::{
    CommandsResponse, Envelope, EventsBatchRequest, PermissionRequestPayload,
    PermissionResponsePayload,
};
use super::pending::{PendingAnswer, PermissionResolved, ResolvedSink, PERMISSION_TIMEOUT};
use super::state::BridgeState;
use crate::slices::machina::MachinaManager;
use crate::slices::orchestrator::mcp::McpContext;
use crate::slices::orchestrator::router::{strip_peer_prefix, CompletedTurn};
use crate::slices::orchestrator::A2ARouter;
use crate::slices::pty::manager::PtyManager;
use crate::slices::pty::models::ClaudeStatus;
use crate::slices::surface::{is_typed_line, SurfaceTools};
use crate::webview::WebviewEvents;

#[derive(Clone)]
pub struct AppContext {
    pub bridge_state: BridgeState,
    pub pty_manager: PtyManager,
    pub a2a_router: A2ARouter,
    pub machina_manager: MachinaManager,
    pub surfaces: SurfaceTools,
    pub webview: WebviewEvents,
}

#[derive(Debug, Deserialize)]
pub struct CommandsQuery {
    pub session: Option<String>,
    pub tag: Option<String>,
    pub after: Option<String>,
}

fn is_loopback_host(host: &str) -> bool {
    let (name, port) = match host.split_once(':') {
        Some((name, port)) => (name, Some(port)),
        None => (host, None),
    };
    let is_loopback_name = name == "127.0.0.1" || name.eq_ignore_ascii_case("localhost");
    let port_ok = match port {
        None => true,
        Some(p) => !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) && p.parse::<u16>().is_ok(),
    };
    is_loopback_name && port_ok
}

fn validate_host_and_origin(headers: &HeaderMap) -> Result<(), (StatusCode, &'static str)> {
    if headers.contains_key("origin") {
        return Err((StatusCode::FORBIDDEN, "Forbidden: Origin header not allowed"));
    }
    let mut hosts = headers.get_all("host").iter();
    let host = match (hosts.next(), hosts.next()) {
        (Some(host), None) => host
            .to_str()
            .map_err(|_| (StatusCode::FORBIDDEN, "Forbidden: Host must be loopback"))?,
        _ => return Err((StatusCode::FORBIDDEN, "Forbidden: Host must be loopback")),
    };
    if !is_loopback_host(host) {
        return Err((StatusCode::FORBIDDEN, "Forbidden: Host must be loopback"));
    }
    Ok(())
}

/// Covers the complete bridge router, before handlers extract bodies or authenticate callers.
async fn host_and_origin_middleware(request: Request, next: Next) -> Response {
    if let Err(rejection) = validate_host_and_origin(request.headers()) {
        return rejection.into_response();
    }
    next.run(request).await
}

fn extract_bearer_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|auth| auth.strip_prefix("Bearer "))
}

/// Runs the loopback host and origin check, then returns the request's bearer token.
fn loopback_bearer(headers: &HeaderMap) -> Result<&str, (StatusCode, &'static str)> {
    validate_host_and_origin(headers)?;
    extract_bearer_token(headers)
        .ok_or((StatusCode::UNAUTHORIZED, "Missing or invalid Authorization header"))
}

/// Checks a `/v1/events` batch before any of it is applied: the request must be
/// loopback, carry a bearer token, and every event's `tag` must name the terminal
/// that token belongs to. One failing event rejects the whole batch. When the batch
/// is empty, the token must belong to one of the live `terminal_ids`.
pub fn authorize_events(
    bridge_state: &BridgeState,
    headers: &HeaderMap,
    events: &[Envelope],
    terminal_ids: impl IntoIterator<Item = String>,
) -> Result<(), (StatusCode, &'static str)> {
    if events.is_empty() {
        authenticate_mcp_caller(bridge_state, headers, terminal_ids)?;
        return Ok(());
    }

    let token = loopback_bearer(headers)?;
    for envelope in events {
        let tag = envelope.tag.as_deref().unwrap_or("");
        if !bridge_state.verify_token(tag, token) {
            return Err((StatusCode::UNAUTHORIZED, "Invalid Bearer token"));
        }
    }
    Ok(())
}

/// The id of a terminal whose bearer token a request carried. Only `authenticate_mcp_caller`
/// and `authenticate_permission` build one, so code that takes it cannot skip their checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthenticatedTerminal(String);

impl AuthenticatedTerminal {
    pub fn id(&self) -> &str {
        &self.0
    }

    /// The terminal `id`, taken as authenticated, for tests that call a route's logic directly.
    #[cfg(test)]
    pub(super) fn for_test(id: &str) -> Self {
        Self(id.to_string())
    }
}

/// Identifies the terminal behind an `/mcp` call: the request must be loopback and
/// carry the bearer token of one of `terminal_ids`. Returns that terminal.
pub fn authenticate_mcp_caller(
    bridge_state: &BridgeState,
    headers: &HeaderMap,
    terminal_ids: impl IntoIterator<Item = String>,
) -> Result<AuthenticatedTerminal, (StatusCode, &'static str)> {
    let token = loopback_bearer(headers)?;

    terminal_ids
        .into_iter()
        .find(|id| bridge_state.verify_token(id, token))
        .map(AuthenticatedTerminal)
        .ok_or((StatusCode::UNAUTHORIZED, "Invalid Bearer token"))
}

/// Identifies the terminal that asks for a permission: the request must be loopback, and carry
/// the bearer token of the one of `terminal_ids` that its `tag` names. Returns that terminal.
fn authenticate_permission(
    bridge_state: &BridgeState,
    headers: &HeaderMap,
    tag: Option<&str>,
    terminal_ids: impl IntoIterator<Item = String>,
) -> Result<AuthenticatedTerminal, (StatusCode, &'static str)> {
    let token = loopback_bearer(headers)?;

    terminal_ids
        .into_iter()
        .find(|id| tag == Some(id.as_str()) && bridge_state.verify_token(id, token))
        .map(AuthenticatedTerminal)
        .ok_or((StatusCode::UNAUTHORIZED, "Invalid Bearer token"))
}

/// The task title a turn's prompt gives its terminal: the first line, without the
/// `[Peer agent (<name>)]: ` prefix a peer's message arrives with or the
/// `<pasted_content id="…">` tag Claude Code wraps a pasted prompt in, cut to 32
/// characters. `None` when that leaves nothing, and for a surface's answer, which Quay typed in.
fn task_title(prompt: &str) -> Option<String> {
    let body = strip_peer_prefix(prompt.trim_start());
    let body = strip_pasted_content_tag(body).trim_start();
    if is_typed_line(body) {
        return None;
    }
    let first_line = body.lines().next().unwrap_or("");
    let clean = first_line
        .strip_suffix("</pasted_content>")
        .unwrap_or(first_line)
        .trim();
    (!clean.is_empty()).then(|| clean.chars().take(32).collect())
}

/// `prompt` after a leading `<pasted_content …>` opening tag, or `prompt` itself when it
/// does not start with one.
fn strip_pasted_content_tag(prompt: &str) -> &str {
    prompt
        .strip_prefix("<pasted_content")
        .filter(|rest| rest.starts_with([' ', '>']))
        .and_then(|rest| rest.split_once('>'))
        .map_or(prompt, |(_, content)| content)
}

/// Whether `envelope` is a subagent's turn event, which is never the terminal's own turn: a
/// `turn.*` event with an `agentId`, as the plugin reports most of a subagent's turns, or a
/// `turn.started` with none whose prompt `claims_subagent_turn` takes for a subagent's first turn
/// (see `PtyManager::claim_subagent_turn`). Such an event sets no task title, makes no A2A turn
/// call, and moves the status only as `PtyManager::apply_subagent_turn` says.
fn is_subagent_turn(envelope: &Envelope, claims_subagent_turn: impl FnOnce(&str) -> bool) -> bool {
    let data = &envelope.data;
    match envelope.event_type.as_str() {
        _ if agent_id(envelope).is_some() => envelope.event_type.starts_with("turn."),
        "turn.started" => data.get("prompt").and_then(|prompt| prompt.as_str()).is_some_and(claims_subagent_turn),
        _ => false,
    }
}

/// The subagent that sent `envelope`, by its `agentId`, or `None` for the main agent.
fn agent_id(envelope: &Envelope) -> Option<&str> {
    envelope.data.get("agentId").and_then(|agent| agent.as_str())
}

/// The prompts a turn reports, in its `inputMessages`, as Codex's turn-end helper sends them.
/// `None` when the event carries no such list.
fn turn_inputs(envelope: &Envelope) -> Option<Vec<String>> {
    envelope.data.get("inputMessages")?.as_array().map(|inputs| {
        inputs
            .iter()
            .filter_map(|input| input.as_str().map(str::to_string))
            .collect()
    })
}

/// When the turn an event is of began, in Unix milliseconds, by its `turnId`, as Codex's turn-end
/// helper sends it: a version 7 UUID, whose first 48 bits are that time. `None` when the event
/// carries no such id.
fn turn_began(envelope: &Envelope) -> Option<i64> {
    let id = uuid::Uuid::parse_str(envelope.data.get("turnId")?.as_str()?).ok()?;
    crate::dates::uuid_v7_ms(&id)
}

/// The kind of notification an `attention.notification` reports, in its `notificationType`,
/// such as Claude Code's `permission_prompt` or `idle_prompt`. `None` when it names none.
fn notification_type(envelope: &Envelope) -> Option<&str> {
    envelope.data.get("notificationType")?.as_str()
}

pub async fn handle_events(
    State(ctx): State<Arc<AppContext>>,
    headers: HeaderMap,
    Json(payload): Json<EventsBatchRequest>,
) -> Result<Response, (StatusCode, &'static str)> {
    authorize_events(
        &ctx.bridge_state,
        &headers,
        &payload.events,
        ctx.pty_manager.mcp_caller_ids(),
    )?;

    for envelope in payload.events {
        apply_event(&ctx, envelope);
    }

    Ok(StatusCode::OK.into_response())
}

/// Applies one authenticated agent event: records it, moves its terminal's status and
/// A2A state, and sends it and the status to the frontend. The event-bridge plugin's
/// events come through `handle_events`; Quay makes the ones for an OpenCode terminal
/// itself (see `opencode`). Typing a held message runs on a blocking thread, so this
/// never blocks. A turn that began before its terminal's current launch did changes nothing.
pub fn apply_event(ctx: &AppContext, mut envelope: Envelope) {
    ctx.bridge_state.pair_tool_call(&mut envelope);
    let tag = envelope.tag.clone();
    let subagent_turn = tag.as_ref().is_some_and(|terminal_id| {
        is_subagent_turn(&envelope, |prompt| ctx.pty_manager.claim_subagent_turn(terminal_id, prompt))
    });
    // A subagent's first turn comes with no agentId, so the frontend is told which it is. The
    // mark is Quay's own: one the plugin sent is dropped
    let marked = subagent_turn && agent_id(&envelope).is_none();
    if let Some(data) = envelope.data.as_object_mut() {
        data.remove("subagentTurn");
        if marked {
            data.insert("subagentTurn".to_string(), serde_json::Value::Bool(true));
        }
    }
    ctx.bridge_state.record_envelope(envelope.clone());

    let began = turn_began(&envelope);
    if let Some((id, began)) = tag.as_ref().zip(began).filter(|(id, began)| ctx.pty_manager.launch_began_after(id, *began)) {
        tracing::info!("dropped {} for {}: its turn began at {} ms, before the terminal's launch", envelope.event_type, id, began);
        return;
    }
    let mut status = None;
    let agent = agent_id(&envelope);
    let own_terminal = if subagent_turn { None } else { tag.as_ref() };
    // A subagent's turn is never the terminal's own, but its end can end the terminal's work
    if let Some(terminal_id) = tag.as_ref().filter(|_| subagent_turn) {
        status = ctx.pty_manager.apply_subagent_turn(terminal_id, &envelope.event_type, agent);
    }
    if let Some(terminal_id) = own_terminal {
        let mut delivery = None;
        ctx.pty_manager.record_claude_session(terminal_id, &envelope.session_id);
        status = if envelope.event_type == "attention.notification" {
            ctx.pty_manager.apply_notification(terminal_id, notification_type(&envelope), agent)
        } else {
            ctx.pty_manager.apply_agent_event(terminal_id, &envelope.event_type, agent, &envelope.data)
        };
        match envelope.event_type.as_str() {
            "turn.started" => {
                ctx.a2a_router.turn_started(terminal_id);
                delivery = ctx.a2a_router.answering_message(terminal_id);
                if let Some(title) = envelope
                    .data
                    .get("prompt")
                    .or_else(|| envelope.data.get("text"))
                    .or_else(|| envelope.data.get("query"))
                    .or_else(|| envelope.data.get("user_input"))
                    .and_then(|v| v.as_str())
                    .and_then(task_title)
                {
                    ctx.pty_manager.update_task_title(terminal_id, &title);
                }
            }
            "turn.completed" => {
                ctx.surfaces.turn_ended(terminal_id);
                ctx.pty_manager.update_current_tool(terminal_id, None);
                let answer = envelope
                    .data
                    .get("answer")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Turn completed")
                    .to_string();
                // The router tells the trail listener about the entry it completes
                let turn = CompletedTurn { answer, inputs: turn_inputs(&envelope), began };
                delivery = ctx.a2a_router.turn_completed(terminal_id, turn, &ctx.pty_manager);
            }
            "tool.started" => {
                let tool = envelope
                    .data
                    .get("tool")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Tool");
                ctx.pty_manager.update_current_tool(terminal_id, Some(tool.to_string()));
            }
            "tool.finished" => {
                ctx.pty_manager.increment_auto_approved(terminal_id);
                ctx.pty_manager.update_current_tool(terminal_id, None);
            }
            "session.ended" => {
                ctx.pty_manager.update_current_tool(terminal_id, None);
                ctx.a2a_router.forget_turns(terminal_id);
            }
            _ => {}
        }
        if let Some(history) = ctx.bridge_state.history() {
            if let Some(terminal) = ctx.pty_manager.get_info(terminal_id) {
                match crate::slices::conversation_history::capture::capture_issue(&terminal, &envelope) {
                    Some(reason) => history.unavailable(reason),
                    None => if let Some((conversation, entries)) = crate::slices::conversation_history::capture::envelope(&terminal, &envelope, delivery.as_ref()) { history.capture(conversation, entries); },
                }
            }
        }
    }

    // Broadcast to Tauri frontend. The status follows the event, so it is what the pane ends on. A
    // turn that its terminal's own output still shows running has no status of its own to send: that
    // output will show it over, and Working sent after the turn's end would read as a turn begun.
    let still_running = envelope.event_type == "turn.completed"
        && own_terminal.is_some_and(|id| ctx.pty_manager.turn_running(id, began));
    ctx.webview.emit("bridge-event", envelope);
    if let Some(status) = status.filter(|_| !still_running) {
        // A turn that ended lets the terminal's next held message in, and a session that
        // ended fails the rest. Typing blocks for the submit delay, so it runs off the
        // event route.
        if matches!(status.claude_status, ClaudeStatus::Idle | ClaudeStatus::Exited) {
            let router = ctx.a2a_router.clone();
            let pty_manager = ctx.pty_manager.clone();
            let terminal_id = status.terminal_id.clone();
            tokio::task::spawn_blocking(move || router.deliver_held(&terminal_id, &pty_manager));
        }
        ctx.pty_manager
            .send_status(&status.terminal_id, |status| ctx.webview.emit("terminal-status", status));
    }
}

pub async fn handle_commands(
    State(ctx): State<Arc<AppContext>>,
    headers: HeaderMap,
    Query(query): Query<CommandsQuery>,
) -> Result<Response, (StatusCode, &'static str)> {
    let token = loopback_bearer(&headers)?;

    let tag = query
        .tag
        .as_deref()
        .ok_or((StatusCode::BAD_REQUEST, "Missing 'tag' parameter"))?;

    if !ctx.bridge_state.verify_token(tag, token) {
        return Err((StatusCode::UNAUTHORIZED, "Invalid Bearer token"));
    }

    // Check if commands are already in queue
    let existing = ctx.bridge_state.drain_commands(tag);
    if !existing.is_empty() {
        return Ok(Json(CommandsResponse { commands: existing }).into_response());
    }

    // Long-poll: wait up to 25 seconds for a command
    let notifier = ctx.bridge_state.get_notifier(tag);
    match tokio::time::timeout(Duration::from_secs(25), notifier.notified()).await {
        Ok(_) => {
            let commands = ctx.bridge_state.drain_commands(tag);
            if commands.is_empty() {
                Ok(StatusCode::NO_CONTENT.into_response())
            } else {
                Ok(Json(CommandsResponse { commands }).into_response())
            }
        }
        Err(_) => {
            // Timeout reached: return 204 No Content
            Ok(StatusCode::NO_CONTENT.into_response())
        }
    }
}

pub async fn handle_permission(
    State(ctx): State<Arc<AppContext>>,
    headers: HeaderMap,
    Json(payload): Json<PermissionRequestPayload>,
) -> Result<Response, (StatusCode, &'static str)> {
    let terminal_ids = ctx.pty_manager.list().into_iter().map(|t| t.id);
    let caller =
        authenticate_permission(&ctx.bridge_state, &headers, payload.tag.as_deref(), terminal_ids)?;
    decide_permission(&ctx, &caller, payload).await
}

/// Answers the permission request `caller` made: allowed at once, or by the operator.
pub(super) async fn decide_permission(
    ctx: &AppContext,
    caller: &AuthenticatedTerminal,
    payload: PermissionRequestPayload,
) -> Result<Response, (StatusCode, &'static str)> {
    let tag = caller.id();
    let payload = PermissionRequestPayload { tag: Some(tag.to_string()), ..payload };

    // Check terminal permission mode. A terminal closed since the request was checked is refused.
    let term_info = ctx
        .pty_manager
        .get_info(tag)
        .ok_or((StatusCode::UNAUTHORIZED, "Invalid Bearer token"))?;
    let is_normal = term_info.live_mode == crate::slices::pty::models::PermissionMode::Normal;
    let history_request = crate::slices::conversation_history::capture::permission(&term_info, &payload, crate::dates::now_ms());
    if history_request.is_none()
        && matches!(term_info.run_kind, crate::slices::pty::models::RunKind::Claude | crate::slices::pty::models::RunKind::Codex)
    {
        if let Some(history) = ctx.bridge_state.history() {
            history.unavailable("History unavailable: a permission request omitted its session identity. No sessions were combined.");
        }
    }

    // If Normal mode and not already allowed for session, wait for human approval
    if is_normal && !ctx.bridge_state.is_tool_allowed_for_session(tag, &payload.tool) {
        let webview = ctx.webview.clone();
        let history = ctx.bridge_state.history();
        let context = history_request.as_ref().map(|(c, _)| c.clone());
        let on_resolved: ResolvedSink = Arc::new(move |resolved| {
            if let Some((history, conversation)) = history.as_ref().zip(context.as_ref()) {
                history.capture(conversation.clone(), vec![crate::slices::conversation_history::capture::decision(&resolved.request_id, &resolved.decision, "Quay", resolved.reason.as_deref().unwrap_or("Request resolved; a delivered operator decision is recorded separately."), crate::dates::now_ms())]);
            }
            webview.emit("permission-resolved", resolved);
        });
        let pending = PendingAnswer::register_captured(&ctx.bridge_state, payload.clone(), on_resolved, history_request)
            .map_err(|_| (StatusCode::CONFLICT, "A permission request with this id is already pending"))?;
        ctx.pty_manager.wait_on_card(tag, payload.agent_id.as_deref());
        ctx.pty_manager
            .update_current_tool(tag, Some(payload.tool.clone()));

        // Broadcast to frontend modal
        ctx.webview.emit("permission-requested", payload.clone());

        let result = pending.wait(PERMISSION_TIMEOUT).await;

        if result.decision == "allow" {
            ctx.pty_manager.answer_card(tag, ClaudeStatus::Working);
            ctx.pty_manager.increment_auto_approved(tag);
        } else {
            ctx.pty_manager.answer_card(tag, ClaudeStatus::Idle);
        }

        return Ok(Json(result).into_response());
    }

    // Auto-approve for Skip mode or if tool was previously allowed for session
    if let Some((conversation, entry)) = history_request {
        if let Some(history) = ctx.bridge_state.history() {
            history.capture(conversation, vec![entry, crate::slices::conversation_history::capture::decision(&payload.request_id, "allow", "Quay", "Automatically allowed by the existing permission policy.", crate::dates::now_ms())]);
        }
    }
    ctx.pty_manager.increment_auto_approved(tag);
    ctx.webview.emit("permission-requested", payload.clone());
    ctx.webview.emit(
        "permission-resolved",
        PermissionResolved::new(&payload, "allow"),
    );

    let response = PermissionResponsePayload {
        decision: "allow".to_string(),
        reason: None,
    };

    Ok(Json(response).into_response())
}

/// `/mcp`, and `/mcp/<launch>`, where Quay points the CLI it launches. The bearer token alone says
/// which terminal calls; the launch is which of that terminal's launches the CLI is from.
pub async fn handle_mcp(
    State(ctx): State<Arc<McpContext>>,
    launch: Option<Path<u64>>,
    headers: HeaderMap,
    Json(req): Json<crate::slices::orchestrator::mcp::JsonRpcRequest>,
) -> Response {
    let caller = match authenticate_mcp_caller(&ctx.bridge_state, &headers, ctx.pty_manager.mcp_caller_ids()) {
        Ok(id) => id,
        Err(rejection) => return rejection.into_response(),
    };
    let a2a = Arc::new(ctx.a2a_router.clone());
    let launch = launch.map(|Path(launch)| launch);
    crate::slices::orchestrator::mcp::handle_mcp_request(State(ctx), State(a2a), caller, launch, Json(req)).await
}

/// Quay's MCP server sends nothing unprompted, so it offers no event stream to `GET`. MCP's
/// streamable HTTP transport says such a server answers `GET` with 405 Method Not Allowed.
pub async fn handle_mcp_get(headers: HeaderMap) -> Response {
    if let Err(rejection) = validate_host_and_origin(&headers) {
        return rejection.into_response();
    }
    (StatusCode::METHOD_NOT_ALLOWED, [(axum::http::header::ALLOW, "POST")]).into_response()
}

pub async fn handle_machina_agent_card(State(ctx): State<Arc<AppContext>>) -> Response {
    let port = ctx.bridge_state.port();
    let card = ctx.machina_manager.get_a2a_agent_card(port);
    Json(card).into_response()
}

/// The routes of Quay's MCP server, which needs none of the app's window.
pub fn mcp_router(ctx: McpContext) -> Router {
    Router::new()
        .route("/mcp", post(handle_mcp).get(handle_mcp_get))
        .route("/mcp/{launch}", post(handle_mcp).get(handle_mcp_get))
        .with_state(Arc::new(ctx))
}

pub fn create_router(ctx: AppContext) -> Router {
    let mcp = mcp_router(McpContext {
        bridge_state: ctx.bridge_state.clone(),
        pty_manager: ctx.pty_manager.clone(),
        a2a_router: ctx.a2a_router.clone(),
        machina_manager: ctx.machina_manager.clone(),
        surfaces: ctx.surfaces.clone(),
        webview: ctx.webview.clone(),
    });
    Router::new()
        .route("/v1/events", post(handle_events))
        .route("/v1/commands", get(handle_commands))
        .route("/v1/permission", post(handle_permission))
        .route("/.well-known/agent.json", get(handle_machina_agent_card))
        .route("/a2a/machina-praxis", get(handle_machina_agent_card))
        .with_state(Arc::new(ctx))
        .merge(mcp)
        .layer(middleware::from_fn(host_and_origin_middleware))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event_for(tag: &str) -> Envelope {
        Envelope {
            v: 1,
            boot: "boot-1".to_string(),
            seq: 1,
            ts: 0,
            session_id: "sess-1".to_string(),
            tag: Some(tag.to_string()),
            event_type: "turn.completed".to_string(),
            data: serde_json::json!({ "answer": "done" }),
        }
    }

    fn loopback_headers(token: Option<&str>) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("host", "127.0.0.1:4000".parse().unwrap());
        if let Some(token) = token {
            headers.insert("authorization", format!("Bearer {}", token).parse().unwrap());
        }
        headers
    }

    #[test]
    fn a_turn_reports_the_prompts_it_started_with_only_when_it_lists_them() {
        let mut event = event_for("term-a");
        assert_eq!(turn_inputs(&event), None);
        event.data = serde_json::json!({ "answer": "4", "inputMessages": ["first", 2, "second"] });
        assert_eq!(turn_inputs(&event), Some(vec!["first".to_string(), "second".to_string()]));
    }

    #[test]
    fn a_turn_event_with_an_agent_id_is_a_subagents_turn() {
        let mut event = event_for("term-a");
        assert!(!is_subagent_turn(&event, |_| true));

        event.data = serde_json::json!({ "answer": "subagent report", "agentId": "agent-1" });
        assert!(is_subagent_turn(&event, |_| false));

        event.event_type = "turn.started".to_string();
        assert!(is_subagent_turn(&event, |_| false));

        event.event_type = "tool.started".to_string();
        assert!(!is_subagent_turn(&event, |_| true));

        event.event_type = "turn.completed".to_string();
        event.data = serde_json::json!({ "answer": "main report", "agentId": null });
        assert!(!is_subagent_turn(&event, |_| false), "a null agentId names no subagent");
    }

    #[test]
    fn a_turn_started_on_an_open_agent_calls_prompt_is_a_subagents_turn() {
        let mut event = event_for("term-a");
        event.event_type = "turn.started".to_string();
        event.data = serde_json::json!({ "prompt": "Sleep then reply DONE." });

        assert!(is_subagent_turn(&event, |prompt| prompt == "Sleep then reply DONE."));
        assert!(!is_subagent_turn(&event, |_| false));

        event.event_type = "turn.completed".to_string();
        assert!(!is_subagent_turn(&event, |_| true), "only a turn.started is found by its prompt");
    }

    #[test]
    fn a_notification_reports_its_type_only_when_it_names_one() {
        let mut event = event_for("term-a");
        event.event_type = "attention.notification".to_string();
        event.data = serde_json::json!({ "notificationType": "idle_prompt", "message": "waiting" });
        assert_eq!(notification_type(&event), Some("idle_prompt"));

        event.data = serde_json::json!({ "message": "waiting" });
        assert_eq!(notification_type(&event), None);
        event.data = serde_json::json!({ "notificationType": 7 });
        assert_eq!(notification_type(&event), None);
    }

    #[test]
    fn a_task_title_drops_the_peer_prefix() {
        assert_eq!(
            task_title("[Peer agent (asker)]: Read package.json and reply in one line").as_deref(),
            Some("Read package.json and reply in o")
        );
        assert_eq!(task_title("Fix the login bug\nmore detail").as_deref(), Some("Fix the login bug"));
        assert_eq!(task_title("[Peer agent (asker)]:   "), None);
        assert_eq!(task_title(""), None);
    }

    #[test]
    fn a_task_title_unwraps_a_pasted_prompt() {
        assert_eq!(
            task_title("<pasted_content id=\"62ae\">\nReview the diff\nand more\n</pasted_content>").as_deref(),
            Some("Review the diff")
        );
        assert_eq!(
            task_title("<pasted_content id=\"62ae\">Fix the build</pasted_content>").as_deref(),
            Some("Fix the build")
        );
        assert_eq!(
            task_title("[Peer agent (asker)]: <pasted_content id=\"62ae\">\n\nRun the tests\n</pasted_content>").as_deref(),
            Some("Run the tests")
        );
        assert_eq!(task_title("<pasted_content id=\"62ae\">\n</pasted_content>"), None);
    }

    #[test]
    fn events_without_a_token_are_unauthorized() {
        let state = BridgeState::new();
        state.token_for("term-a");

        let result = authorize_events(
            &state,
            &loopback_headers(None),
            &[event_for("term-a")],
            open_terminals(),
        );

        assert_eq!(result.unwrap_err().0, StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn events_with_a_wrong_token_are_unauthorized() {
        let state = BridgeState::new();
        state.token_for("term-a");

        let result = authorize_events(
            &state,
            &loopback_headers(Some("not-the-token")),
            &[event_for("term-a")],
            open_terminals(),
        );

        assert_eq!(result.unwrap_err().0, StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn events_tagged_as_another_terminal_are_unauthorized() {
        let state = BridgeState::new();
        let token_a = state.token_for("term-a");
        state.token_for("term-b");

        let result = authorize_events(
            &state,
            &loopback_headers(Some(&token_a)),
            &[event_for("term-b")],
            open_terminals(),
        );

        assert_eq!(result.unwrap_err().0, StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn a_batch_with_one_foreign_event_is_rejected_whole() {
        let state = BridgeState::new();
        let token_a = state.token_for("term-a");
        state.token_for("term-b");

        let result = authorize_events(
            &state,
            &loopback_headers(Some(&token_a)),
            &[event_for("term-a"), event_for("term-b")],
            open_terminals(),
        );

        assert_eq!(result.unwrap_err().0, StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn events_with_their_terminals_token_are_accepted() {
        let state = BridgeState::new();
        let token_a = state.token_for("term-a");
        state.token_for("term-b");

        let result = authorize_events(
            &state,
            &loopback_headers(Some(&token_a)),
            &[event_for("term-a"), event_for("term-a")],
            open_terminals(),
        );

        assert!(result.is_ok());
    }

    /// The terminals open in the permission tests.
    fn open_terminals() -> [String; 2] {
        ["term-a".to_string(), "term-b".to_string()]
    }

    /// The status `authenticate_permission` refuses a request with, while `open_terminals` are
    /// open. `authorization` is the whole header, given `term-a`'s token.
    fn permission_refusal(
        authorization: impl Fn(&str) -> Option<String>,
        tag: Option<&str>,
    ) -> StatusCode {
        let state = BridgeState::new();
        let token_a = state.token_for("term-a");
        state.token_for("term-b");
        let mut headers = loopback_headers(None);
        if let Some(value) = authorization(&token_a) {
            headers.insert("authorization", value.parse().unwrap());
        }

        authenticate_permission(&state, &headers, tag, open_terminals()).unwrap_err().0
    }

    #[test]
    fn permission_requests_without_a_token_are_unauthorized() {
        assert_eq!(permission_refusal(|_| None, Some("term-a")), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn permission_requests_whose_authorization_is_not_bearer_are_unauthorized() {
        for scheme in ["Basic ", "bearer ", "Bearer", ""] {
            assert_eq!(
                permission_refusal(|token| Some(format!("{scheme}{token}")), Some("term-a")),
                StatusCode::UNAUTHORIZED,
                "scheme {scheme:?}"
            );
        }
    }

    #[test]
    fn permission_requests_with_an_unknown_or_empty_token_are_unauthorized() {
        for value in ["Bearer not-the-token", "Bearer "] {
            assert_eq!(
                permission_refusal(|_| Some(value.to_string()), Some("term-a")),
                StatusCode::UNAUTHORIZED,
                "{value:?}"
            );
        }
    }

    #[test]
    fn permission_requests_tagged_as_another_terminal_are_unauthorized() {
        assert_eq!(
            permission_refusal(|token| Some(format!("Bearer {token}")), Some("term-b")),
            StatusCode::UNAUTHORIZED
        );
    }

    #[test]
    fn permission_requests_that_name_no_terminal_are_unauthorized() {
        for tag in [None, Some(""), Some("term-never-opened")] {
            for with_token in [true, false] {
                assert_eq!(
                    permission_refusal(|token| with_token.then(|| format!("Bearer {token}")), tag),
                    StatusCode::UNAUTHORIZED,
                    "tag {tag:?}, token sent: {with_token}"
                );
            }
        }
    }

    #[test]
    fn permission_requests_with_a_closed_terminals_token_are_unauthorized() {
        let state = BridgeState::new();
        let closed = state.token_for("term-closed");

        let result = authenticate_permission(
            &state,
            &loopback_headers(Some(&closed)),
            Some("term-closed"),
            open_terminals(),
        );

        assert_eq!(result.unwrap_err().0, StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn permission_requests_from_a_browser_origin_or_another_host_are_forbidden() {
        for (name, value) in [("origin", "http://evil.example"), ("host", "evil.example:4000")] {
            for with_token in [true, false] {
                let state = BridgeState::new();
                let token_a = state.token_for("term-a");
                let mut headers = loopback_headers(with_token.then_some(token_a.as_str()));
                headers.insert(name, value.parse().unwrap());

                let result =
                    authenticate_permission(&state, &headers, Some("term-a"), open_terminals());

                assert_eq!(
                    result.unwrap_err().0,
                    StatusCode::FORBIDDEN,
                    "{name}, token sent: {with_token}"
                );
            }
        }
    }

    #[test]
    fn permission_requests_with_their_terminals_token_are_attributed_to_it() {
        let state = BridgeState::new();
        state.token_for("term-a");
        let token_b = state.token_for("term-b");

        let result = authenticate_permission(
            &state,
            &loopback_headers(Some(&token_b)),
            Some("term-b"),
            open_terminals(),
        );

        assert_eq!(result.unwrap().id(), "term-b");
    }

    #[test]
    fn mcp_calls_without_a_token_are_unauthorized() {
        let state = BridgeState::new();
        state.token_for("term-a");

        let result = authenticate_mcp_caller(&state, &loopback_headers(None), ["term-a".to_string()]);

        assert_eq!(result.unwrap_err().0, StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn mcp_calls_with_an_unknown_token_are_unauthorized() {
        let state = BridgeState::new();
        state.token_for("term-a");

        let result = authenticate_mcp_caller(
            &state,
            &loopback_headers(Some("not-the-token")),
            ["term-a".to_string()],
        );

        assert_eq!(result.unwrap_err().0, StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn mcp_calls_from_a_browser_origin_are_forbidden() {
        let state = BridgeState::new();
        let token_a = state.token_for("term-a");
        let mut headers = loopback_headers(Some(&token_a));
        headers.insert("origin", "http://evil.example".parse().unwrap());

        let result = authenticate_mcp_caller(&state, &headers, ["term-a".to_string()]);

        assert_eq!(result.unwrap_err().0, StatusCode::FORBIDDEN);
    }

    #[test]
    fn mcp_calls_to_a_non_loopback_host_are_forbidden() {
        let state = BridgeState::new();
        let token_a = state.token_for("term-a");
        let mut headers = loopback_headers(Some(&token_a));
        headers.insert("host", "evil.example:4000".parse().unwrap());

        let result = authenticate_mcp_caller(&state, &headers, ["term-a".to_string()]);

        assert_eq!(result.unwrap_err().0, StatusCode::FORBIDDEN);
    }

    #[test]
    fn mcp_calls_are_attributed_to_the_terminal_whose_token_they_carry() {
        let state = BridgeState::new();
        state.token_for("term-a");
        let token_b = state.token_for("term-b");

        let result = authenticate_mcp_caller(
            &state,
            &loopback_headers(Some(&token_b)),
            ["term-a".to_string(), "term-b".to_string()],
        );

        assert_eq!(result.unwrap().id(), "term-b");
    }

    #[test]
    fn empty_event_batches_require_a_live_terminals_token() {
        let state = BridgeState::new();
        let token_a = state.token_for("term-a");
        let closed_token = state.token_for("term-closed");

        assert_eq!(
            authorize_events(&state, &loopback_headers(None), &[], open_terminals())
                .unwrap_err()
                .0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            authorize_events(
                &state,
                &loopback_headers(Some("not-a-token")),
                &[],
                open_terminals(),
            )
            .unwrap_err()
            .0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            authorize_events(
                &state,
                &loopback_headers(Some(&closed_token)),
                &[],
                open_terminals(),
            )
            .unwrap_err()
            .0,
            StatusCode::UNAUTHORIZED
        );
        assert!(authorize_events(
            &state,
            &loopback_headers(Some(&token_a)),
            &[],
            open_terminals(),
        )
        .is_ok());
    }

    #[test]
    fn host_and_origin_validation_is_strict_and_fail_closed() {
        for valid_host in [
            "127.0.0.1",
            "127.0.0.1:4000",
            "localhost",
            "localhost:4000",
            "LOCALHOST:8080",
        ] {
            let mut headers = HeaderMap::new();
            headers.insert("host", valid_host.parse().unwrap());
            assert!(
                validate_host_and_origin(&headers).is_ok(),
                "expected {valid_host:?} to be accepted"
            );
        }

        // Missing Host header (e.g. HTTP/1.0)
        assert_eq!(
            validate_host_and_origin(&HeaderMap::new()).unwrap_err().0,
            StatusCode::FORBIDDEN
        );

        // Non-UTF-8 Host header
        let mut non_utf8 = HeaderMap::new();
        non_utf8.insert(
            "host",
            axum::http::HeaderValue::from_bytes(b"127.0.0.1:\xff").unwrap(),
        );
        assert_eq!(
            validate_host_and_origin(&non_utf8).unwrap_err().0,
            StatusCode::FORBIDDEN
        );

        // Duplicate Host headers
        let mut dup = HeaderMap::new();
        dup.append("host", "127.0.0.1:4000".parse().unwrap());
        dup.append("host", "evil.example:4000".parse().unwrap());
        assert_eq!(
            validate_host_and_origin(&dup).unwrap_err().0,
            StatusCode::FORBIDDEN
        );

        for invalid_host in [
            "",
            "localhost.attacker.example",
            "localhost.attacker.example:4000",
            "127.0.0.1.attacker.example",
            "127.0.0.1.attacker.example:4000",
            "127.0.0.1:",
            "127.0.0.1:abc",
            "127.0.0.1:99999",
            "127.0.0.1:4000:80",
            "127.0.0.1:+80",
            "evil.example:4000",
            "[::1]:4000",
        ] {
            let mut headers = HeaderMap::new();
            headers.insert("host", invalid_host.parse().unwrap());
            assert_eq!(
                validate_host_and_origin(&headers).unwrap_err().0,
                StatusCode::FORBIDDEN,
                "expected {invalid_host:?} to be forbidden"
            );
        }

        // Any Origin header is forbidden even with a valid loopback Host
        for origin in ["http://evil.example", "http://127.0.0.1:4000", "null", ""] {
            let mut headers = HeaderMap::new();
            headers.insert("host", "127.0.0.1:4000".parse().unwrap());
            headers.insert("origin", origin.parse().unwrap());
            assert_eq!(
                validate_host_and_origin(&headers).unwrap_err().0,
                StatusCode::FORBIDDEN,
                "expected Origin {origin:?} to be forbidden"
            );
        }
    }

    #[tokio::test]
    async fn mcp_get_is_not_allowed_because_quay_offers_no_event_stream() {
        let reply = handle_mcp_get(loopback_headers(None)).await;

        assert_eq!(reply.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(reply.headers().get("allow").unwrap(), "POST");
    }
}
