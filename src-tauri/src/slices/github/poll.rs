//! The shared GitHub poll's change probe: one conditional REST request through `gh` that asks
//! whether any issue or pull request of the selected project has changed. `gh api --include`
//! prints the HTTP status line and headers before the body, and this module reads the outcome from
//! them, never from `gh`'s exit code, which is 1 on a `304 Not Modified` as on a real failure.
//! ETags stay in this module's memory, for the last project probed only.

use std::collections::HashMap;

use parking_lot::Mutex;
use serde::Serialize;

use super::commands::GhOutput;

/// The change probe's REST path. The issues list includes pull requests, so its ETag moves when
/// any issue or pull request is opened, closed, merged, edited, labelled, assigned or commented on.
const CHANGE_PROBE_PATH: &str = "repos/{owner}/{repo}/issues?state=all&sort=updated&direction=desc&per_page=1";

/// Every probe sends the same `Accept`, since GitHub's ETags vary by it.
const PROBE_ACCEPT: &str = "Accept: application/vnd.github+json";

/// What one conditional request through `gh api --include` answered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum ProbeOutcome {
    /// 200: something changed. `etag` is the new one, when GitHub sent one.
    Changed { etag: Option<String> },
    /// 304: nothing changed since the ETag sent.
    Unchanged,
    /// A rate limit. `until_ms` is when GitHub said to try again (epoch ms), when it said.
    RateLimited { until_ms: Option<u64> },
    /// 401, 404, or a 403 that is not a rate limit: polling cannot fix itself. `reason` is
    /// GitHub's `message`.
    Denied { reason: String },
    /// A timeout, a network error, or any other answer.
    Failed,
}

/// The status, lower-cased headers and body of `gh api --include`'s stdout, or None when it holds
/// no HTTP status line (gh printed nothing, as when it could not connect).
fn parse_include(stdout: &[u8]) -> Option<(u16, HashMap<String, String>, &[u8])> {
    let text_end = stdout.windows(4).position(|w| w == b"\r\n\r\n").map(|i| (i, i + 4));
    let text_end = text_end.or_else(|| stdout.windows(2).position(|w| w == b"\n\n").map(|i| (i, i + 2)));
    let (head_end, body_start) = text_end.unwrap_or((stdout.len(), stdout.len()));
    let head = std::str::from_utf8(&stdout[..head_end]).ok()?;
    let mut lines = head.lines();
    let status_line = lines.next()?.trim();
    let mut parts = status_line.split_whitespace();
    if !parts.next()?.starts_with("HTTP/") {
        return None;
    }
    let status: u16 = parts.next()?.parse().ok()?;
    let headers = lines
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_string()))
        .collect();
    Some((status, headers, &stdout[body_start..]))
}

/// GitHub's `message` in a REST error body, or None.
fn body_message(body: &[u8]) -> Option<String> {
    let json: serde_json::Value = serde_json::from_slice(body).ok()?;
    json["message"].as_str().map(str::to_string).filter(|m| !m.trim().is_empty())
}

/// Reads what a `gh api --include` call answered. `now_ms` is the time the answer arrived, from
/// which a `retry-after` wait is counted.
pub(super) fn probe_outcome(result: Result<GhOutput, String>, now_ms: u64) -> ProbeOutcome {
    let Ok(out) = result else { return ProbeOutcome::Failed };
    let Some((status, headers, body)) = parse_include(&out.stdout) else { return ProbeOutcome::Failed };
    let header = |name: &str| headers.get(name).map(String::as_str);
    let message = body_message(body);
    match status {
        200 => ProbeOutcome::Changed { etag: header("etag").map(str::to_string) },
        304 => ProbeOutcome::Unchanged,
        403 | 429 => {
            let retry_after = header("retry-after").and_then(|s| s.parse::<u64>().ok());
            let out_of_quota = header("x-ratelimit-remaining") == Some("0");
            let reset = header("x-ratelimit-reset").and_then(|s| s.parse::<u64>().ok());
            let says_rate_limit = message.as_deref().is_some_and(|m| m.to_ascii_lowercase().contains("rate limit"));
            if let Some(secs) = retry_after {
                ProbeOutcome::RateLimited { until_ms: Some(now_ms.saturating_add(secs.saturating_mul(1000))) }
            } else if out_of_quota {
                ProbeOutcome::RateLimited { until_ms: reset.map(|s| s.saturating_mul(1000)) }
            } else if status == 429 || says_rate_limit {
                ProbeOutcome::RateLimited { until_ms: None }
            } else {
                ProbeOutcome::Denied { reason: message.unwrap_or_else(|| "Forbidden".to_string()) }
            }
        }
        401 => ProbeOutcome::Denied { reason: message.unwrap_or_else(|| "Not signed in".to_string()) },
        404 => ProbeOutcome::Denied { reason: message.unwrap_or_else(|| "Not Found".to_string()) },
        _ => ProbeOutcome::Failed,
    }
}

