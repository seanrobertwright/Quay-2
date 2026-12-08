//! Security guarantees at the same HTTP router that serves agent CLIs.

use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::routes::{AppContext, create_router};
use super::server::bind_bridge_listener;
use super::{BridgeState, Command};
use crate::slices::machina::MachinaManager;
use crate::slices::orchestrator::A2ARouter;
use crate::slices::pty::manager::PtyManager;
use crate::slices::pty::models::{ClaudeStatus, RunKind, test_terminal};
use crate::slices::surface::SurfaceTools;
use crate::test_support::TempDir;
use crate::webview::WebviewEvents;

struct TestBridge {
    port: u16,
    token: String,
    foreign_token: String,
    bridge_state: BridgeState,
    server: tokio::task::JoinHandle<()>,
    dir: TempDir,
}

impl Drop for TestBridge {
    fn drop(&mut self) {
        self.server.abort();
    }
}

impl TestBridge {
    async fn start() -> Self {
        let dir = TempDir::new("bridge-security");
        let bridge_state = BridgeState::new();
        let token = bridge_state.token_for("term-private");
        let pty_manager = PtyManager::new();
        let mut terminal = test_terminal("term-private", RunKind::Claude, ClaudeStatus::Idle);
        terminal.name = "Private Project".to_string();
        terminal.project_path = dir.join("private-project").to_string_lossy().into_owned();
        pty_manager.insert_test_terminal(terminal);
        pty_manager.insert_test_terminal(test_terminal(
            "term-foreign",
            RunKind::Claude,
            ClaudeStatus::Idle,
        ));
        let foreign_token = bridge_state.token_for("term-foreign");
        let listener = bind_bridge_listener(None).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        bridge_state.set_port(port);
        let router = create_router(AppContext {
            bridge_state: bridge_state.clone(),
            pty_manager,
            a2a_router: A2ARouter::new(),
            machina_manager: MachinaManager::with_paths(dir.join("state.json"), dir.join("vault")),
            surfaces: SurfaceTools::new(),
            webview: WebviewEvents::to(|_, _| {}),
        });
        let server = tokio::spawn(async move {
            axum::serve(listener, router.into_make_service())
                .await
                .unwrap();
        });
        Self {
            port,
            token,
            foreign_token,
            bridge_state,
            server,
            dir,
        }
    }

    fn queue_command(&self) {
        self.bridge_state.enqueue_command(
            "term-private",
            Command {
                id: "command-private".to_string(),
                command_type: "message".to_string(),
                text: Some("private command".to_string()),
                as_user: None,
            },
        );
    }

    /// Raw HTTP/1.0 lets missing Host and non-UTF-8 header bytes reach the router unchanged.
    async fn request(&self, method: &str, path: &str, headers: &[u8], body: &Value) -> Reply {
        tokio::time::timeout(Duration::from_secs(30), async {
            let body = body.to_string();
            let mut request = format!(
                "{method} {path} HTTP/1.0\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                body.len()
            ).into_bytes();
            request.extend_from_slice(headers);
            request.extend_from_slice(b"\r\n");
            request.extend_from_slice(body.as_bytes());
            let mut stream = TcpStream::connect(("127.0.0.1", self.port)).await.unwrap();
            stream.write_all(&request).await.unwrap();
            let mut reply = String::new();
            stream.read_to_string(&mut reply).await.unwrap();
            let (head, body) = reply.split_once("\r\n\r\n").expect("an HTTP reply");
            let status = head.split(' ').nth(1).unwrap().parse().unwrap();
            Reply { status, headers: head.to_ascii_lowercase(), body: body.to_string() }
        }).await.expect("the bridge did not reply")
    }
}

struct Reply {
    status: u16,
    headers: String,
    body: String,
}

struct RouteCase {
    method: &'static str,
    path: &'static str,
    body: Value,
    without_token: u16,
    with_token: u16,
}

