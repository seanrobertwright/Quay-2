//! Table-driven router integration test covering every route on the loopback event bridge:
//! - Router-level Host/Origin 403 rejections (missing HTTP/1.0 Host, non-UTF-8 Host,
//!   prefix-bypass Host, non-loopback Host, and any Origin header)
//! - Bearer-token auth across every route (including empty `POST /v1/events`,
//!   `GET /v1/commands` wrong-token and foreign-`tag`, `405` on `GET /mcp*`,
//!   and unauthenticated Machina agent-card routes)
//! - Absence of `Access-Control-Allow-Origin` on every response
//! - Agent-card payload hygiene (no tokens, paths, project names, or terminal IDs)

use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::models::Command;
use super::routes::{create_router, AppContext};
use super::server::bind_bridge_listener;
use super::state::BridgeState;
use crate::slices::machina::MachinaManager;
use crate::slices::orchestrator::A2ARouter;
use crate::slices::pty::manager::PtyManager;
use crate::slices::pty::models::{test_terminal, ClaudeStatus, RunKind};
use crate::slices::surface::SurfaceTools;
use crate::test_support::TempDir;
use crate::webview::WebviewEvents;

const REPLY_LIMIT: Duration = Duration::from_secs(10);

struct RawReply {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

impl RawReply {
    fn header(&self, name: &str) -> Option<&str> {
        let lower = name.to_ascii_lowercase();
        self.headers
            .iter()
            .find(|(k, _)| k == &lower)
            .map(|(_, v)| v.as_str())
    }
}

async fn send_raw(port: u16, request: &[u8]) -> RawReply {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    stream.write_all(request).await.unwrap();
    let mut raw = Vec::new();
    tokio::time::timeout(REPLY_LIMIT, stream.read_to_end(&mut raw))
        .await
        .expect("bridge server never replied")
        .unwrap();
    let text = String::from_utf8_lossy(&raw);
    let (head, body) = text
        .split_once("\r\n\r\n")
        .unwrap_or_else(|| panic!("expected HTTP response, got: {text:?}"));
    let mut lines = head.split("\r\n");
    let status_line = lines.next().expect("status line");
    let status = status_line
        .split(' ')
        .nth(1)
        .and_then(|code| code.parse().ok())
        .unwrap_or_else(|| panic!("invalid status line: {status_line:?}"));
    let headers = lines
        .filter_map(|line| {
            let (k, v) = line.split_once(':')?;
            Some((k.trim().to_ascii_lowercase(), v.trim().to_string()))
        })
        .collect::<Vec<_>>();
    let reply = RawReply {
        status,
        headers,
        body: body.to_string(),
    };
    assert!(
        reply.header("access-control-allow-origin").is_none(),
        "bridge must never emit Access-Control-Allow-Origin, got headers: {:?}",
        reply.headers
    );
    reply
}

fn build_http_request(
    version: &str,
    method: &str,
    path: &str,
    extra_headers: &[(&[u8], &[u8])],
    body: Option<&str>,
) -> Vec<u8> {
    let mut req = Vec::new();
    req.extend_from_slice(format!("{method} {path} {version}\r\n").as_bytes());
    for (k, v) in extra_headers {
        req.extend_from_slice(k);
        req.extend_from_slice(b": ");
        req.extend_from_slice(v);
        req.extend_from_slice(b"\r\n");
    }
    if let Some(body) = body {
        req.extend_from_slice(b"Content-Type: application/json\r\n");
        req.extend_from_slice(format!("Content-Length: {}\r\n", body.len()).as_bytes());
    }
    req.extend_from_slice(b"Connection: close\r\n\r\n");
    if let Some(body) = body {
        req.extend_from_slice(body.as_bytes());
    }
    req
}

enum RouteKind {
    Authenticated {
        /// Optional path/body override exercising a foreign terminal's tag with `term-a`'s token.
        foreign_tag: Option<(&'static str, Option<String>)>,
        /// Optional hook run right before the valid authenticated request (e.g. enqueue command).
        prepare_valid: Option<fn(&BridgeState)>,
    },
    MethodNotAllowed,
    PublicAgentCard,
}

struct RouteSpec {
    label: &'static str,
    method: &'static str,
    path: &'static str,
    body: Option<String>,
    kind: RouteKind,
}

fn enqueue_dummy_command(bridge_state: &BridgeState) {
    bridge_state.enqueue_command(
        "term-a",
        Command {
            id: "cmd-1".to_string(),
            command_type: "noop".to_string(),
            text: None,
            as_user: None,
        },
    );
}

fn assert_agent_card_hygiene(
    route: &str,
    body: &str,
    forbidden_substrings: &[&str],
) {
    let card: Value = serde_json::from_str(body)
        .unwrap_or_else(|e| panic!("{route}: invalid JSON agent card: {e}; body={body:?}"));
    let obj = card
        .as_object()
        .unwrap_or_else(|| panic!("{route}: agent card must be a JSON object"));
    assert_eq!(obj.get("name").and_then(Value::as_str), Some("machina"));

    for forbidden in forbidden_substrings {
        assert!(
            !body.contains(forbidden),
            "{route}: agent card leaked forbidden value {forbidden:?} in {body}"
        );
    }

    let lower = body.to_ascii_lowercase();
    for forbidden_key in ["token", "secret", "projectpath", "terminalid", "e:\\", "c:\\"] {
        assert!(
            !lower.contains(forbidden_key),
            "{route}: agent card leaked forbidden marker {forbidden_key:?} in {body}"
        );
    }
}

#[tokio::test]
async fn event_bridge_router_enforces_host_origin_auth_and_agent_card_hygiene() {
    let dir = TempDir::new("bridge-router-security");
    let bridge_state = BridgeState::new();
    let pty_manager = PtyManager::new();

    let mut term_a = test_terminal("term-a", RunKind::Claude, ClaudeStatus::Idle);
    term_a.project_path = "E:\\Projects\\SecretProjectAlpha".to_string();
    let mut term_b = test_terminal("term-b", RunKind::Claude, ClaudeStatus::Idle);
    term_b.project_path = "E:\\Projects\\SecretProjectBeta".to_string();
    pty_manager.insert_test_terminal(term_a);
    pty_manager.insert_test_terminal(term_b);

    let token_a = bridge_state.token_for("term-a");
    let token_b = bridge_state.token_for("term-b");

    let machina_manager = MachinaManager::with_paths(dir.join("state.json"), dir.join("vault"));
    let listener = bind_bridge_listener(None).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    bridge_state.set_port(port);

    let router = create_router(AppContext {
        bridge_state: bridge_state.clone(),
        pty_manager: pty_manager.clone(),
        a2a_router: A2ARouter::new(),
        machina_manager,
        surfaces: SurfaceTools::new(),
        webview: WebviewEvents::to(|_, _| {}),
    });
    let server = tokio::spawn(async move {
        axum::serve(listener, router.into_make_service()).await.unwrap();
    });

    let event_body = |tag: &str| {
        json!({
            "events": [{
                "v": 1,
                "boot": "boot-1",
                "seq": 1,
                "ts": 0,
                "sessionId": "sess-1",
                "tag": tag,
                "type": "turn.completed",
                "data": { "answer": "ok" }
            }]
        })
        .to_string()
    };
    let permission_body = |tag: &str| {
        json!({
            "requestId": format!("req-{tag}"),
            "sessionId": "sess-1",
            "tag": tag,
            "tool": "Bash",
            "input": { "command": "echo hi" }
        })
        .to_string()
    };
    let mcp_ping_body = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }).to_string();

