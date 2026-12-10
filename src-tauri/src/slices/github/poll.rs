//! The shared GitHub poll's probes: conditional REST requests through `gh` that ask whether
//! anything of the selected project has changed. The change probe asks about its issues and pull
//! requests. The checks probe asks about the check runs of each head commit whose checks are
//! pending, since a check that finishes does not move its pull request. `gh api --include`
//! prints the HTTP status line and headers before the body, and this module reads the outcome from
//! them, never from `gh`'s exit code, which is 1 on a `304 Not Modified` as on a real failure.
//! ETags stay in this module's memory, for the last project probed only.

use std::collections::HashMap;

use parking_lot::Mutex;
use serde::Serialize;

use super::commands::GhOutput;
use super::gh::{says_rate_limit, GraphqlRateLimit, GRAPHQL_RATE_LIMIT};
use super::pull_request::check_sha;
use super::remote::has_github_remote;

/// The change probe's REST path. The issues list includes pull requests, so its ETag moves when
/// any issue or pull request is opened, closed, merged, edited, labelled, assigned or commented on.
const CHANGE_PROBE_PATH: &str = "repos/{owner}/{repo}/issues?state=all&sort=updated&direction=desc&per_page=1";

/// The most head commits whose check runs one probe asks about. A probe with more is refused, so
/// `CHECKS_PROBE_LIMIT` in `src/slices/github/pendingHeads.ts`, which picks them, may not be higher.
const CHECKS_PROBE_LIMIT: usize = 5;

/// Every probe sends the same `Accept`, since GitHub's ETags vary by it.
const PROBE_ACCEPT: &str = "Accept: application/vnd.github+json";

/// The code `gh` exits with when no account is signed in; it asks GitHub nothing then.
const GH_EXIT_NOT_SIGNED_IN: i32 = 4;

/// The most characters of GitHub's `message` a reason keeps.
const REASON_LIMIT: usize = 300;

/// What one conditional request through `gh api --include` answered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum ProbeOutcome {
    /// 200: something changed. `etag` is the new one, when GitHub sent one.
    Changed { etag: Option<String> },
    /// 304: nothing changed since the ETag sent.
    Unchanged,
    /// A rate limit. `until_ms` is when GitHub said to try again (epoch ms), when it said, and
    /// `reason` is GitHub's `message`.
    RateLimited { until_ms: Option<u64>, reason: Option<String> },
    /// 401, 404, a 403 that is not a rate limit, or `gh` not signed in: polling cannot fix itself.
    /// `reason` is GitHub's `message`, or Quay's own words where GitHub sent none.
    Denied { reason: String },
    /// A timeout, a network error, or any other answer. `reason` is GitHub's `message`, when it sent one.
    Failed { reason: Option<String> },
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

/// GitHub's `message` as a reason to show: one line of at most `REASON_LIMIT` characters, or None
/// when it says nothing.
fn reason_from(message: &str) -> Option<String> {
    let line = message.split_whitespace().collect::<Vec<_>>().join(" ");
    (!line.is_empty()).then(|| line.chars().take(REASON_LIMIT).collect())
}

/// GitHub's `message` in a REST error body, or None.
fn body_message(body: &[u8]) -> Option<String> {
    let json: serde_json::Value = serde_json::from_slice(body).ok()?;
    json["message"].as_str().and_then(reason_from)
}