/// All methods registered by `create_router`, including both MCP and agent-card aliases.
fn routes() -> Vec<RouteCase> {
    let events = json!({"events": [{
        "v": 1, "boot": "test-boot", "seq": 1, "ts": 0, "sessionId": "private-session",
        "tag": "term-private", "type": "test.event", "data": {}
    }]});
    let foreign_events = json!({"events": [{
        "v": 1, "boot": "test-boot", "seq": 1, "ts": 0, "sessionId": "private-session",
        "tag": "term-foreign", "type": "test.event", "data": {}
    }]});
    let permission = json!({
        "requestId": "private-request", "sessionId": "private-session",
        "tag": "term-private", "tool": "Read", "input": {}
    });
    let foreign_permission = json!({
        "requestId": "foreign-request", "sessionId": "private-session",
        "tag": "term-foreign", "tool": "Read", "input": {}
    });
    let ping = json!({"jsonrpc": "2.0", "id": 1, "method": "ping"});
    vec![
        RouteCase {
            method: "POST",
            path: "/v1/events",
            body: events,
            without_token: 401,
            with_token: 200,
        },
        RouteCase {
            method: "POST",
            path: "/v1/events",
            body: foreign_events,
            without_token: 401,
            with_token: 401,
        },
        RouteCase {
            method: "POST",
            path: "/v1/events",
            body: json!({"events": []}),
            without_token: 401,
            with_token: 200,
        },
        RouteCase {
            method: "GET",
            path: "/v1/commands?tag=term-private",
            body: Value::Null,
            without_token: 401,
            with_token: 200,
        },
        RouteCase {
            method: "GET",
            path: "/v1/commands?tag=term-foreign",
            body: Value::Null,
            without_token: 401,
            with_token: 401,
        },
        RouteCase {
            method: "POST",
            path: "/v1/permission",
            body: permission,
            without_token: 401,
            with_token: 200,
        },
        RouteCase {
            method: "POST",
            path: "/v1/permission",
            body: foreign_permission,
            without_token: 401,
            with_token: 401,
        },
        RouteCase {
            method: "POST",
            path: "/mcp",
            body: ping.clone(),
            without_token: 401,
            with_token: 200,
        },
        RouteCase {
            method: "POST",
            path: "/mcp/1",
            body: ping,
            without_token: 401,
            with_token: 200,
        },
        RouteCase {
            method: "GET",
            path: "/mcp",
            body: Value::Null,
            without_token: 405,
            with_token: 405,
        },
        RouteCase {
            method: "GET",
            path: "/mcp/1",
            body: Value::Null,
            without_token: 405,
            with_token: 405,
        },
        RouteCase {
            method: "GET",
            path: "/.well-known/agent.json",
            body: Value::Null,
            without_token: 200,
            with_token: 200,
        },
        RouteCase {
            method: "GET",
            path: "/a2a/machina-praxis",
            body: Value::Null,
            without_token: 200,
            with_token: 200,
        },
    ]
}

#[tokio::test]
async fn every_route_enforces_loopback_headers_before_authentication_or_body_parsing() {
    let bridge = TestBridge::start().await;
    let forbidden_headers: &[&[u8]] = &[
        b"",
        b"Host: \xff\r\n",
        b"Host: 127.0.0.1\xff\r\n",
        b"Host: localhost.attacker.example\r\n",
        b"Host: 127.0.0.1.attacker.example\r\n",
        b"Host: 127.0.0.10\r\n",
        b"Host: attacker.example:4000\r\n",
        b"Host: localhost:\r\n",
        b"Host: localhost:bogus\r\n",
        b"Host: localhost:4000:5000\r\n",
        b"Host: localhost:65536\r\n",
        b"Host: localhost:4000@attacker.example\r\n",
        b"Host: localhost\r\nOrigin: https://attacker.example\r\n",
        b"Host: localhost\r\nOrigin: http://localhost\r\n",
        b"Host: localhost\r\nOrigin: null\r\n",
        b"Host: localhost\r\nOrigin: \r\n",
        b"Host: localhost\r\nOrigin: \xff\r\n",
    ];

    for route in routes() {
        for headers in forbidden_headers {
            for authorization in [None, Some("invalid"), Some(bridge.token.as_str())] {
                let mut headers = headers.to_vec();
                if let Some(token) = authorization {
                    headers
                        .extend_from_slice(format!("Authorization: Bearer {token}\r\n").as_bytes());
                }
                // `null` also proves middleware precedes JSON extraction for POST routes.
                let reply = bridge
                    .request(route.method, route.path, &headers, &Value::Null)
                    .await;

                assert_eq!(
                    reply.status, 403,
                    "{} {} headers={headers:?}",
                    route.method, route.path
                );
                assert!(!reply.headers.contains("access-control-allow-origin:"));
            }
        }
    }
}

