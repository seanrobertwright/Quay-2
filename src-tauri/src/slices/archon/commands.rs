use crate::spawn::Tied;
use std::fs;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::models::{
    AdrItem, ArchonHealth, ArchonRun, ArchonRunDetail, ArchonServiceStatus, ArchonWorkflow,
    RepoSpecSummary, SpecTask,
};
use super::monitor::{action_request, archon_request, build_run_detail, parse_run, validate_id};

/// `Command` for the archon binary that never opens a console window.
fn archon_command(bin: &Path) -> std::process::Command {
    crate::spawn::hidden_command(bin)
}

/// The port the Archon web server is listening on (the configured port, else 3737).
fn active_archon_port() -> Option<u16> {
    let port = resolve_archon_port();
    if is_port_listening(port) {
        Some(port)
    } else if port != 3737 && is_port_listening(3737) {
        Some(3737)
    } else {
        None
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| format!("Archon task failed: {}", e))?
}

fn get_archon_home() -> Option<PathBuf> {
    dirs_home().map(|h| h.join(".archon"))
}

fn dirs_home() -> Option<PathBuf> {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
        .map(PathBuf::from)
}

fn get_archon_binary() -> Option<PathBuf> {
    if let Some(home) = get_archon_home() {
        let bin = home.join("bin").join("archon.exe");
        if bin.exists() {
            return Some(bin);
        }
    }
    // Check PATH environment variable for archon.exe
    if let Ok(paths) = std::env::var("PATH") {
        for p in std::env::split_paths(&paths) {
            let exe = p.join("archon.exe");
            if exe.is_file() {
                return Some(exe);
            }
        }
    }
    None
}

fn resolve_archon_port() -> u16 {
    if let Some(home) = get_archon_home() {
        let env_file = home.join(".env");
        if let Ok(content) = fs::read_to_string(env_file) {
            for line in content.lines() {
                let trimmed = line.trim();
                if let Some(val) = trimmed.strip_prefix("PORT=") {
                    if let Ok(port) = val.trim().parse::<u16>() {
                        return port;
                    }
                }
            }
        }
    }
    3090
}

fn is_port_listening(port: u16) -> bool {
    let addr = format!("127.0.0.1:{}", port);
    TcpStream::connect_timeout(
        &addr.parse().unwrap_or_else(|_| "127.0.0.1:3090".parse().unwrap()),
        Duration::from_millis(400),
    )
    .is_ok()
}

fn build_archon_health(
    configured_port: u16,
    configured_listening: bool,
    fallback_listening: bool,
    installed: bool,
) -> ArchonHealth {
    if configured_listening {
        ArchonHealth {
            running: true,
            installed,
            port: configured_port,
        }
    } else if configured_port != 3737 && fallback_listening {
        ArchonHealth {
            running: true,
            installed,
            port: 3737,
        }
    } else {
        ArchonHealth {
            running: false,
            installed,
            port: configured_port,
        }
    }
}

/// Lightweight status-bar health probe: checks whether Archon's port is listening and whether the
/// binary exists, without spawning `archon --version`.
#[tauri::command]
pub async fn archon_check_health() -> Result<ArchonHealth, String> {
    blocking(|| {
        let configured_port = resolve_archon_port();
        let configured_listening = is_port_listening(configured_port);
        let fallback_listening =
            !configured_listening && configured_port != 3737 && is_port_listening(3737);
        let installed = get_archon_binary().is_some();
        Ok(build_archon_health(
            configured_port,
            configured_listening,
            fallback_listening,
            installed,
        ))
    })
    .await
}

#[tauri::command]
pub async fn archon_check_service() -> Result<ArchonServiceStatus, String> {
    blocking(archon_check_service_sync).await
}