/// How polling stands after a probe, as the webview sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PollHealth {
    Healthy,
    Retrying,
    #[serde(rename_all = "camelCase")]
    RateLimited { until_ms: Option<u64> },
    Stopped { reason: String },
}

/// `probe_github_changes`'s answer. It never carries an ETag or a header.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeAnswer {
    /// The project path the probe answered for, so a late answer for another project is dropped.
    pub project_path: String,
    /// Whether any issue or pull request changed since the last probe.
    pub changed: bool,
    pub health: PollHealth,
}

fn answer_for(project_path: String, outcome: &ProbeOutcome) -> ProbeAnswer {
    let (changed, health) = match outcome {
        ProbeOutcome::Changed { .. } => (true, PollHealth::Healthy),
        ProbeOutcome::Unchanged => (false, PollHealth::Healthy),
        ProbeOutcome::RateLimited { until_ms } => (false, PollHealth::RateLimited { until_ms: *until_ms }),
        ProbeOutcome::Denied { reason } => (false, PollHealth::Stopped { reason: reason.clone() }),
        ProbeOutcome::Failed => (false, PollHealth::Retrying),
    };
    ProbeAnswer { project_path, changed, health }
}

/// The last probed project's ETags, one per probe path. A probe for another project discards them.
#[derive(Default)]
struct Etags {
    project_path: String,
    by_path: HashMap<String, String>,
}

static ETAGS: Mutex<Option<Etags>> = Mutex::new(None);

/// The ETag to send for `path` in `project_path`, discarding every other project's.
fn etag_for(project_path: &str, path: &str) -> Option<String> {
    let mut store = ETAGS.lock();
    let etags = store.get_or_insert_with(Etags::default);
    if etags.project_path != project_path {
        *etags = Etags { project_path: project_path.to_string(), by_path: HashMap::new() };
    }
    etags.by_path.get(path).cloned()
}

/// Keeps `etag` for `path`, unless another project was probed meanwhile.
fn keep_etag(project_path: &str, path: &str, etag: String) {
    let mut store = ETAGS.lock();
    if let Some(etags) = store.as_mut().filter(|e| e.project_path == project_path) {
        etags.by_path.insert(path.to_string(), etag);
    }
}

/// An ETag is sent back as an `If-None-Match` argument, so it must be one header-safe line.
fn header_safe(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && value.chars().all(|c| c.is_ascii_graphic() || c == ' ')
}