    let routes = vec![
        RouteSpec {
            label: "POST /v1/events",
            method: "POST",
            path: "/v1/events",
            body: Some(event_body("term-a")),
            kind: RouteKind::Authenticated {
                foreign_tag: Some(("/v1/events", Some(event_body("term-b")))),
                prepare_valid: None,
            },
        },
        RouteSpec {
            label: "POST /v1/events (empty batch)",
            method: "POST",
            path: "/v1/events",
            body: Some(json!({ "events": [] }).to_string()),
            kind: RouteKind::Authenticated {
                foreign_tag: None,
                prepare_valid: None,
            },
        },
        RouteSpec {
            label: "GET /v1/commands",
            method: "GET",
            path: "/v1/commands?tag=term-a",
            body: None,
            kind: RouteKind::Authenticated {
                foreign_tag: Some(("/v1/commands?tag=term-b", None)),
                prepare_valid: Some(enqueue_dummy_command),
            },
        },
        RouteSpec {
            label: "POST /v1/permission",
            method: "POST",
            path: "/v1/permission",
            body: Some(permission_body("term-a")),
            kind: RouteKind::Authenticated {
                foreign_tag: Some(("/v1/permission", Some(permission_body("term-b")))),
                prepare_valid: None,
            },
        },
        RouteSpec {
            label: "POST /mcp",
            method: "POST",
            path: "/mcp",
            body: Some(mcp_ping_body.clone()),
            kind: RouteKind::Authenticated {
                foreign_tag: None,
                prepare_valid: None,
            },
        },
        RouteSpec {
            label: "POST /mcp/{launch}",
            method: "POST",
            path: "/mcp/1",
            body: Some(mcp_ping_body),
            kind: RouteKind::Authenticated {
                foreign_tag: None,
                prepare_valid: None,
            },
        },
        RouteSpec {
            label: "GET /mcp",
            method: "GET",
            path: "/mcp",
            body: None,
            kind: RouteKind::MethodNotAllowed,
        },
        RouteSpec {
            label: "GET /mcp/{launch}",
            method: "GET",
            path: "/mcp/1",
            body: None,
            kind: RouteKind::MethodNotAllowed,
        },
        RouteSpec {
            label: "GET /.well-known/agent.json",
            method: "GET",
            path: "/.well-known/agent.json",
            body: None,
            kind: RouteKind::PublicAgentCard,
        },
        RouteSpec {
            label: "GET /a2a/machina-praxis",
            method: "GET",
            path: "/a2a/machina-praxis",
            body: None,
            kind: RouteKind::PublicAgentCard,
        },
    ];