fn archon_check_service_sync() -> Result<ArchonServiceStatus, String> {
    let configured_port = resolve_archon_port();
    let bin_path = get_archon_binary().map(|p| p.to_string_lossy().to_string());

    let mut active_port = configured_port;
    let mut is_running = is_port_listening(configured_port);

    // Fallback to checking default 3737 if configured port not running
    if !is_running && configured_port != 3737 && is_port_listening(3737) {
        active_port = 3737;
        is_running = true;
    }

    let version = if let Some(ref path) = bin_path {
        let output = archon_command(Path::new(path)).arg("--version").output_tied().ok();
        output.and_then(|o| {
            if o.status.success() {
                Some(String::from_utf8_lossy(&o.stdout).trim().to_string())
            } else {
                None
            }
        })
    } else {
        None
    };

    let message = if is_running {
        format!("Archon service is active and listening on port {}.", active_port)
    } else if bin_path.is_some() {
        "Archon binary found, but background service is not currently listening. You can launch workflows directly with Archon CLI or run 'archon serve'.".to_string()
    } else {
        "Archon is not installed on this machine. (Expected ~/.archon/bin/archon.exe)".to_string()
    };

    Ok(ArchonServiceStatus {
        running: is_running,
        port: active_port,
        version,
        binary_path: bin_path,
        message,
    })
}

/// The `archon workflow run` flags that start a run from `folder`, in it when `in_place`:
/// `--project=<id>` and perhaps `--no-worktree`, or why Archon can't start one there.
#[tauri::command]
pub async fn archon_run_place_args(folder: String, in_place: bool) -> Result<Vec<String>, String> {
    blocking(move || {
        let bin = get_archon_binary().ok_or_else(|| "Archon binary not found".to_string())?;
        Ok(super::run_target::resolve_run_target(&bin, Path::new(&folder), in_place)?.args())
    })
    .await
}

#[tauri::command]
pub async fn archon_get_workflows() -> Result<Vec<ArchonWorkflow>, String> {
    blocking(archon_get_workflows_sync).await
}