#[tokio::test]
async fn every_route_pins_authentication_and_never_enables_cors() {
    let bridge = TestBridge::start().await;

    for route in routes() {
        for host in ["127.0.0.1", "localhost", "127.0.0.1:4000", "localhost:4000"] {
            for (token, expected) in [
                (None, route.without_token),
                (Some("invalid"), route.without_token),
                (Some(bridge.token.as_str()), route.with_token),
            ] {
                bridge.queue_command();
                let mut headers = format!("Host: {host}\r\n");
                if let Some(token) = token {
                    headers.push_str(&format!("Authorization: Bearer {token}\r\n"));
                }
                let reply = bridge
                    .request(route.method, route.path, headers.as_bytes(), &route.body)
                    .await;

                assert_eq!(
                    reply.status, expected,
                    "{} {} host={host} token={token:?}",
                    route.method, route.path
                );
                assert!(!reply.headers.contains("access-control-allow-origin:"));
                if route.method == "GET" && route.path.starts_with("/mcp") {
                    assert!(reply.headers.lines().any(|line| line == "allow: post"));
                }
                if route.path == "/.well-known/agent.json" || route.path == "/a2a/machina-praxis" {
                    let card: Value = serde_json::from_str(&reply.body).unwrap();
                    assert_eq!(card["name"], "machina");
                    assert_eq!(card["url"], format!("http://127.0.0.1:{}/mcp", bridge.port));
                    let dir_path = bridge.dir.path().to_string_lossy();
                    for private in [
                        bridge.token.as_str(),
                        bridge.foreign_token.as_str(),
                        dir_path.as_ref(),
                        "term-private",
                        "term-foreign",
                        "Private Project",
                        "private-project",
                        "bridge-security",
                        "private-session",
                    ] {
                        assert!(!reply.body.contains(private), "agent card leaked {private}");
                    }
                    let lower = reply.body.to_ascii_lowercase();
                    for marker in ["token", "secret", "projectpath", "terminalid", "e:\\", "c:\\"] {
                        assert!(!lower.contains(marker), "agent card leaked marker {marker}");
                    }
                }
            }
        }
    }
}

#[tokio::test]
async fn empty_event_batches_require_a_known_terminals_token() {
    let bridge = TestBridge::start().await;

    for (authorization, expected) in [
        (None, 401),
        (Some("Bearer invalid".to_string()), 401),
        (
            Some(format!(
                "Bearer {}",
                bridge.bridge_state.token_for("term-closed")
            )),
            401,
        ),
        (Some(format!("Bearer {}", bridge.token)), 200),
    ] {
        let mut headers = "Host: 127.0.0.1\r\n".to_string();
        if let Some(value) = authorization {
            headers.push_str(&format!("Authorization: {value}\r\n"));
        }
        let reply = bridge
            .request(
                "POST",
                "/v1/events",
                headers.as_bytes(),
                &json!({"events": []}),
            )
            .await;

        assert_eq!(reply.status, expected);
        assert!(!reply.headers.contains("access-control-allow-origin:"));
    }
}