/// `gh api --include` arguments for a conditional GET of `path`. Never `--cache`, which replays a
/// saved answer without revalidating.
fn probe_args(path: &str, etag: Option<&str>) -> Vec<String> {
    let mut args = vec!["api".into(), "--include".into(), "--method".into(), "GET".into(), "-H".into(), PROBE_ACCEPT.into()];
    if let Some(etag) = etag.filter(|e| header_safe(e)) {
        args.push("-H".into());
        args.push(format!("If-None-Match: {etag}"));
    }
    args.push(path.into());
    args
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// Asks GitHub whether any issue or pull request of the project at `repo_path` changed since its
/// last probe, with one conditional request through `gh` under `GH_TIMEOUT`. The first probe of a
/// project, and the first after a switch back to it, has no ETag and answers changed.
#[tauri::command]
pub async fn probe_github_changes(repo_path: String) -> Result<ProbeAnswer, String> {
    if repo_path.trim().is_empty() {
        return Err("No project to probe".to_string());
    }
    super::gh::blocking(move || {
        let etag = etag_for(&repo_path, CHANGE_PROBE_PATH);
        let result = super::gh::run_gh(&repo_path, &probe_args(CHANGE_PROBE_PATH, etag.as_deref()));
        let outcome = probe_outcome(result, now_ms());
        if let ProbeOutcome::Changed { etag: Some(etag) } = &outcome {
            keep_etag(&repo_path, CHANGE_PROBE_PATH, etag.clone());
        }
        Ok(answer_for(repo_path, &outcome))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_796_770_000_000;

    /// `gh api --include` stdout as recorded: the status line ends in `\n`, the headers in `\r\n`.
    fn recorded(status: &str, headers: &[&str], body: &str) -> Vec<u8> {
        let mut out = format!("{status}\n");
        for h in headers {
            out.push_str(h);
            out.push_str("\r\n");
        }
        out.push_str("\r\n");
        out.push_str(body);
        out.into_bytes()
    }

    fn gh(stdout: Vec<u8>, success: bool) -> Result<GhOutput, String> {
        Ok(GhOutput { stdout, stderr: String::new(), success })
    }

    const ETAG: &str = r#"W/"d80a54d0765b0371bcceb3df35572ce40c87e5f254456cbfe10a03b9199eb80a""#;

    #[test]
    fn a_200_is_a_change_with_its_etag() {
        let out = recorded(
            "HTTP/2.0 200 OK",
            &["Content-Type: application/json; charset=utf-8", &format!("Etag: {ETAG}"), "X-Ratelimit-Remaining: 4479"],
            r#"[{"number":1}]"#,
        );
        assert_eq!(probe_outcome(gh(out, true), NOW), ProbeOutcome::Changed { etag: Some(ETAG.to_string()) });
    }

    #[test]
    fn a_304_is_unchanged_though_gh_exits_1() {
        let out = recorded("HTTP/2.0 304 Not Modified", &[r#"Etag: "d80a""#, "X-Ratelimit-Remaining: 4475"], "");
        assert_eq!(probe_outcome(gh(out, false), NOW), ProbeOutcome::Unchanged);
    }

    #[test]
    fn a_403_or_429_with_retry_after_waits_that_long() {
        for status in ["HTTP/2.0 403 Forbidden", "HTTP/2.0 429 Too Many Requests"] {
            let out = recorded(
                status,
                &["Retry-After: 60", "X-Ratelimit-Remaining: 12"],
                r#"{"message":"You have exceeded a secondary rate limit. Please wait a few minutes before you try again."}"#,
            );
            assert_eq!(probe_outcome(gh(out, false), NOW), ProbeOutcome::RateLimited { until_ms: Some(NOW + 60_000) }, "{status}");
        }
    }

    #[test]
    fn a_403_with_no_quota_left_waits_until_the_reset() {
        let out = recorded(
            "HTTP/2.0 403 Forbidden",
            &["X-Ratelimit-Remaining: 0", "X-Ratelimit-Reset: 1796771439"],
            r#"{"message":"API rate limit exceeded for user ID 1."}"#,
        );
        assert_eq!(probe_outcome(gh(out, false), NOW), ProbeOutcome::RateLimited { until_ms: Some(1_796_771_439_000) });
    }

    #[test]
    fn a_rate_limit_message_with_no_stated_wait_is_a_rate_limit() {
        let out = recorded("HTTP/2.0 403 Forbidden", &["X-Ratelimit-Remaining: 30"], r#"{"message":"secondary rate limit"}"#);
        assert_eq!(probe_outcome(gh(out, false), NOW), ProbeOutcome::RateLimited { until_ms: None });
    }

    #[test]
    fn a_403_with_quota_left_and_no_rate_limit_message_is_a_permission_error() {
        let out = recorded(
            "HTTP/2.0 403 Forbidden",
            &["X-Ratelimit-Remaining: 4000"],
            r#"{"message":"Resource not accessible by personal access token"}"#,
        );
        assert_eq!(
            probe_outcome(gh(out, false), NOW),
            ProbeOutcome::Denied { reason: "Resource not accessible by personal access token".to_string() }
        );
    }

    #[test]
    fn a_401_is_a_sign_in_error() {
        // Recorded with a bad token: gh pretty-prints the body.
        let out = recorded(
            "HTTP/2.0 401 Unauthorized",
            &["Content-Type: application/json; charset=utf-8"],
            "{\n  \"message\": \"Bad credentials\",\n  \"documentation_url\": \"https://docs.github.com/rest\",\n  \"status\": \"401\"\n}",
        );
        assert_eq!(probe_outcome(gh(out, false), NOW), ProbeOutcome::Denied { reason: "Bad credentials".to_string() });
    }

    #[test]
    fn a_404_is_a_permission_error() {
        let out = recorded(
            "HTTP/2.0 404 Not Found",
            &["Content-Type: application/json; charset=utf-8"],
            r#"{"message":"Not Found","documentation_url":"https://docs.github.com/rest/issues/issues#list-repository-issues","status":"404"}"#,
        );
        assert_eq!(probe_outcome(gh(out, false), NOW), ProbeOutcome::Denied { reason: "Not Found".to_string() });
    }

    #[test]
    fn a_timeout_or_network_error_fails() {
        assert_eq!(probe_outcome(Err("gh did not answer within 20 s".to_string()), NOW), ProbeOutcome::Failed);
        // Recorded with no route to the host: gh prints nothing on stdout.
        let offline = GhOutput {
            stdout: Vec::new(),
            stderr: "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com".to_string(),
            success: false,
        };
        assert_eq!(probe_outcome(Ok(offline), NOW), ProbeOutcome::Failed);
        let server_error = recorded("HTTP/2.0 502 Bad Gateway", &[], "");
        assert_eq!(probe_outcome(gh(server_error, false), NOW), ProbeOutcome::Failed);
    }

    #[test]
    fn what_the_command_returns_carries_no_etag_or_header() {
        let outcome = ProbeOutcome::Changed { etag: Some(ETAG.to_string()) };
        let json = serde_json::to_string(&answer_for("E:/repo".to_string(), &outcome)).unwrap();
        assert_eq!(json, r#"{"projectPath":"E:/repo","changed":true,"health":{"kind":"healthy"}}"#);
        assert!(!json.contains("d80a") && !json.to_ascii_lowercase().contains("etag"));

        let limited = answer_for("E:/repo".to_string(), &ProbeOutcome::RateLimited { until_ms: Some(5) });
        assert_eq!(serde_json::to_string(&limited.health).unwrap(), r#"{"kind":"rateLimited","untilMs":5}"#);
        let stopped = answer_for("E:/repo".to_string(), &ProbeOutcome::Denied { reason: "Bad credentials".into() });
        assert_eq!(serde_json::to_string(&stopped.health).unwrap(), r#"{"kind":"stopped","reason":"Bad credentials"}"#);
    }

    #[test]
    fn probe_args_send_the_etag_and_a_fixed_accept_and_never_cache() {
        let args = probe_args(CHANGE_PROBE_PATH, Some(ETAG));
        assert!(args.contains(&"--include".to_string()));
        assert!(args.contains(&PROBE_ACCEPT.to_string()));
        assert!(args.contains(&format!("If-None-Match: {ETAG}")));
        assert!(!args.iter().any(|a| a.starts_with("--cache")));
        assert_eq!(args.last().map(String::as_str), Some(CHANGE_PROBE_PATH));
        // An ETag that is not one header-safe line is not sent.
        assert!(!probe_args(CHANGE_PROBE_PATH, Some("a\r\nX: y")).iter().any(|a| a.starts_with("If-None-Match")));
    }

    #[test]
    fn etags_are_kept_for_the_selected_project_only() {
        let (a, b) = ("E:/etag-test/a", "E:/etag-test/b");
        assert_eq!(etag_for(a, "p"), None);
        keep_etag(a, "p", "x".into());
        assert_eq!(etag_for(a, "p"), Some("x".to_string()));
        // A probe of another project discards the first one's, so a switch back starts with a 200.
        assert_eq!(etag_for(b, "p"), None);
        keep_etag(a, "p", "late".into());
        assert_eq!(etag_for(a, "p"), None);
    }
}