fn archon_get_workflows_sync() -> Result<Vec<ArchonWorkflow>, String> {
    // 1. Try the Archon REST API endpoint /api/workflows
    if let Some(active_port) = active_archon_port()
        && let Ok(parsed) = archon_request(active_port, "GET", "/api/workflows", None)
        && let Some(list) = parsed.get("workflows").and_then(|w| w.as_array())
    {
        let mut workflows = Vec::new();
        for item in list {
            let inner = item.get("workflow").unwrap_or(item);
            let name = inner["name"].as_str().unwrap_or_default().to_string();
            if name.is_empty() {
                continue;
            }
            let id = inner["id"]
                .as_str()
                .map(|s| s.to_string())
                .unwrap_or_else(|| name.clone());
            let description = inner["description"].as_str().map(|s| s.to_string());
            let provider = inner["provider"].as_str().map(|s| s.to_string());
            let model = inner["model"].as_str().map(|s| s.to_string());
            let source = item["source"]
                .as_str()
                .or_else(|| inner["source"].as_str())
                .map(|s| s.to_string());
            let inputs = inner.get("inputs").cloned();
            let returns = inner["returns"].as_str().map(|s| s.to_string());

            let mut plan_nodes = Vec::new();
            let nodes_arr = inner
                .get("plan")
                .and_then(|p| p.get("nodes"))
                .and_then(|n| n.as_array())
                .or_else(|| inner.get("nodes").and_then(|n| n.as_array()));

            if let Some(arr) = nodes_arr {
                for n in arr {
                    let node_id = n["id"].as_str().unwrap_or_default().to_string();
                    if node_id.is_empty() {
                        continue;
                    }
                    let depends_on = n
                        .get("depends_on")
                        .and_then(|d| d.as_array())
                        .map(|a| {
                            a.iter()
                                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                                .collect::<Vec<_>>()
                        });
                    let kind = n["kind"].as_str().map(|s| s.to_string());
                    let node_provider = n["provider"].as_str().map(|s| s.to_string());
                    let node_model = n["model"].as_str().map(|s| s.to_string());
                    let skills =
                        n.get("skills").and_then(|s| s.as_array()).map(|a| {
                            a.iter()
                                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                                .collect::<Vec<_>>()
                        });
                    let when = n["when"].as_str().map(|s| s.to_string());
                    let reason = n["reason"].as_str().map(|s| s.to_string());
                    let script = n["script"].as_str().map(|s| s.to_string());
                    let node_desc = n["description"]
                        .as_str()
                        .or_else(|| n["reason"].as_str())
                        .or_else(|| {
                            n.get("source").and_then(|s| s["prompt"].as_str())
                        })
                        .or_else(|| {
                            n.get("source").and_then(|s| s["name"].as_str())
                        })
                        .or_else(|| n["script"].as_str())
                        .map(|s| {
                            s.lines()
                                .find(|l| !l.trim().is_empty())
                                .unwrap_or(s)
                                .trim_start_matches('#')
                                .trim()
                                .to_string()
                        });

                    plan_nodes.push(super::models::ArchonPlanNode {
                        id: node_id,
                        depends_on,
                        kind,
                        provider: node_provider,
                        model: node_model,
                        skills,
                        when,
                        reason,
                        script,
                        description: node_desc,
                    });
                }
            }

            let plan = if !plan_nodes.is_empty() {
                Some(super::models::ArchonPlan {
                    nodes: plan_nodes,
                    layers: None,
                    sinks: None,
                })
            } else {
                None
            };

            workflows.push(ArchonWorkflow {
                id,
                name,
                description,
                plan,
                inputs,
                returns,
                source,
                provider,
                model,
            });
        }

        // Prioritize installed multi-node workflows (e.g. owner/lril-sdlc:implement) first
        workflows.sort_by(|a, b| {
            let a_installed = a.source.as_deref() == Some("installed");
            let b_installed = b.source.as_deref() == Some("installed");
            let a_nodes = a.plan.as_ref().map(|p| p.nodes.len()).unwrap_or(0);
            let b_nodes = b.plan.as_ref().map(|p| p.nodes.len()).unwrap_or(0);
            b_installed
                .cmp(&a_installed)
                .then_with(|| b_nodes.cmp(&a_nodes))
                .then_with(|| a.name.cmp(&b.name))
        });

        if !workflows.is_empty() {
            return Ok(workflows);
        }
    }

    // 2. Fallback to CLI: archon workflow list --json
    let bin = get_archon_binary().ok_or_else(|| "Archon binary not found".to_string())?;
    let output = archon_command(&bin)
        .args(["workflow", "list", "--json"])
        .output_tied()
        .map_err(|e| format!("Failed to execute archon workflow list: {}", e))?;

    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).to_string());
    }

    let parsed: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Failed to parse workflow list JSON: {}", e))?;

    let mut workflows = Vec::new();
    if let Some(list) = parsed.get("workflows").and_then(|w| w.as_array()) {
        for item in list {
            let name = item["name"].as_str().unwrap_or_default().to_string();
            let desc = item["description"].as_str().map(|s| s.to_string());
            let provider = item["provider"].as_str().map(|s| s.to_string());
            let model = item["model"].as_str().map(|s| s.to_string());

            workflows.push(ArchonWorkflow {
                id: name.clone(),
                name,
                description: desc,
                plan: None,
                inputs: None,
                returns: None,
                source: Some("installed".to_string()),
                provider,
                model,
            });
        }
    }

    Ok(workflows)
}

fn parse_archon_runs_list(list: &[serde_json::Value]) -> Vec<ArchonRun> {
    list.iter().map(parse_run).collect()
}

#[tauri::command]
pub async fn archon_get_runs() -> Result<Vec<ArchonRun>, String> {
    blocking(archon_get_runs_sync).await
}