/// Reads what a `gh api --include` call answered. `now_ms` is the time the answer arrived, from
/// which a `retry-after` wait is counted.
pub(super) fn probe_outcome(result: Result<GhOutput, String>, now_ms: u64) -> ProbeOutcome {
    let Ok(out) = result else { return ProbeOutcome::Failed { reason: None } };
    let Some((status, headers, body)) = parse_include(&out.stdout) else {
        return if out.code == Some(GH_EXIT_NOT_SIGNED_IN) {
            ProbeOutcome::Denied { reason: "not signed in. Run gh auth login in a terminal.".to_string() }
        } else {
            ProbeOutcome::Failed { reason: None }
        };
    };
    let header = |name: &str| headers.get(name).map(String::as_str);
    let message = body_message(body);
    match status {
        200 => ProbeOutcome::Changed { etag: header("etag").map(str::to_string) },
        304 => ProbeOutcome::Unchanged,
        403 | 429 => {
            let retry_after = header("retry-after").and_then(|s| s.parse::<u64>().ok());
            let out_of_quota = header("x-ratelimit-remaining") == Some("0");
            let reset = header("x-ratelimit-reset").and_then(|s| s.parse::<u64>().ok());
            if let Some(secs) = retry_after {
                ProbeOutcome::RateLimited { until_ms: Some(now_ms.saturating_add(secs.saturating_mul(1000))), reason: message }
            } else if out_of_quota {
                ProbeOutcome::RateLimited { until_ms: reset.map(|s| s.saturating_mul(1000)), reason: message }
            } else if status == 429 || message.as_deref().is_some_and(says_rate_limit) {
                ProbeOutcome::RateLimited { until_ms: None, reason: message }
            } else {
                ProbeOutcome::Denied { reason: message.unwrap_or_else(|| "Forbidden".to_string()) }
            }
        }
        401 => ProbeOutcome::Denied { reason: message.unwrap_or_else(|| "not signed in".to_string()) },
        404 => ProbeOutcome::Denied { reason: message.unwrap_or_else(|| "Not Found".to_string()) },
        _ => ProbeOutcome::Failed { reason: message },
    }
}

/// How polling stands after a probe, as the webview sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PollHealth {
    Healthy,
    Retrying { reason: Option<String> },
    #[serde(rename_all = "camelCase")]
    RateLimited { until_ms: Option<u64>, reason: Option<String> },
    Stopped { reason: String },
    /// The project has no remote on a GitHub host, so GitHub was not asked. Nothing is wrong.
    NoRemote,
}

/// `probe_github_changes`'s answer. It never carries an ETag or a header.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeAnswer {
    /// The project path the probe answered for, so a late answer for another project is dropped.
    pub project_path: String,
    /// Whether any issue, pull request or pending head's check runs changed since the last probe. It
    /// can be true while `health` is not healthy, when a later request of the same probe failed.
    pub changed: bool,
    pub health: PollHealth,
}

fn answer_for(project_path: String, outcome: &ProbeOutcome) -> ProbeAnswer {
    let (changed, health) = match outcome {
        ProbeOutcome::Changed { .. } => (true, PollHealth::Healthy),
        ProbeOutcome::Unchanged => (false, PollHealth::Healthy),
        ProbeOutcome::RateLimited { until_ms, reason } => {
            (false, PollHealth::RateLimited { until_ms: *until_ms, reason: reason.clone() })
        }
        ProbeOutcome::Denied { reason } => (false, PollHealth::Stopped { reason: reason.clone() }),
        ProbeOutcome::Failed { reason } => (false, PollHealth::Retrying { reason: reason.clone() }),
    };
    ProbeAnswer { project_path, changed, health }
}

/// The last probed project's ETags, one per probe path. A probe for another project discards them.
#[derive(Default)]
struct Etags {
    project_path: String,
    by_path: HashMap<String, String>,
}

/// The ETags held between probes.
struct EtagStore(Mutex<Option<Etags>>);

static ETAGS: EtagStore = EtagStore(Mutex::new(None));

impl EtagStore {
    /// The ETag to send for `path` in `project_path`, discarding every other project's.
    fn get(&self, project_path: &str, path: &str) -> Option<String> {
        let mut store = self.0.lock();
        let etags = store.get_or_insert_with(Etags::default);
        if etags.project_path != project_path {
            *etags = Etags { project_path: project_path.to_string(), by_path: HashMap::new() };
        }
        etags.by_path.get(path).cloned()
    }

