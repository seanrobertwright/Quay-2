//! What Quay's MCP server gives each terminal, as that terminal's CLI sees it: `POST /mcp` over a
//! real loopback listener, with the terminal's token.

use serde_json::{json, Value};

use super::mcp_tests::TestBridge;
use crate::slices::pty::models::{BusLevel, ClaudeStatus, RunKind, ALL_RUN_KINDS};
use crate::slices::pty::plugin_watch::LaunchRef;

/// The tools every full peer has had since before surfaces.
const BUS_TOOLS: [&str; 7] = [
    "quay_list_agents",
    "quay_send_message",
    "quay_broadcast",
    "quay_get_agent_status",
    "machina_submit_work_order",
    "machina_get_work_order",
    "machina_submit_deliverable",
];

const SURFACE_TOOLS: [&str; 6] = [
    "quay_ask",
    "quay_review",
    "quay_board",
    "quay_surface",
    "quay_surface_guide",
    "quay_surface_read",
];

const FULL_PEERS: [RunKind; 4] = [RunKind::Claude, RunKind::Codex, RunKind::OpenCode, RunKind::Pig];

async fn reply(bridge: &TestBridge, method: &str, params: Value) -> Value {
    bridge.post(&json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params })).await.json()
}

async fn result(bridge: &TestBridge, method: &str, params: Value) -> Value {
    let reply = reply(bridge, method, params).await;
    assert!(reply["error"].is_null(), "{reply}");
    reply["result"].clone()
}