fn archon_get_runs_sync() -> Result<Vec<ArchonRun>, String> {
    // 1. Try local Archon Web Server (:3090) /api/dashboard/runs first (fast & lock-free)
    if let Some(port) = active_archon_port()
        && let Ok(json) = archon_request(port, "GET", "/api/dashboard/runs?limit=30", None)
        && let Some(list) = json.get("runs").and_then(|r| r.as_array())
    {
        return Ok(parse_archon_runs_list(list));
    }

    // 2. Fallback to CLI: archon workflow runs --all --json --limit 30
    let bin = get_archon_binary().ok_or_else(|| "Archon binary not found".to_string())?;
    let output = archon_command(&bin)
        .args(["workflow", "runs", "--all", "--json", "--limit", "30"])
        .output_tied()
        .map_err(|e| format!("Failed to execute archon workflow runs: {}", e))?;

    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).to_string());
    }

    let parsed: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Failed to parse runs JSON: {}", e))?;

    if let Some(list) = parsed.get("runs").and_then(|r| r.as_array()) {
        return Ok(parse_archon_runs_list(list));
    }

    Ok(Vec::new())
}

/// One run's live state for the run monitor: node states, condensed log, conversation
/// messages and any pending approval. Needs the Archon web server.
#[tauri::command]
pub async fn archon_get_run_detail(
    run_id: String,
    include_hooks: Option<bool>,
) -> Result<ArchonRunDetail, String> {
    validate_id("run", &run_id)?;
    blocking(move || {
        let port = active_archon_port()
            .ok_or_else(|| "The Archon web server is not running (start it with 'archon serve').".to_string())?;
        let detail = archon_request(port, "GET", &format!("/api/workflows/runs/{}", run_id), None)?;
        let run = parse_run(&detail["run"]);
        // The chat pane is best-effort: a missing conversation still shows graph and log.
        let messages = run
            .conversation_platform_id
            .as_deref()
            .filter(|id| validate_id("conversation", id).is_ok())
            .and_then(|id| {
                archon_request(port, "GET", &format!("/api/conversations/{}/messages?limit=200", id), None).ok()
            });
        Ok(build_run_detail(&detail, messages.as_ref(), include_hooks.unwrap_or(false)))
    })
    .await
}

/// Cancels, resumes or abandons a run, or answers its approval gate (`approve` /
/// `reject`, with an optional comment).
#[tauri::command]
pub async fn archon_run_action(
    run_id: String,
    action: String,
    text: Option<String>,
) -> Result<(), String> {
    let (path, body) = action_request(&run_id, &action, text.as_deref())?;
    blocking(move || {
        let port = active_archon_port()
            .ok_or_else(|| "The Archon web server is not running (start it with 'archon serve').".to_string())?;
        archon_request(port, "POST", &path, Some(&body)).map(|_| ())
    })
    .await
}

#[tauri::command]
pub fn archon_parse_repo_specs(project_path: String) -> Result<RepoSpecSummary, String> {
    let p = Path::new(&project_path);
    if !p.exists() {
        return Err(format!("Project path '{}' does not exist", project_path));
    }

    let mut spec_files_found = Vec::new();
    let mut tasks = Vec::new();
    let mut adrs = Vec::new();

    // Check Candidate Spec Files
    let candidate_names = [
        "SPEC.md",
        "CONTEXT.md",
        "IDEAS.md",
        "TODO.md",
        "ROADMAP.md",
        "docs/SPEC.md",
        "docs/CONTEXT.md",
    ];

    for name in &candidate_names {
        let candidate_path = p.join(name);
        if candidate_path.is_file() {
            spec_files_found.push(name.to_string());
            if let Ok(content) = fs::read_to_string(&candidate_path) {
                parse_markdown_tasks(&content, name, &mut tasks);
            }
        }
    }

    // Check ADR directories: docs/adr/, doc/adr/, adr/
    let adr_candidates = ["docs/adr", "doc/adr", "adr", "docs/adrs"];
    for adr_dir_name in &adr_candidates {
        let adr_dir = p.join(adr_dir_name);
        if adr_dir.is_dir() {
            if let Ok(entries) = fs::read_dir(&adr_dir) {
                for entry in entries.flatten() {
                    let entry_path = entry.path();
                    if entry_path.extension().and_then(|s| s.to_str()) == Some("md") {
                        if let Ok(content) = fs::read_to_string(&entry_path) {
                            if let Some(adr) = parse_adr_file(&entry_path, &content) {
                                adrs.push(adr);
                            }
                        }
                    }
                }
            }
        }
    }

    // Sort ADRs numerically by their prefix
    adrs.sort_by(|a, b| a.number.cmp(&b.number));

    Ok(RepoSpecSummary {
        project_path,
        tasks,
        adrs,
        spec_files_found,
    })
}