    /// Keeps `etag` for `path`, unless another project was probed meanwhile.
    fn keep(&self, project_path: &str, path: &str, etag: String) {
        let mut store = self.0.lock();
        if let Some(etags) = store.as_mut().filter(|e| e.project_path == project_path) {
            etags.by_path.insert(path.to_string(), etag);
        }
    }

    /// Forgets the ETag of each path of `project_path` that `probed` is false for.
    fn forget_others(&self, project_path: &str, probed: impl Fn(&str) -> bool) {
        let mut store = self.0.lock();
        if let Some(etags) = store.as_mut().filter(|e| e.project_path == project_path) {
            etags.by_path.retain(|path, _| probed(path));
        }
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

/// The REST path of the check runs of the commit `sha`, as many as one page holds.
fn checks_probe_path(sha: &str) -> String {
    format!("repos/{{owner}}/{{repo}}/commits/{sha}/check-runs?per_page=100")
}

/// Checks that `pending_heads` are commit SHAs, and no more of them than one probe asks about.
fn check_heads(pending_heads: &[String]) -> Result<(), String> {
    if pending_heads.len() > CHECKS_PROBE_LIMIT {
        return Err(format!("At most {CHECKS_PROBE_LIMIT} pending heads, not {}", pending_heads.len()));
    }
    pending_heads.iter().try_for_each(|sha| check_sha(sha))
}

/// One probe of the project at `repo_path`: the change probe, then the check runs of each of
/// `pending_heads`, one request after another, which `send` makes for the path and ETag given. The
/// first request that does not go through ends it and is its health, though a change found before
/// then is still told, since the ETag that told it is already kept. A GraphQL rate limit in
/// `limits` is the answer instead, with no stated wait and no request: the ETags stay as they were,
/// so the probe after the wait still sees a change made meanwhile.
fn probe(
    repo_path: String,
    pending_heads: &[String],
    etags: &EtagStore,
    limits: &GraphqlRateLimit,
    mut send: impl FnMut(&str, Option<&str>) -> Result<GhOutput, String>,
) -> ProbeAnswer {
    if let Some(message) = limits.take() {
        return answer_for(repo_path, &ProbeOutcome::RateLimited { until_ms: None, reason: reason_from(&message) });
    }
    let mut ask = |path: &str| {
        let etag = etags.get(&repo_path, path);
        let outcome = probe_outcome(send(path, etag.as_deref()), now_ms());
        if let ProbeOutcome::Changed { etag: Some(etag) } = &outcome {
            etags.keep(&repo_path, path, etag.clone());
        }
        answer_for(repo_path.clone(), &outcome)
    };
    let checks_paths: Vec<String> = pending_heads.iter().map(|sha| checks_probe_path(sha)).collect();
    let mut answer = ask(CHANGE_PROBE_PATH);
    for path in &checks_paths {
        if answer.health != PollHealth::Healthy {
            break;
        }
        let checks = ask(path);
        answer = ProbeAnswer { changed: answer.changed || checks.changed, ..checks };
    }
    etags.forget_others(&repo_path, |path| path == CHANGE_PROBE_PATH || checks_paths.iter().any(|p| p == path));
    answer
}

/// [`probe`] for a project that `has_remote` says has a GitHub remote. One that has none is answered
/// without a request, and a GraphQL rate limit in `limits` is left for the next project that has one.
fn probe_with_remote(
    repo_path: String,
    has_remote: impl FnOnce(&str) -> bool,
    pending_heads: &[String],
    etags: &EtagStore,
    limits: &GraphqlRateLimit,
    send: impl FnMut(&str, Option<&str>) -> Result<GhOutput, String>,
) -> ProbeAnswer {
    if !has_remote(&repo_path) {
        return ProbeAnswer { project_path: repo_path, changed: false, health: PollHealth::NoRemote };
    }
    probe(repo_path, pending_heads, etags, limits, send)
}

/// Asks GitHub what changed in the project at `repo_path` since its last probe, with conditional
/// requests through `gh`, each under `GH_TIMEOUT`: one for its issues and pull requests, then one for
/// the check runs of each commit in `pending_heads`, the heads of open pull requests whose checks
/// are pending. The first probe of a project, and the first after a switch back to it, has no ETag
/// and answers changed, as does the first of a head. When one of Quay's GraphQL calls hit a rate
/// limit since the last probe, it answers that without asking GitHub. A project with no GitHub remote
/// is answered `NoRemote` without running `gh`.
#[tauri::command]
pub async fn probe_github_changes(repo_path: String, pending_heads: Vec<String>) -> Result<ProbeAnswer, String> {
    if repo_path.trim().is_empty() {
        return Err("No project to probe".to_string());
    }
    check_heads(&pending_heads)?;
    super::gh::blocking(move || {
        let folder = repo_path.clone();
        Ok(probe_with_remote(repo_path, has_github_remote, &pending_heads, &ETAGS, &GRAPHQL_RATE_LIMIT, |path, etag| {
            super::gh::run_gh(&folder, &probe_args(path, etag))
        }))
    })
    .await
}

/// Whether the project at `repo_path` has a GitHub remote, or may have one, without asking GitHub:
/// what the poll asks while a rate limit keeps it from probing.
#[tauri::command]
pub async fn project_has_github_remote(repo_path: String) -> Result<bool, String> {
    if repo_path.trim().is_empty() {
        return Err("No project to look in".to_string());
    }
    super::gh::blocking(move || Ok(has_github_remote(&repo_path))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::slices::github::remote::{has_remote_on, tests::{no_alias, repo_with_remotes}};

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
        Ok(GhOutput { stdout, stderr: String::new(), success, code: Some(if success { 0 } else { 1 }) })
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
            let reason = "You have exceeded a secondary rate limit. Please wait a few minutes before you try again.".to_string();
            let limited = ProbeOutcome::RateLimited { until_ms: Some(NOW + 60_000), reason: Some(reason) };
            assert_eq!(probe_outcome(gh(out, false), NOW), limited, "{status}");
        }
    }

    #[test]
    fn a_403_with_no_quota_left_waits_until_the_reset() {
        let out = recorded(
            "HTTP/2.0 403 Forbidden",
            &["X-Ratelimit-Remaining: 0", "X-Ratelimit-Reset: 1796771439"],
            r#"{"message":"API rate limit exceeded for user ID 1."}"#,
        );
        let reason = Some("API rate limit exceeded for user ID 1.".to_string());
        assert_eq!(probe_outcome(gh(out, false), NOW), ProbeOutcome::RateLimited { until_ms: Some(1_796_771_439_000), reason });
    }

    #[test]
    fn a_rate_limit_message_with_no_stated_wait_is_a_rate_limit() {
        let out = recorded("HTTP/2.0 403 Forbidden", &["X-Ratelimit-Remaining: 30"], r#"{"message":"secondary rate limit"}"#);
        let reason = Some("secondary rate limit".to_string());
        assert_eq!(probe_outcome(gh(out, false), NOW), ProbeOutcome::RateLimited { until_ms: None, reason });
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
        let failed = ProbeOutcome::Failed { reason: None };
        assert_eq!(probe_outcome(Err("gh did not answer within 20 s".to_string()), NOW), failed);
        // Recorded with no route to the host: gh prints nothing on stdout.
        let offline = GhOutput {
            stdout: Vec::new(),
            stderr: "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com".to_string(),
            success: false,
            code: Some(1),
        };
        // gh's own words are not GitHub's message, so they are not the reason.
        assert_eq!(probe_outcome(Ok(offline), NOW), failed);
        let server_error = recorded("HTTP/2.0 502 Bad Gateway", &[], "");
        assert_eq!(probe_outcome(gh(server_error, false), NOW), failed);
        let explained = recorded("HTTP/2.0 503 Service Unavailable", &["Content-Type: application/json"], r#"{"message":"No server is currently available"}"#);
        let reason = Some("No server is currently available".to_string());
        assert_eq!(probe_outcome(gh(explained, false), NOW), ProbeOutcome::Failed { reason });
    }

    #[test]
    fn gh_not_signed_in_is_a_sign_in_error() {
        // Recorded with no account: gh prints nothing on stdout and exits 4 without asking GitHub.
        let signed_out = GhOutput {
            stdout: Vec::new(),
            stderr: "To get started with GitHub CLI, please run:  gh auth login".to_string(),
            success: false,
            code: Some(4),
        };
        assert_eq!(
            probe_outcome(Ok(signed_out), NOW),
            ProbeOutcome::Denied { reason: "not signed in. Run gh auth login in a terminal.".to_string() }
        );
    }

    #[test]
    fn a_reason_is_one_line_of_bounded_length() {
        let out = recorded("HTTP/2.0 404 Not Found", &["Content-Type: application/json"], &format!(r#"{{"message":"a\n  b {}"}}"#, "é".repeat(1000)));
        let ProbeOutcome::Denied { reason } = probe_outcome(gh(out, false), NOW) else { panic!("a 404 is denied") };
        assert!(reason.starts_with("a b é"));
        assert_eq!(reason.chars().count(), 300);
    }

    #[test]
    fn a_graphql_read_s_rate_limit_is_the_next_probe_s_answer_once_and_spends_no_request() {
        let limits = GraphqlRateLimit::default();
        let read: Vec<String> = ["api", "graphql", "-f", "query=query { viewer { login } }"].map(String::from).to_vec();
        // Recorded shape: GraphQL answers a rate limit in `errors`, and gh exits 1.
        let body = br#"{"errors":[{"type":"RATE_LIMIT","code":"graphql_rate_limit","message":"API rate limit already exceeded for user ID 1."}]}"#;
        limits.record(&read, &gh(body.to_vec(), false).unwrap());

        let path = "E:/limit-test/a".to_string();
        let etags = EtagStore(Mutex::new(None));
        let answer = probe(path.clone(), &[HEAD_A.to_string()], &etags, &limits, |_, _| panic!("no request while rate limited"));
        let reason = Some("API rate limit already exceeded for user ID 1.".to_string());
        assert_eq!(answer.health, PollHealth::RateLimited { until_ms: None, reason });
        assert_eq!((answer.project_path.as_str(), answer.changed), (path.as_str(), false));

        let next = probe(path, &[], &etags, &limits, |_, _| gh(recorded("HTTP/2.0 304 Not Modified", &[], ""), false));
        assert_eq!(next.health, PollHealth::Healthy);
    }

    #[test]
    fn only_a_graphql_read_s_rate_limit_failure_is_recorded() {
        let noted = |args: &[&str], stdout: &str, stderr: &str, success: bool| {
            let limits = GraphqlRateLimit::default();
            let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
            let out = GhOutput { stdout: stdout.as_bytes().to_vec(), stderr: stderr.to_string(), success, code: Some(i32::from(!success)) };
            limits.record(&args, &out);
            limits.take()
        };
        let graphql = ["api", "graphql"];
        // A secondary limit answers 403 with a REST-style body.
        let secondary = r#"{"message":"You have exceeded a secondary rate limit."}"#;
        assert_eq!(noted(&graphql, secondary, "", false).as_deref(), Some("You have exceeded a secondary rate limit."));
        // `gh issue view` and `gh repo view` read GraphQL too, and print its error on stderr.
        let view = ["issue", "view", "5"];
        let printed = "GraphQL: API rate limit already exceeded for user ID 1.\n";
        assert_eq!(noted(&view, "", printed, false).as_deref(), Some("API rate limit already exceeded for user ID 1."));

        // Refused before GraphQL answers, they print the HTTP error, whose address is no part of GitHub's words.
        let refused = "HTTP 403: You have exceeded a secondary rate limit. (https://api.github.com/graphql)\n";
        for args in [["issue", "view", "5"], ["repo", "view", "--json"]] {
            assert_eq!(noted(&args, "", refused, false).as_deref(), Some("You have exceeded a secondary rate limit."));
        }
        assert_eq!(noted(&view, "", "HTTP 401: Bad credentials (https://api.github.com/graphql)\n", false), None);
        assert_eq!(noted(&view, "", "HTTP 403: API rate limit exceeded (https://api.github.com/repos/o/r)\n", false), None);

        assert_eq!(noted(&graphql, r#"{"errors":[{"type":"NOT_FOUND","message":"Could not resolve to a Repository"}]}"#, "", false), None);
        assert_eq!(noted(&graphql, r#"{"data":{"issue":{"title":"rate limit"}}}"#, "", true), None);
        // A partial answer fails for its errors, not for what its data says.
        assert_eq!(noted(&graphql, r#"{"data":{"message":"rate limit"},"errors":[{"message":"nope"}]}"#, "", false), None);
        // REST's limit is the probe's own, which reads it, with its wait, from the headers.
        assert_eq!(noted(&["api", "repos/o/r/pulls/5"], secondary, "", false), None);
    }

    #[test]
    fn what_the_command_returns_carries_no_etag_or_header() {
        let outcome = ProbeOutcome::Changed { etag: Some(ETAG.to_string()) };
        let json = serde_json::to_string(&answer_for("E:/repo".to_string(), &outcome)).unwrap();
        assert_eq!(json, r#"{"projectPath":"E:/repo","changed":true,"health":{"kind":"healthy"}}"#);
        assert!(!json.contains("d80a") && !json.to_ascii_lowercase().contains("etag"));

        let limited = answer_for("E:/repo".to_string(), &ProbeOutcome::RateLimited { until_ms: Some(5), reason: None });
        assert_eq!(serde_json::to_string(&limited.health).unwrap(), r#"{"kind":"rateLimited","untilMs":5,"reason":null}"#);
        let failed = answer_for("E:/repo".to_string(), &ProbeOutcome::Failed { reason: None });
        assert_eq!(serde_json::to_string(&failed.health).unwrap(), r#"{"kind":"retrying","reason":null}"#);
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
        let etags = EtagStore(Mutex::new(None));
        assert_eq!(etags.get(a, "p"), None);
        etags.keep(a, "p", "x".into());
        assert_eq!(etags.get(a, "p"), Some("x".to_string()));
        // A probe of another project discards the first one's, so a switch back starts with a 200.
        assert_eq!(etags.get(b, "p"), None);
        etags.keep(a, "p", "late".into());
        assert_eq!(etags.get(a, "p"), None);
    }

    const HEAD_A: &str = "11f6062bfea681808eadbeaf236798a50070f0ac";
    const HEAD_B: &str = "0091a51700000000000000000000000000000000";
    const CHECKS_ETAG: &str = r#"W/"dfbbb2e79374c04d05f610780dda0a7fa42884ad211d04e68a1c833a8347f771""#;
    const CHECKS_PATH_A: &str = "repos/{owner}/{repo}/commits/11f6062bfea681808eadbeaf236798a50070f0ac/check-runs?per_page=100";
    const CHECKS_PATH_B: &str = "repos/{owner}/{repo}/commits/0091a51700000000000000000000000000000000/check-runs?per_page=100";

    /// A 304 as recorded from the check-runs endpoint: gh exits 1 and GitHub repeats the ETag.
    fn unchanged() -> Result<GhOutput, String> {
        gh(recorded("HTTP/2.0 304 Not Modified", &[&format!("Etag: {}", &CHECKS_ETAG[2..]), "X-Ratelimit-Remaining: 4750"], ""), false)
    }

    /// A 200 as recorded from the check-runs endpoint, with `etag`.
    fn check_runs(etag: &str) -> Result<GhOutput, String> {
        let body = format!(r#"{{"total_count":1,"check_runs":[{{"id":149231352758,"name":"Build","head_sha":"{HEAD_A}","status":"completed","conclusion":"success"}}]}}"#);
        gh(recorded("HTTP/2.0 200 OK", &["Content-Type: application/json; charset=utf-8", &format!("Etag: {etag}")], &body), true)
    }

    /// Runs ticks of one project against answers for each probe path, keeping the ETags between them.
    struct Ticks {
        etags: EtagStore,
        limits: GraphqlRateLimit,
    }

    impl Ticks {
        fn new() -> Self {
            Ticks { etags: EtagStore(Mutex::new(None)), limits: GraphqlRateLimit::default() }
        }

        /// One tick with `heads` pending: its answer, and each request sent in order as its path and ETag.
        fn run(&self, heads: &[&str], answer: impl Fn(&str) -> Result<GhOutput, String>) -> (ProbeAnswer, Vec<(String, Option<String>)>) {
            let heads: Vec<String> = heads.iter().map(|h| h.to_string()).collect();
            let mut sent = Vec::new();
            let answered = probe("E:/checks-test/a".to_string(), &heads, &self.etags, &self.limits, |path, etag| {
                sent.push((path.to_string(), etag.map(str::to_string)));
                answer(path)
            });
            (answered, sent)
        }
    }

    #[test]
    fn with_no_pending_head_a_tick_sends_only_the_change_probe() {
        let (answer, sent) = Ticks::new().run(&[], |_| unchanged());
        assert_eq!(sent, [(CHANGE_PROBE_PATH.to_string(), None)]);
        assert_eq!((answer.changed, answer.health), (false, PollHealth::Healthy));
    }

    #[test]
    fn each_pending_head_s_check_runs_are_probed_in_turn_with_their_own_etag() {
        let ticks = Ticks::new();
        let answers = |path: &str| match path {
            CHECKS_PATH_A => check_runs(CHECKS_ETAG),
            CHECKS_PATH_B => check_runs(r#"W/"b""#),
            _ => unchanged(),
        };
        let (first, sent) = ticks.run(&[HEAD_A, HEAD_B], answers);
        let paths: Vec<&str> = sent.iter().map(|(path, _)| path.as_str()).collect();
        assert_eq!(paths, [CHANGE_PROBE_PATH, CHECKS_PATH_A, CHECKS_PATH_B]);
        assert_eq!((first.changed, first.health), (true, PollHealth::Healthy), "a 200 is a change");

        // A check finished on the second head only.
        let (second, sent) = ticks.run(&[HEAD_A, HEAD_B], |path| if path == CHECKS_PATH_B { check_runs(r#"W/"b2""#) } else { unchanged() });
        assert_eq!(sent[1], (CHECKS_PATH_A.to_string(), Some(CHECKS_ETAG.to_string())));
        assert_eq!(sent[2], (CHECKS_PATH_B.to_string(), Some(r#"W/"b""#.to_string())));
        assert!(second.changed);

        let (third, sent) = ticks.run(&[HEAD_A, HEAD_B], |_| unchanged());
        assert_eq!(sent[2].1.as_deref(), Some(r#"W/"b2""#));
        assert_eq!((third.changed, third.health), (false, PollHealth::Healthy), "a 304 is no change");
    }

    #[test]
    fn a_rate_limit_on_a_checks_probe_is_the_answer_ends_the_tick_and_keeps_the_change_already_found() {
        let limited = |path: &str| match path {
            CHANGE_PROBE_PATH => check_runs(ETAG),
            _ => gh(
                recorded(
                    "HTTP/2.0 403 Forbidden",
                    &["X-Ratelimit-Remaining: 0", "X-Ratelimit-Reset: 1796914046"],
                    r#"{"message":"API rate limit exceeded for user ID 1."}"#,
                ),
                false,
            ),
        };
        let (answer, sent) = Ticks::new().run(&[HEAD_A, HEAD_B], limited);
        let reason = Some("API rate limit exceeded for user ID 1.".to_string());
        assert_eq!(answer.health, PollHealth::RateLimited { until_ms: Some(1_796_914_046_000), reason });
        assert!(answer.changed, "the change probe's ETag has moved on, so its change is told now or never");
        assert_eq!(sent.len(), 2, "nothing more is asked of GitHub once it refuses");
    }

    #[test]
    fn trouble_on_the_change_probe_leaves_the_check_runs_alone() {
        let (answer, sent) = Ticks::new().run(&[HEAD_A], |_| Err("gh did not answer within 20 s".to_string()));
        assert_eq!((answer.changed, answer.health), (false, PollHealth::Retrying { reason: None }));
        assert_eq!(sent.len(), 1);
    }

    #[test]
    fn pending_heads_are_at_most_five_commit_shas() {
        let heads = |n: usize| vec![HEAD_A.to_string(); n];
        assert!(check_heads(&[]).is_ok());
        assert!(check_heads(&heads(5)).is_ok());
        assert!(check_heads(&heads(6)).is_err());
        for bad in ["", "master", "../../issues"] {
            assert!(check_heads(&[bad.to_string()]).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_head_no_longer_pending_keeps_no_etag() {
        let ticks = Ticks::new();
        let answers = |path: &str| if path == CHECKS_PATH_A { check_runs(CHECKS_ETAG) } else { unchanged() };
        ticks.run(&[HEAD_A], answers);
        ticks.run(&[], |_| unchanged());
        let (_, sent) = ticks.run(&[HEAD_A], answers);
        assert_eq!(sent[1], (CHECKS_PATH_A.to_string(), None));
    }

    /// One check of a project with a remote for each of `remotes`, where `gh` fails having printed
    /// nothing, as it does both offline and with no GitHub remote; and how many requests it made.
    fn check_where_gh_prints_nothing(remotes: &[&str], limits: &GraphqlRateLimit) -> (PollHealth, usize) {
        let repo = repo_with_remotes(remotes);
        let mut sent = 0;
        let answer = probe_with_remote(
            repo.path().to_string_lossy().into_owned(),
            |folder| has_remote_on(folder, &["github.com".to_string()], no_alias),
            &[HEAD_A.to_string()],
            &EtagStore(Mutex::new(None)),
            limits,
            |_, _| {
                sent += 1;
                gh(Vec::new(), false)
            },
        );
        assert!(!answer.changed);
        (answer.health, sent)
    }

    #[test]
    fn no_github_remote_is_told_without_gh_where_an_offline_project_with_one_retries() {
        let check = |remotes: &[&str]| check_where_gh_prints_nothing(remotes, &GraphqlRateLimit::default());
        assert_eq!(check(&[]), (PollHealth::NoRemote, 0));
        assert_eq!(check(&["https://gitlab.com/o/r.git"]), (PollHealth::NoRemote, 0));
        assert_eq!(check(&["https://github.com/o/r.git"]), (PollHealth::Retrying { reason: None }, 1));
    }

    #[test]
    fn a_project_with_no_github_remote_leaves_a_recorded_rate_limit_for_one_that_has() {
        let limits = GraphqlRateLimit::default();
        let read = ["api".to_string(), "graphql".to_string()];
        limits.record(&read, &gh(br#"{"errors":[{"type":"RATE_LIMITED","message":"API rate limit exceeded"}]}"#.to_vec(), false).unwrap());
        assert_eq!(check_where_gh_prints_nothing(&[], &limits), (PollHealth::NoRemote, 0));
        let (health, sent) = check_where_gh_prints_nothing(&["https://github.com/o/r.git"], &limits);
        assert!(matches!(health, PollHealth::RateLimited { .. }), "{health:?}");
        assert_eq!(sent, 0);
    }

    #[test]
    fn no_remote_reaches_the_webview_by_the_name_it_knows() {
        assert_eq!(serde_json::to_value(PollHealth::NoRemote).unwrap(), serde_json::json!({ "kind": "noRemote" }));
    }
}