    let loopback_ip_host = format!("127.0.0.1:{port}");
    let loopback_localhost = format!("localhost:{port}");
    let valid_auth = format!("Bearer {token_a}");
    let wrong_auth = "Bearer not-a-valid-token";
    let dir_path = dir.path().to_string_lossy().to_string();
    let forbidden_card_values = [
        token_a.as_str(),
        token_b.as_str(),
        dir_path.as_str(),
        "SecretProjectAlpha",
        "SecretProjectBeta",
        "term-a",
        "term-b",
    ];

    for route in &routes {
        let body = route.body.as_deref();

        // 1. Router-level Host/Origin 403 rejections (must reject even with valid bearer token)
        let host_origin_cases: Vec<(&str, &str, Vec<(&[u8], &[u8])>)> = vec![
            (
                "missing Host (HTTP/1.0)",
                "HTTP/1.0",
                vec![(b"Authorization", valid_auth.as_bytes())],
            ),
            (
                "non-UTF-8 Host",
                "HTTP/1.1",
                vec![
                    (b"Host", b"127.0.0.1\xff"),
                    (b"Authorization", valid_auth.as_bytes()),
                ],
            ),
            (
                "prefix-bypass localhost Host",
                "HTTP/1.1",
                vec![
                    (b"Host", b"localhost.attacker.example:4000"),
                    (b"Authorization", valid_auth.as_bytes()),
                ],
            ),
            (
                "prefix-bypass 127.0.0.1 Host",
                "HTTP/1.1",
                vec![
                    (b"Host", b"127.0.0.1.attacker.example:4000"),
                    (b"Authorization", valid_auth.as_bytes()),
                ],
            ),
            (
                "non-loopback Host",
                "HTTP/1.1",
                vec![
                    (b"Host", b"evil.example:4000"),
                    (b"Authorization", valid_auth.as_bytes()),
                ],
            ),
            (
                "cross-origin Origin header",
                "HTTP/1.1",
                vec![
                    (b"Host", loopback_ip_host.as_bytes()),
                    (b"Origin", b"http://evil.example"),
                    (b"Authorization", valid_auth.as_bytes()),
                ],
            ),
            (
                "same-origin Origin header",
                "HTTP/1.1",
                vec![
                    (b"Host", loopback_localhost.as_bytes()),
                    (b"Origin", b"http://localhost:4000"),
                    (b"Authorization", valid_auth.as_bytes()),
                ],
            ),
            (
                "null Origin header",
                "HTTP/1.1",
                vec![
                    (b"Host", loopback_ip_host.as_bytes()),
                    (b"Origin", b"null"),
                    (b"Authorization", valid_auth.as_bytes()),
                ],
            ),
        ];

        for (case_name, version, headers) in host_origin_cases {
            let req = build_http_request(version, route.method, route.path, &headers, body);
            let reply = send_raw(port, &req).await;
            assert_eq!(
                reply.status, 403,
                "{}: expected 403 for {case_name}, got {} ({:?})",
                route.label, reply.status, reply.body
            );
        }

        // 2. Per-route auth and behavior checks under valid loopback Host
        match &route.kind {
            RouteKind::Authenticated {
                foreign_tag,
                prepare_valid,
            } => {
                // Missing bearer token -> 401
                let req = build_http_request(
                    "HTTP/1.1",
                    route.method,
                    route.path,
                    &[(b"Host", loopback_ip_host.as_bytes())],
                    body,
                );
                let reply = send_raw(port, &req).await;
                assert_eq!(
                    reply.status, 401,
                    "{}: expected 401 without token, got {} ({:?})",
                    route.label, reply.status, reply.body
                );

                // Wrong bearer token -> 401
                let req = build_http_request(
                    "HTTP/1.1",
                    route.method,
                    route.path,
                    &[
                        (b"Host", loopback_ip_host.as_bytes()),
                        (b"Authorization", wrong_auth.as_bytes()),
                    ],
                    body,
                );
                let reply = send_raw(port, &req).await;
                assert_eq!(
                    reply.status, 401,
                    "{}: expected 401 with wrong token, got {} ({:?})",
                    route.label, reply.status, reply.body
                );

                // Foreign tag with valid token_a -> 401
                if let Some((foreign_path, foreign_body)) = foreign_tag {
                    let req = build_http_request(
                        "HTTP/1.1",
                        route.method,
                        foreign_path,
                        &[
                            (b"Host", loopback_ip_host.as_bytes()),
                            (b"Authorization", valid_auth.as_bytes()),
                        ],
                        foreign_body.as_deref(),
                    );
                    let reply = send_raw(port, &req).await;
                    assert_eq!(
                        reply.status, 401,
                        "{}: expected 401 for foreign tag, got {} ({:?})",
                        route.label, reply.status, reply.body
                    );
                }

                // Valid token + valid loopback Host -> 200
                if let Some(prepare) = prepare_valid {
                    prepare(&bridge_state);
                }
                let req = build_http_request(
                    "HTTP/1.1",
                    route.method,
                    route.path,
                    &[
                        (b"Host", loopback_localhost.as_bytes()),
                        (b"Authorization", valid_auth.as_bytes()),
                    ],
                    body,
                );
                let reply = send_raw(port, &req).await;
                assert_eq!(
                    reply.status, 200,
                    "{}: expected 200 with valid token, got {} ({:?})",
                    route.label, reply.status, reply.body
                );
            }
            RouteKind::MethodNotAllowed => {
                let req = build_http_request(
                    "HTTP/1.1",
                    route.method,
                    route.path,
                    &[(b"Host", loopback_ip_host.as_bytes())],
                    None,
                );
                let reply = send_raw(port, &req).await;
                assert_eq!(
                    reply.status, 405,
                    "{}: expected 405 on GET, got {} ({:?})",
                    route.label, reply.status, reply.body
                );
                assert_eq!(
                    reply.header("allow"),
                    Some("POST"),
                    "{}: expected Allow: POST header",
                    route.label
                );
            }
            RouteKind::PublicAgentCard => {
                // Unauthenticated request with valid loopback Host -> 200
                let req = build_http_request(
                    "HTTP/1.1",
                    route.method,
                    route.path,
                    &[(b"Host", loopback_localhost.as_bytes())],
                    None,
                );
                let reply = send_raw(port, &req).await;
                assert_eq!(
                    reply.status, 200,
                    "{}: expected 200 unauthenticated, got {} ({:?})",
                    route.label, reply.status, reply.body
                );
                assert_agent_card_hygiene(route.label, &reply.body, &forbidden_card_values);
            }
        }
    }

    server.abort();
}