fn parse_markdown_tasks(content: &str, file_name: &str, tasks: &mut Vec<SpecTask>) {
    let mut current_section = "General".to_string();

    for (idx, line) in content.lines().enumerate() {
        let trimmed = line.trim();

        if trimmed.starts_with("# ")
            || trimmed.starts_with("## ")
            || trimmed.starts_with("### ")
        {
            current_section = trimmed.trim_start_matches('#').trim().to_string();
            continue;
        }

        // Match markdown checklist items: - [ ] or - [x] or * [ ] or * [x]
        let is_task = (trimmed.starts_with("- [ ]")
            || trimmed.starts_with("- [x]")
            || trimmed.starts_with("- [X]")
            || trimmed.starts_with("* [ ]")
            || trimmed.starts_with("* [x]")
            || trimmed.starts_with("* [X]"))
            && trimmed.len() >= 6;

        if is_task {
            let completed = trimmed.starts_with("- [x]")
                || trimmed.starts_with("- [X]")
                || trimmed.starts_with("* [x]")
                || trimmed.starts_with("* [X]");

            let title = trimmed[5..].trim().to_string();
            let id = format!("{}:{}:{}", file_name, idx + 1, tasks.len() + 1);

            tasks.push(SpecTask {
                id,
                title,
                completed,
                line_number: idx + 1,
                section: current_section.clone(),
                file_name: file_name.to_string(),
            });
        }
    }
}