async fn listed(bridge: &TestBridge) -> Vec<String> {
    let list = result(bridge, "tools/list", json!({})).await;
    list["tools"].as_array().unwrap().iter().map(|tool| tool["name"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn a_full_peer_is_listed_the_bus_tools_before_the_surface_tools_and_any_other_terminal_only_these() {
    for run_kind in ALL_RUN_KINDS {
        let bridge = TestBridge::start_with(run_kind).await;

        let tools = listed(&bridge).await;

        let bus: &[&str] = if FULL_PEERS.contains(&run_kind) { &BUS_TOOLS } else { &[] };
        assert_eq!(tools, [bus, &SURFACE_TOOLS].concat(), "{run_kind:?}");
    }
}

#[tokio::test]
async fn the_tools_a_terminal_is_listed_are_the_tools_it_may_call() {
    for run_kind in ALL_RUN_KINDS {
        let bridge = TestBridge::start_with(run_kind).await;
        let listed = listed(&bridge).await;

        let mut accepted = Vec::new();
        for tool in [&BUS_TOOLS[..], &SURFACE_TOOLS, &["quay_unheard_of", ""]].concat() {
            let reply = reply(&bridge, "tools/call", json!({ "name": tool, "arguments": {} })).await;
            if reply["error"]["message"] != format!("Unknown tool: {tool}") {
                accepted.push(tool);
            }
        }

        assert_eq!(accepted, listed, "{run_kind:?}");
        assert!(SURFACE_TOOLS.iter().all(|tool| accepted.contains(tool)), "{run_kind:?}: {accepted:?}");
    }
}

#[tokio::test]
async fn a_terminal_is_refused_a_tool_it_is_not_listed_before_anything_is_done() {
    for run_kind in [RunKind::Antigravity, RunKind::Grok, RunKind::Copilot] {
        let bridge = TestBridge::start_with(run_kind).await;

        for tool in BUS_TOOLS {
            let arguments = json!({
                "target_terminal_id": "term-mcp",
                "terminal_id": "term-mcp",
                "message": "hi",
                "wait_for_reply": false,
                "text": "hi",
                "work_order_id": "WO-1",
            });

            let reply = reply(&bridge, "tools/call", json!({ "name": tool, "arguments": arguments })).await;

            assert_eq!(
                (&reply["result"], &reply["error"]),
                (&Value::Null, &json!({ "code": -32602, "message": format!("Unknown tool: {tool}") })),
                "{run_kind:?}"
            );
        }
        assert!(bridge.pty_manager.test_input("term-mcp").is_empty(), "{run_kind:?}");
    }
}

#[tokio::test]
async fn a_terminal_without_the_bus_tools_still_has_the_surface_tools() {
    let bridge = TestBridge::start_with(RunKind::Antigravity).await;

    let rejected = result(&bridge, "tools/call", json!({ "name": "quay_ask", "arguments": {} })).await;

    assert_eq!(rejected["isError"], true, "quay_ask read the call: {rejected}");
}

#[tokio::test]
async fn the_guide_is_returned_to_every_terminal() {
    for run_kind in ALL_RUN_KINDS {
        let bridge = TestBridge::start_with(run_kind).await;

        let guide = result(&bridge, "tools/call", json!({ "name": "quay_surface_guide" })).await;

        let text = guide["content"][0]["text"].as_str().unwrap_or_else(|| panic!("{run_kind:?}: {guide}"));
        assert!(guide["isError"].is_null() && text.starts_with("# Raw surfaces"), "{run_kind:?}: {text}");
    }
}

#[tokio::test]
async fn a_claude_terminal_whose_plugin_is_silent_keeps_the_bus_tools() {
    let bridge = TestBridge::start_with(RunKind::Claude).await;
    bridge.pty_manager.update_status("term-mcp", ClaudeStatus::Unknown);
    let level = bridge.pty_manager.get_info("term-mcp").unwrap().bus_level();
    assert_eq!(level, Some(BusLevel::Listener));

    assert_eq!(listed(&bridge).await[..BUS_TOOLS.len()], BUS_TOOLS);
    let agents = result(&bridge, "tools/call", json!({ "name": "quay_list_agents" })).await;
    assert!(agents["content"][0]["text"].is_string(), "{agents}");
}

/// The words of `text` that are written as Quay names its tools.
fn tools_named_in(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .filter(|word| word.starts_with("quay_") || word.starts_with("machina_"))
        .map(str::to_string)
        .collect()
}

#[tokio::test]
async fn the_instructions_name_each_tool_the_terminal_has_once_and_no_other() {
    for run_kind in ALL_RUN_KINDS {
        let bridge = TestBridge::start_with(run_kind).await;
        let params = json!({ "protocolVersion": "2025-11-25", "capabilities": {} });

        let initialized = result(&bridge, "initialize", params).await;

        let text = initialized["instructions"].as_str().unwrap_or_else(|| panic!("{run_kind:?}: {initialized}"));
        assert_eq!(tools_named_in(text), listed(&bridge).await, "{run_kind:?}");
    }
}

fn handshake() -> Value {
    let params = json!({ "protocolVersion": "2025-11-25", "capabilities": {} });
    json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": params })
}

/// The handshake of the CLI that `launch` started, at the URL Quay starts it with.
async fn shake_hands(bridge: &TestBridge, launch: &LaunchRef) {
    let reply = bridge.post_to(&format!("/mcp/{}", launch.launch), &handshake()).await;
    assert_eq!(reply.status, 200, "{}", reply.body);
    assert_eq!(reply.json()["result"]["serverInfo"]["name"], "quay-a2a", "{}", reply.body);
}

#[tokio::test]
async fn a_terminals_handshake_is_recorded_for_it_alone_and_no_other_request_is_one() {
    let bridge = TestBridge::start_with(RunKind::Antigravity).await;
    let terminals = &bridge.pty_manager;
    let launch = terminals.begin_launch("term-mcp", RunKind::Antigravity);
    let other = terminals.begin_launch("term-other", RunKind::Claude);
    result(&bridge, "ping", json!({})).await;
    listed(&bridge).await;
    assert!(!terminals.handshake_seen("term-mcp"));

    shake_hands(&bridge, &other).await;
    assert!(!terminals.handshake_seen("term-other"), "the token is not its own");

    shake_hands(&bridge, &launch).await;

    assert!(terminals.handshake_seen("term-mcp"));
    assert!(!terminals.handshake_seen("term-other"));
}

#[tokio::test]
async fn a_handshake_is_cleared_when_its_terminal_exits() {
    let bridge = TestBridge::start_with(RunKind::Claude).await;
    let terminals = &bridge.pty_manager;
    let launch = terminals.begin_launch("term-mcp", RunKind::Claude);
    shake_hands(&bridge, &launch).await;
    assert!(terminals.handshake_seen("term-mcp"));

    terminals.exit_launch(&launch, Some(0));

    assert!(!terminals.handshake_seen("term-mcp"));
    shake_hands(&bridge, &launch).await;
    assert!(!terminals.handshake_seen("term-mcp"), "it is from a process that outlived the terminal's");
}

#[tokio::test]
async fn a_handshake_is_cleared_at_relaunch_and_an_old_launchs_exit_leaves_the_new_ones() {
    let bridge = TestBridge::start_with(RunKind::Claude).await;
    let terminals = &bridge.pty_manager;
    let old = terminals.begin_launch("term-mcp", RunKind::Claude);
    shake_hands(&bridge, &old).await;
    assert!(terminals.handshake_seen("term-mcp"));

    let new = terminals.begin_launch("term-mcp", RunKind::Claude);
    assert!(!terminals.handshake_seen("term-mcp"));

    // The terminal is listed as it was until the relaunch has finished
    terminals.update_status("term-mcp", ClaudeStatus::Exited);
    shake_hands(&bridge, &new).await;
    terminals.exit_launch(&old, Some(0));
    assert!(terminals.handshake_seen("term-mcp"));
}

#[tokio::test]
async fn an_old_launchs_handshake_after_a_relaunch_is_not_the_new_ones() {
    let bridge = TestBridge::start_with(RunKind::Claude).await;
    let terminals = &bridge.pty_manager;
    let old = terminals.begin_launch("term-mcp", RunKind::Claude);
    let new = terminals.begin_launch("term-mcp", RunKind::Claude);

    shake_hands(&bridge, &old).await;
    assert!(!terminals.handshake_seen("term-mcp"));

    shake_hands(&bridge, &new).await;
    assert!(terminals.handshake_seen("term-mcp"));
}

#[tokio::test]
async fn a_handshake_that_names_no_launch_is_answered_and_not_recorded() {
    let bridge = TestBridge::start_with(RunKind::Claude).await;
    bridge.pty_manager.begin_launch("term-mcp", RunKind::Claude);

    let reply = bridge.post_to("/mcp", &handshake()).await;

    assert_eq!(reply.json()["result"]["serverInfo"]["name"], "quay-a2a", "{}", reply.body);
    assert!(!bridge.pty_manager.handshake_seen("term-mcp"));
}

#[tokio::test]
async fn a_launch_that_is_no_number_is_refused() {
    let bridge = TestBridge::start_with(RunKind::Claude).await;

    for launch in ["-1", "1.5", "x", "99999999999999999999"] {
        let reply = bridge.post_to(&format!("/mcp/{launch}"), &handshake()).await;
        assert_eq!(reply.status, 400, "{launch}: {}", reply.body);
    }
}

#[tokio::test]
async fn a_closed_terminal_has_no_handshake() {
    let bridge = TestBridge::start_with(RunKind::Claude).await;
    let launch = bridge.pty_manager.begin_launch("term-mcp", RunKind::Claude);
    shake_hands(&bridge, &launch).await;
    assert!(bridge.pty_manager.handshake_seen("term-mcp"));

    bridge.pty_manager.kill("term-mcp").unwrap();

    assert!(!bridge.pty_manager.handshake_seen("term-mcp"));
}

#[tokio::test]
async fn a2a_tools_are_strictly_scoped_to_callers_project_and_peer_only() {
    let bridge = TestBridge::start_with(RunKind::Claude).await;
    let caller = bridge.pty_manager.get_info("term-mcp").unwrap();
    let project = caller.project_path.clone();
    let other_project = format!("{project}-other");

    let mut same_peer = crate::slices::pty::models::test_terminal(
        "term-same-peer",
        RunKind::Claude,
        ClaudeStatus::Idle,
    );
    same_peer.name = "same-peer".to_string();
    same_peer.project_path = project.clone();

    let mut same_shell = crate::slices::pty::models::test_terminal(
        "term-same-shell",
        RunKind::PowerShell,
        ClaudeStatus::Unknown,
    );
    same_shell.name = "same-shell".to_string();
    same_shell.project_path = project.clone();

    let mut foreign_peer = crate::slices::pty::models::test_terminal(
        "term-foreign-peer",
        RunKind::Claude,
        ClaudeStatus::Idle,
    );
    foreign_peer.name = "foreign-peer".to_string();
    foreign_peer.project_path = other_project.clone();

    bridge.pty_manager.insert_test_terminal(same_peer);
    bridge.pty_manager.insert_test_terminal(same_shell);
    bridge.pty_manager.insert_test_terminal(foreign_peer);

    // quay_list_agents only lists same-project peers
    let listed = result(&bridge, "tools/call", json!({ "name": "quay_list_agents", "arguments": {} })).await;
    let listed_text = listed["content"][0]["text"].as_str().unwrap();
    assert!(listed_text.contains("term-mcp"), "{listed_text}");
    assert!(listed_text.contains("term-same-peer"), "{listed_text}");
    assert!(!listed_text.contains("term-foreign-peer"), "leaked foreign peer: {listed_text}");
    assert!(!listed_text.contains("term-same-shell"), "listed plain shell: {listed_text}");

    // quay_get_agent_status succeeds for same-project peer, refuses foreign peer by id and name
    let ok_status = result(
        &bridge,
        "tools/call",
        json!({ "name": "quay_get_agent_status", "arguments": { "terminal_id": "term-same-peer" } }),
    )
    .await;
    assert!(ok_status["content"][0]["text"].as_str().unwrap().contains("term-same-peer"));

    for target in ["term-foreign-peer", "foreign-peer"] {
        let err = reply(
            &bridge,
            "tools/call",
            json!({ "name": "quay_get_agent_status", "arguments": { "terminal_id": target } }),
        )
        .await;
        let msg = err["error"]["message"].as_str().unwrap_or_else(|| panic!("{target}: {err}"));
        assert!(!msg.contains(&other_project), "leaked foreign project path: {msg}");
        if target == "foreign-peer" {
            assert!(!msg.contains("term-foreign-peer"), "leaked foreign peer id: {msg}");
        }
    }

    // quay_send_message refuses foreign peer and refuses plain shell terminal
    for target in ["term-foreign-peer", "foreign-peer", "term-same-shell", "same-shell"] {
        let err = reply(
            &bridge,
            "tools/call",
            json!({
                "name": "quay_send_message",
                "arguments": {
                    "target_terminal_id": target,
                    "message": "hello",
                    "wait_for_reply": false
                }
            }),
        )
        .await;
        assert!(err["error"]["message"].is_string(), "{target}: {err}");
    }
    assert!(bridge.pty_manager.test_input("term-foreign-peer").is_empty());
    assert!(bridge.pty_manager.test_input("term-same-shell").is_empty());

    // quay_send_message succeeds for same-project peer
    let ok_send = result(
        &bridge,
        "tools/call",
        json!({
            "name": "quay_send_message",
            "arguments": {
                "target_terminal_id": "term-same-peer",
                "message": "hello peer",
                "wait_for_reply": false
            }
        }),
    )
    .await;
    assert!(ok_send["content"][0]["text"].as_str().unwrap().contains("same-peer"));

    // quay_broadcast from peer identifies the sending peer in PTY text
    bridge.pty_manager.update_status("term-same-peer", ClaudeStatus::Idle);
    let _ = bridge.pty_manager.test_input("term-same-peer");
    let bc = result(
        &bridge,
        "tools/call",
        json!({ "name": "quay_broadcast", "arguments": { "text": "hold deploys" } }),
    )
    .await;
    assert!(bc["content"][0]["text"].as_str().unwrap().contains("same-peer"));
    let typed = bridge.pty_manager.test_input("term-same-peer");
    assert!(
        typed.ends_with(&[format!("[Peer agent broadcast ({})]: hold deploys", caller.name), "\r".to_string()]),
        "unexpected PTY input: {typed:?}"
    );
}

fn init_test_git_repo(dir: &std::path::Path) {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("README.md"), "hello\n").unwrap();
    let run = |args: &[&str]| {
        let mut git = crate::slices::git::op_runner::headless_git();
        git.current_dir(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false"])
            .args(args);
        let out = git.output().unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    };
    run(&["init", "-q", "-b", "main"]);
    run(&["add", "."]);
    run(&["commit", "-q", "-m", "init"]);
}

#[tokio::test]
async fn machina_mcp_tools_enforce_repository_worktree_and_author_terminal_scoping() {
    check_machina_mcp_scope(false).await;
}

#[tokio::test]
async fn machina_mcp_tools_accept_worktrees_with_a_separate_git_directory() {
    check_machina_mcp_scope(true).await;
}

async fn check_machina_mcp_scope(separate_git_directory: bool) {
    let dir = crate::test_support::TempDir::new("machina-mcp-scope");
    let repo_a = dir.join("repo-a");
    let wt_a = dir.join("wt-a");
    init_test_git_repo(&repo_a);
    // Case-distinct directories must remain distinct on filesystems that support them.
    let case_variant = dir.join("REPO-A");
    let repo_b = if case_variant.exists() { dir.join("repo-b") } else { case_variant };
    init_test_git_repo(&repo_b);
    if separate_git_directory {
        let git_store = dir.join("git-store");
        let out = crate::slices::git::op_runner::headless_git()
            .current_dir(&repo_a)
            .args(["init", "-q", "--separate-git-dir"])
            .arg(git_store)
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    // Create a linked worktree of repo_a
    let mut git = crate::slices::git::op_runner::headless_git();
    git.current_dir(&repo_a)
        .args(["worktree", "add", "-q", wt_a.to_str().unwrap(), "-b", "feat-a"]);
    let out = git.output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));

    let bridge = TestBridge::start_with(RunKind::Claude).await;
    // Place term-mcp inside the linked worktree wt_a of repo_a
    let mut caller = bridge.pty_manager.get_info("term-mcp").unwrap();
    caller.project_path = wt_a.to_string_lossy().to_string();
    bridge.pty_manager.insert_test_terminal(caller);

    // 1. machina_submit_work_order: refuses repo_b, allows repo_a (resolving wt_a -> repo_a)
    let submit_b = reply(
        &bridge,
        "tools/call",
        json!({
            "name": "machina_submit_work_order",
            "arguments": {
                "project_path": repo_b.to_string_lossy(),
                "title": "Foreign task",
                "objective": "Touch repo b",
                "allowed_output_paths": ["README.md"],
                "budget_usd": 5.0
            }
        }),
    )
    .await;
    assert!(submit_b["error"]["message"].is_string(), "expected refusal for repo_b: {submit_b}");

    let submit_a = result(
        &bridge,
        "tools/call",
        json!({
            "name": "machina_submit_work_order",
            "arguments": {
                "project_path": repo_a.to_string_lossy(),
                "title": "Same repo task",
                "objective": "Touch repo a",
                "allowed_output_paths": ["README.md"],
                "budget_usd": 5.0
            }
        }),
    )
    .await;
    assert!(submit_a["content"][0]["text"].as_str().unwrap().contains("WO-1"), "{submit_a}");

    // Also create a work order directly in repo_b via supervisor (as operator)
    let wo_b = bridge
        .machina_manager
        .submit_work_order(
            crate::slices::machina::models::SubmitWorkOrderRequest {
                project_path: repo_b.to_string_lossy().to_string(),
                title: "Repo B order".to_string(),
                objective: "Operator order in B".to_string(),
                allowed_output_paths: vec!["README.md".to_string()],
                base_branch: None,
                author_agent: "claude".to_string(),
                max_corrections: 1,
                budget_usd: 5.0,
                depends_on: Vec::new(),
            },
            None,
        )
        .unwrap();

    // 2. machina_get_work_order: allows WO-1 (same repo), refuses wo_b (foreign repo)
    let get_a = result(
        &bridge,
        "tools/call",
        json!({ "name": "machina_get_work_order", "arguments": { "work_order_id": "WO-1" } }),
    )
    .await;
    assert!(get_a["content"][0]["text"].as_str().unwrap().contains("Same repo task"), "{get_a}");

    let get_b = reply(
        &bridge,
        "tools/call",
        json!({ "name": "machina_get_work_order", "arguments": { "work_order_id": wo_b.id } }),
    )
    .await;
    assert!(get_b["error"]["message"].is_string(), "expected refusal for foreign WO: {get_b}");

    // 3. machina_submit_deliverable: refuses unbound WO and foreign-bound WO
    let deliver_unbound = reply(
        &bridge,
        "tools/call",
        json!({ "name": "machina_submit_deliverable", "arguments": { "work_order_id": "WO-1" } }),
    )
    .await;
    let unbound_msg = deliver_unbound["error"]["message"].as_str().unwrap_or_default();
    assert!(unbound_msg.contains("has no bound author terminal"), "expected unbound refusal: {deliver_unbound}");

    bridge.machina_manager.set_test_author_terminal("WO-1", "term-other-author");
    let deliver_foreign = reply(
        &bridge,
        "tools/call",
        json!({ "name": "machina_submit_deliverable", "arguments": { "work_order_id": "WO-1" } }),
    )
    .await;
    let foreign_msg = deliver_foreign["error"]["message"].as_str().unwrap_or_default();
    assert!(foreign_msg.contains("only the bound author terminal"), "expected foreign-bound refusal: {deliver_foreign}");

    // The operator admits the order; only its bound author may start the gate.
    bridge.machina_manager.resolve_hold(
        crate::slices::machina::models::ResolveHoldRequest {
            work_order_id: "WO-1".to_string(),
            option_id: "admit_anyway".to_string(),
        },
    ).unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        let wo = bridge.machina_manager.get_work_order("WO-1").unwrap();
        if wo.status != crate::slices::machina::models::WorkOrderStatus::SCAFFOLDING {
            assert_eq!(wo.status, crate::slices::machina::models::WorkOrderStatus::IN_PROGRESS, "{:?}", wo.error);
            break;
        }
        assert!(std::time::Instant::now() < deadline, "work order never finished scaffolding");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    bridge.machina_manager.set_test_author_terminal("WO-1", "term-mcp");
    let deliver_bound = result(
        &bridge,
        "tools/call",
        json!({ "name": "machina_submit_deliverable", "arguments": { "work_order_id": "WO-1" } }),
    ).await;
    assert!(deliver_bound["content"][0]["text"].as_str().unwrap().contains("Gate attempt 1 for WO-1 started"), "{deliver_bound}");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while bridge.machina_manager.get_work_order("WO-1").unwrap().status
        == crate::slices::machina::models::WorkOrderStatus::GATING
    {
        assert!(std::time::Instant::now() < deadline, "gate did not finish");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

}