fn parse_adr_file(file_path: &Path, content: &str) -> Option<AdrItem> {
    let file_name = file_path.file_name()?.to_string_lossy().to_string();
    let id = file_name.clone();

    // Extract number prefix e.g. "0001" from "0001-one-session-stage-topology.md"
    let number = file_name
        .split('-')
        .next()
        .unwrap_or("0000")
        .to_string();

    let mut title = file_name.replace(".md", "");
    let mut status = "Accepted".to_string();
    let mut date = None;
    let mut summary = None;

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("# ") && title == file_name.replace(".md", "") {
            title = trimmed.trim_start_matches('#').trim().to_string();
        } else if trimmed.to_lowercase().starts_with("status:") {
            status = trimmed[7..].trim().to_string();
        } else if trimmed.to_lowercase().starts_with("date:") {
            date = Some(trimmed[5..].trim().to_string());
        } else if summary.is_none()
            && !trimmed.is_empty()
            && !trimmed.starts_with('#')
            && !trimmed.starts_with("<!--")
            && !trimmed.to_lowercase().starts_with("status:")
            && !trimmed.to_lowercase().starts_with("date:")
        {
            summary = Some(trimmed.to_string());
        }
    }

    Some(AdrItem {
        id,
        number,
        title,
        status,
        file_path: file_path.to_string_lossy().to_string(),
        summary,
        date,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Live check against a running Archon server:
    /// `QUAY_ARCHON_RUN=<run id> cargo test --lib live_run_detail -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn live_run_detail() {
        let run_id = std::env::var("QUAY_ARCHON_RUN").expect("set QUAY_ARCHON_RUN");
        let started = std::time::Instant::now();
        let d = archon_get_run_detail(run_id.clone(), None).await.unwrap();
        println!("fetched in {:?}", started.elapsed());
        if let Ok(dir) = std::env::var("QUAY_DUMP_DIR") {
            let dir = std::path::Path::new(&dir);
            let write = |name: &str, v: String| std::fs::write(dir.join(name), v).unwrap();
            write(&format!("run_detail_{}.json", run_id), serde_json::to_string_pretty(&d).unwrap());
            write("archon_get_runs.json", serde_json::to_string_pretty(&archon_get_runs().await.unwrap()).unwrap());
            write("archon_get_workflows.json", serde_json::to_string_pretty(&archon_get_workflows().await.unwrap()).unwrap());
        }
        println!(
            "{} {} outcome={:?} events={} hooks_hidden={} logs={} truncated={} messages={} conv={:?}",
            d.run.workflow_name, d.run.status, d.run.outcome, d.total_events, d.hidden_hook_events,
            d.logs.len(), d.logs_truncated, d.messages.len(), d.run.conversation_platform_id
        );
        for n in &d.nodes {
            println!("  node {:<20} {:<10} {:?}ms ${:?} {:?}", n.node_id, n.state, n.duration_ms, n.cost_usd, n.model);
        }
        for l in d.logs.iter().rev().take(5) {
            println!("  log [{}] {} | {:?} | {:?}", l.kind, l.label, l.detail, l.status);
        }
        println!("  error: {:?}", d.error);
    }

    #[test]
    fn test_parse_markdown_tasks() {
        let md = r#"
# Specification
Some intro text

## Core Requirements
- [ ] Implement Archon DAG Graph Viewer
- [x] Create PTY multiplexer
- [ ] Add Pi agent support

## Documentation
* [x] Write README
"#;
        let mut tasks = Vec::new();
        parse_markdown_tasks(md, "SPEC.md", &mut tasks);

        assert_eq!(tasks.len(), 4);
        assert_eq!(tasks[0].title, "Implement Archon DAG Graph Viewer");
        assert!(!tasks[0].completed);
        assert_eq!(tasks[0].section, "Core Requirements");

        assert_eq!(tasks[1].title, "Create PTY multiplexer");
        assert!(tasks[1].completed);

        assert_eq!(tasks[2].title, "Add Pi agent support");
        assert!(!tasks[2].completed);

        assert_eq!(tasks[3].title, "Write README");
        assert!(tasks[3].completed);
        assert_eq!(tasks[3].section, "Documentation");
    }

    #[test]
    fn test_parse_adr_file() {
        let content = r#"# 1. Record Architecture Decisions
Date: 2026-10-15
Status: Accepted

We need to record architecture decisions in docs/adr.
"#;
        let p = Path::new("docs/adr/0001-record-architecture-decisions.md");
        let adr = parse_adr_file(p, content).unwrap();

        assert_eq!(adr.number, "0001");
        assert_eq!(adr.title, "1. Record Architecture Decisions");
        assert_eq!(adr.status, "Accepted");
        assert_eq!(adr.date, Some("2026-10-15".to_string()));
        assert!(adr.summary.unwrap().contains("record architecture decisions"));
    }

    #[test]
    fn build_archon_health_prefers_configured_port_and_falls_back_to_3737() {
        assert_eq!(
            build_archon_health(3090, true, false, true),
            ArchonHealth { running: true, installed: true, port: 3090 }
        );
        assert_eq!(
            build_archon_health(3090, false, true, true),
            ArchonHealth { running: true, installed: true, port: 3737 }
        );
        assert_eq!(
            build_archon_health(3090, false, false, true),
            ArchonHealth { running: false, installed: true, port: 3090 }
        );
        assert_eq!(
            build_archon_health(3090, false, false, false),
            ArchonHealth { running: false, installed: false, port: 3090 }
        );
    }
}
