use std::collections::HashMap;
use std::process::Command;

use super::gh::GH_TIMEOUT;
use crate::spawn::hidden_command;

use super::models::{
    GithubIssue, GithubIssueDetail, GithubIssueRef, GithubPage, GithubPullRequest,
    GithubRepoInfo,
};

pub(super) fn create_gh_command(dir: &str) -> Command {
    let mut cmd = hidden_command("gh");
    cmd.current_dir(dir);
    cmd
}

/// Most blockers listed per issue; `issueDependenciesSummary` still reports the full count.
const BLOCKERS_PER_ISSUE: u32 = 20;

/// How one issue relates to others: its open blockers, from GitHub's native "blocked by"
/// dependencies, and its sub-issue count.
#[derive(Debug, Clone, Default)]
struct IssueRelations {
    open: Vec<GithubIssueRef>,
    open_count: u32,
    /// GitHub's `subIssuesSummary.total`; zero when the response has none.
    sub_issue_count: u32,
}

/// Builds one GraphQL query that fetches the blockers and sub-issue count of every issue in
/// `numbers`, one aliased `issue(number:)` field per issue.
fn build_issue_relations_query(numbers: &[u32]) -> String {
    let mut fields = String::new();
    for n in numbers {
        fields.push_str(&format!(
            "i{n}: issue(number: {n}) {{ number subIssuesSummary {{ total }} issueDependenciesSummary {{ blockedBy }} blockedBy(first: {BLOCKERS_PER_ISSUE}) {{ nodes {{ number title state url repository {{ nameWithOwner }} }} }} }} "
        ));
    }
    format!(
        "query($owner: String!, $name: String!) {{ repository(owner: $owner, name: $name) {{ {fields}}} }}"
    )
}

/// Reads `value` as a `u32` count; zero when it is missing, null, or out of range.
fn json_count(value: &serde_json::Value) -> u32 {
    value.as_u64().and_then(|v| u32::try_from(v).ok()).unwrap_or(0)
}

/// Parses the `gh api graphql` response from `build_issue_relations_query`. Aliases that
/// failed to resolve come back as `null` and are skipped.
fn parse_issue_relations_response(json: &serde_json::Value) -> HashMap<u32, IssueRelations> {
    let mut out = HashMap::new();
    let Some(repo) = json["data"]["repository"].as_object() else {
        return out;
    };
    for issue in repo.values() {
        let Some(number) = issue["number"].as_u64().and_then(|n| u32::try_from(n).ok()) else {
            continue;
        };
        let open: Vec<GithubIssueRef> = issue["blockedBy"]["nodes"]
            .as_array()
            .map(|nodes| {
                nodes
                    .iter()
                    .filter(|n| n["state"].as_str() == Some("OPEN"))
                    .filter_map(|n| {
                        Some(GithubIssueRef {
                            number: n["number"].as_u64().and_then(|v| u32::try_from(v).ok())?,
                            title: n["title"].as_str().unwrap_or_default().to_string(),
                            state: "OPEN".to_string(),
                            url: n["url"].as_str().unwrap_or_default().to_string(),
                            repo_nwo: n["repository"]["nameWithOwner"]
                                .as_str()
                                .unwrap_or_default()
                                .to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let summary_count = json_count(&issue["issueDependenciesSummary"]["blockedBy"]);
        let open_count = summary_count.max(open.len() as u32);
        let sub_issue_count = json_count(&issue["subIssuesSummary"]["total"]);
        out.insert(number, IssueRelations { open, open_count, sub_issue_count });
    }
    out
}

/// Looks up open blockers and sub-issue counts for `numbers` in the repository at `repo_path`.
/// Returns an empty map (and logs) when the query fails, so issue lists still load on hosts
/// without issue dependencies or sub-issues.
fn fetch_issue_relations(repo_path: &str, numbers: &[u32]) -> HashMap<u32, IssueRelations> {
    if numbers.is_empty() {
        return HashMap::new();
    }
    let query = build_issue_relations_query(numbers);
    let mut cmd = create_gh_command(repo_path);
    // gh fills {owner} and {repo} from the repository of the working directory.
    cmd.args([
        "api",
        "graphql",
        "-F",
        "owner={owner}",
        "-F",
        "name={repo}",
        "-f",
        &format!("query={}", query),
    ]);
    let output = match output_within(&mut cmd, GH_TIMEOUT) {
        Ok(o) => o,
        Err(e) => {
            tracing::warn!("gh api graphql (blockedBy) failed: {}", e);
            return HashMap::new();
        }
    };
    // A partial error (one alias not found) exits non-zero but still prints `data`.
    match serde_json::from_slice::<serde_json::Value>(&output.stdout) {
        Ok(json) => parse_issue_relations_response(&json),
        Err(_) => {
            tracing::warn!(
                "gh api graphql (blockedBy) returned no JSON: {}",
                output.stderr.trim()
            );
            HashMap::new()
        }
    }
}

/// Items per page when the caller doesn't say. GitHub caps `first` at 100.
const DEFAULT_PAGE_SIZE: u32 = 50;
const MAX_PAGE_SIZE: u32 = 100;

/// GraphQL `states:` argument for an issue state filter; `None` means every state.
fn issue_states(state: &str) -> Result<Option<&'static str>, String> {
    match state {
        "open" => Ok(Some("[OPEN]")),
        "closed" => Ok(Some("[CLOSED]")),
        "all" => Ok(None),
        other => Err(format!("Unknown issue state filter: {}", other)),
    }
}

/// GraphQL `states:` argument for a pull request state filter. "closed" includes
/// merged pull requests, as `gh pr list --state closed` does.
fn pr_states(state: &str) -> Result<Option<&'static str>, String> {
    match state {
        "open" => Ok(Some("[OPEN]")),
        "closed" => Ok(Some("[CLOSED, MERGED]")),
        "merged" => Ok(Some("[MERGED]")),
        "all" => Ok(None),
        other => Err(format!("Unknown pull request state filter: {}", other)),
    }
}

const AUTHOR_FIELDS: &str = "author { login ... on User { name } }";
const LABEL_FIELDS: &str = "labels(first: 20) { nodes { name color description } }";

/// Builds the query for one page of issues, newest first (the `gh issue list` order).
fn build_issues_page_query(states: Option<&str>, since: bool) -> String {
    let states_arg = states.map(|s| format!(", states: {s}")).unwrap_or_default();
    let (since_var, since_arg) = if since { (", $since: DateTime", ", filterBy: { since: $since }") } else { ("", "") };
    format!(
        "query($owner: String!, $name: String!, $first: Int!, $after: String{since_var}) {{ repository(owner: $owner, name: $name) {{ \
         issues(first: $first, after: $after{states_arg}{since_arg}, orderBy: {{ field: CREATED_AT, direction: DESC }}) {{ \
         pageInfo {{ endCursor hasNextPage }} \
         nodes {{ number title state url updatedAt closedAt stateReason {AUTHOR_FIELDS} {LABEL_FIELDS} assignees(first: 10) {{ nodes {{ login name }} }} }} }} }} }}"
    )
}

/// Checks that `since` is a UTC timestamp written `YYYY-MM-DDTHH:MM:SSZ`, the form the issues
/// filter takes, and returns it.
fn parse_since(since: &str) -> Result<&str, String> {
    let b = since.as_bytes();
    let digits = |r: std::ops::Range<usize>| r.clone().all(|i| b[i].is_ascii_digit());
    let num = |r: std::ops::Range<usize>| since[r].parse::<u32>().unwrap_or(u32::MAX);
    let shaped = b.len() == 20
        && digits(0..4) && b[4] == b'-' && digits(5..7) && b[7] == b'-' && digits(8..10) && b[10] == b'T'
        && digits(11..13) && b[13] == b':' && digits(14..16) && b[16] == b':' && digits(17..19) && b[19] == b'Z';
    if !shaped || !(1..=12).contains(&num(5..7)) || !(1..=31).contains(&num(8..10)) || num(11..13) > 23 || num(14..16) > 59 || num(17..19) > 59 {
        return Err(format!("since must be a UTC timestamp such as 2026-11-15T05:00:00Z, not {:?}", since));
    }
    Ok(since)
}

/// Builds the query for one page of pull requests, newest first (the `gh pr list` order).
fn build_prs_page_query(states: Option<&str>) -> String {
    let states_arg = states.map(|s| format!(", states: {s}")).unwrap_or_default();
    format!(
        "query($owner: String!, $name: String!, $first: Int!, $after: String) {{ repository(owner: $owner, name: $name) {{ \
         pullRequests(first: $first, after: $after{states_arg}, orderBy: {{ field: CREATED_AT, direction: DESC }}) {{ \
         pageInfo {{ endCursor hasNextPage }} \
         nodes {{ number title state isDraft headRefName baseRefName url updatedAt mergeable {AUTHOR_FIELDS} {LABEL_FIELDS} \
         repository {{ nameWithOwner }} closingIssuesReferences(first: 20) {{ nodes {{ number repository {{ nameWithOwner }} }} }} \
         commits(last: 1) {{ nodes {{ commit {{ oid statusCheckRollup {{ state }} }} }} }} }} }} }} }}"
    )
}

/// Builds the `gh api graphql` argument list for a page query.
fn build_page_query_args(
    query: &str,
    page_size: u32,
    after: Option<&str>,
    since: Option<&str>,
) -> Vec<String> {
    // gh fills {owner} and {repo} from the repository of the working directory.
    let mut args = vec![
        "api".to_string(),
        "graphql".to_string(),
        "-F".to_string(),
        "owner={owner}".to_string(),
        "-F".to_string(),
        "name={repo}".to_string(),
        "-F".to_string(),
        format!("first={}", page_size.clamp(1, MAX_PAGE_SIZE)),
        "-f".to_string(),
        format!("query={}", query),
    ];
    if let Some(cursor) = after {
        args.push("-f".to_string());
        args.push(format!("after={}", cursor));
    }
    if let Some(since) = since {
        args.push("-f".to_string());
        args.push(format!("since={}", since));
    }
    args
}

/// Runs a page query against the repository at `repo_path` and returns the parsed JSON.
fn run_page_query(
    repo_path: &str,
    query: &str,
    page_size: u32,
    after: Option<&str>,
    since: Option<&str>,
) -> Result<serde_json::Value, String> {
    let mut cmd = create_gh_command(repo_path);
    cmd.args(build_page_query_args(query, page_size, after, since));
    let output = output_within(&mut cmd, GH_TIMEOUT)?;
    serde_json::from_slice::<serde_json::Value>(&output.stdout)
        .map_err(|_| format!("gh api graphql failed: {}", output.stderr.trim()))
}

/// Turns a GraphQL connection's `{ nodes: [...] }` into a plain array.
fn flatten_nodes(node: &mut serde_json::Value, field: &str) {
    let nodes = node[field]["nodes"].take();
    node[field] = if nodes.is_array() {
        nodes
    } else {
        serde_json::Value::Array(vec![])
    };
}

/// Parses one page of the connection at `data.repository.<connection>`. `shape` reshapes
/// each GraphQL node into the JSON `gh ... list --json` prints, so the existing models
/// deserialize it. GraphQL errors with no data come back as `Err`.
fn parse_page<T: serde::de::DeserializeOwned>(
    json: &serde_json::Value,
    connection: &str,
    shape: impl Fn(&mut serde_json::Value),
) -> Result<GithubPage<T>, String> {
    let conn = &json["data"]["repository"][connection];
    if !conn.is_object() {
        let messages: Vec<&str> = json["errors"]
            .as_array()
            .map(|errs| errs.iter().filter_map(|e| e["message"].as_str()).collect())
            .unwrap_or_default();
        return Err(if messages.is_empty() {
            format!("GitHub returned no {} for this repository", connection)
        } else {
            messages.join("; ")
        });
    }
    let mut items = Vec::new();
    for node in conn["nodes"].as_array().into_iter().flatten() {
        if node.is_null() {
            continue;
        }
        let mut node = node.clone();
        shape(&mut node);
        let item = serde_json::from_value(node)
            .map_err(|e| format!("Failed to parse {} page: {}", connection, e))?;
        items.push(item);
    }
    Ok(GithubPage {
        items,
        end_cursor: conn["pageInfo"]["endCursor"].as_str().map(str::to_string),
        has_next_page: conn["pageInfo"]["hasNextPage"].as_bool().unwrap_or(false),
    })
}

fn parse_issues_page(json: &serde_json::Value) -> Result<GithubPage<GithubIssue>, String> {
    parse_page(json, "issues", |node| {
        flatten_nodes(node, "labels");
        flatten_nodes(node, "assignees");
    })
}

fn parse_prs_page(json: &serde_json::Value) -> Result<GithubPage<GithubPullRequest>, String> {
    parse_page(json, "pullRequests", |node| {
        flatten_nodes(node, "labels");
        let mut head = node["commits"]["nodes"][0]["commit"].take();
        node["headRefOid"] = head["oid"].as_str().unwrap_or_default().into();
        node["statusCheckRollup"] = head["statusCheckRollup"].take();
        // `Closes #N` may name a ticket in another repository; the link keeps only its own.
        let own = node["repository"]["nameWithOwner"].as_str().unwrap_or_default().to_ascii_lowercase();
        let closing: Vec<serde_json::Value> = node["closingIssuesReferences"]["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|issue| issue["repository"]["nameWithOwner"].as_str().map(str::to_ascii_lowercase).as_deref() == Some(own.as_str()))
            .filter_map(|issue| issue["number"].as_u64().map(serde_json::Value::from))
            .collect();
        node["closingIssues"] = serde_json::Value::Array(closing);
        if let Some(obj) = node.as_object_mut() {
            obj.remove("commits");
            obj.remove("repository");
            obj.remove("closingIssuesReferences");
        }
    })
}

#[tauri::command]
pub async fn check_gh_cli_installed()-> Result<bool, String> {
    tokio::task::spawn_blocking(|| {
        let mut cmd = hidden_command("gh");
        cmd.arg("--version");
        match crate::spawn::output_tied(&mut cmd) {
            Ok(output) => Ok(output.status.success()),
            Err(_) => Ok(false),
        }
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// The GitHub repository behind the folder at `repo_path`, or None when `gh` fails, times out
/// under `GH_TIMEOUT`, or names no repository.
#[tauri::command]
pub async fn get_github_repo_info(repo_path: String) -> Result<Option<GithubRepoInfo>, String> {
    tokio::task::spawn_blocking(move || {
        let mut cmd = create_gh_command(&repo_path);
        cmd.args(["repo", "view", "--json", "owner,name"]);
        match output_within(&mut cmd, GH_TIMEOUT) {
            Ok(out) if out.success => Ok(parse_repo_info(&out.stdout)),
            _ => Ok(None),
        }
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// The repository `gh repo view --json owner,name` printed, or None when it lacks an owner or name.
fn parse_repo_info(stdout: &[u8]) -> Option<GithubRepoInfo> {
    let parsed: serde_json::Value = serde_json::from_slice(stdout).ok()?;
    let owner = parsed["owner"]["login"].as_str().filter(|s| !s.is_empty())?.to_string();
    let name = parsed["name"].as_str().filter(|s| !s.is_empty())?.to_string();
    let nwo = format!("{owner}/{name}");
    Some(GithubRepoInfo { owner, name, nwo, is_authenticated: true })
}

/// How long reading the signed-in login may take before `gh` is killed.
const VIEWER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// The login `gh` is signed in as for the repository at `repo_path`, or None when it is not
/// signed in or GitHub cannot be reached.
#[tauri::command]
pub async fn get_github_viewer(repo_path: String) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        let mut cmd = create_gh_command(&repo_path);
        cmd.args(["api", "user", "--jq", ".login"]);
        let out = match output_within(&mut cmd, VIEWER_TIMEOUT) {
            Ok(out) if out.success => out,
            _ => return Ok(None),
        };
        Ok(parse_viewer(&out.stdout))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// The login `gh api user --jq .login` printed, or None when it printed none.
fn parse_viewer(stdout: &[u8]) -> Option<String> {
    let login = String::from_utf8_lossy(stdout).trim().to_string();
    (!login.is_empty() && !login.contains(char::is_whitespace)).then_some(login)
}

/// One page of issues. `after` is the previous page's `endCursor`; omit it for the
/// first page. `since`, a UTC timestamp such as `2026-11-15T05:00:00Z`, keeps only the issues
/// updated since then. Open issues' blockers and sub-issue counts are looked up in one batched
/// query per page.
#[tauri::command]
pub async fn list_github_issues(
    repo_path: String,
    state: Option<String>,
    after: Option<String>,
    page_size: Option<u32>,
    since: Option<String>,
) -> Result<GithubPage<GithubIssue>, String> {
    tokio::task::spawn_blocking(move || {
        let states = issue_states(state.as_deref().unwrap_or("open"))?;
        let since = since.as_deref().map(parse_since).transpose()?;
        let json = run_page_query(
            &repo_path,
            &build_issues_page_query(states, since.is_some()),
            page_size.unwrap_or(DEFAULT_PAGE_SIZE),
            after.as_deref(),
            since,
        )?;
        let mut page = parse_issues_page(&json)?;
        let issues = &mut page.items;

        let open_numbers: Vec<u32> = issues
            .iter()
            .filter(|i| i.state.eq_ignore_ascii_case("open"))
            .map(|i| i.number)
            .collect();
        let mut relations = fetch_issue_relations(&repo_path, &open_numbers);
        for issue in issues.iter_mut() {
            if let Some(info) = relations.remove(&issue.number) {
                issue.blocked_by = info.open;
                issue.open_blocker_count = info.open_count;
                issue.sub_issue_count = info.sub_issue_count;
            }
        }

        Ok(page)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[tauri::command]
pub async fn get_github_issue(
    repo_path: String,
    issue_number: u32,
) -> Result<GithubIssueDetail, String> {
    tokio::task::spawn_blocking(move || {
        let mut cmd = create_gh_command(&repo_path);
        let num_str = issue_number.to_string();

        cmd.args([
            "issue",
            "view",
            &num_str,
            "--json",
            "number,title,body,state,author,labels,assignees,updatedAt,url",
        ]);

        let output = output_within(&mut cmd, GH_TIMEOUT)?;

        if !output.success {
            return Err(format!("gh issue view failed: {}", output.stderr.trim()));
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut issue: GithubIssueDetail = serde_json::from_str(&stdout)
            .map_err(|e| format!("Failed to parse issue detail JSON: {}", e))?;

        if issue.state.eq_ignore_ascii_case("open")
            && let Some(info) = fetch_issue_relations(&repo_path, &[issue.number]).remove(&issue.number)
        {
            issue.blocked_by = info.open;
            issue.open_blocker_count = info.open_count;
        }

        Ok(issue)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// One page of pull requests. `after` is the previous page's `endCursor`; omit it for
/// the first page.
#[tauri::command]
pub async fn list_github_prs(
    repo_path: String,
    state: Option<String>,
    after: Option<String>,
    page_size: Option<u32>,
) -> Result<GithubPage<GithubPullRequest>, String> {
    tokio::task::spawn_blocking(move || {
        let states = pr_states(state.as_deref().unwrap_or("open"))?;
        let json = run_page_query(
            &repo_path,
            &build_prs_page_query(states),
            page_size.unwrap_or(DEFAULT_PAGE_SIZE),
            after.as_deref(),
            None,
        )?;
        parse_prs_page(&json)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// The query for how many pull requests are open, without fetching any of them.
const OPEN_PRS_COUNT_QUERY: &str = "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pullRequests(states: [OPEN]) { totalCount } } }";

/// How long the open pull request count may take before `gh` is killed.
const OPEN_PRS_COUNT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// Reads `totalCount` from the open pull request count query's output. Without a count, the
/// error is GraphQL's `errors` messages, else a REST-style `message` (such as "Bad
/// credentials"), else `stderr`.
fn parse_open_prs_count(stdout: &[u8], stderr: &str) -> Result<u32, String> {
    let json = serde_json::from_slice::<serde_json::Value>(stdout).unwrap_or(serde_json::Value::Null);
    if let Some(count) = json["data"]["repository"]["pullRequests"]["totalCount"].as_u64() {
        return u32::try_from(count).map_err(|_| format!("Open pull request count out of range: {}", count));
    }
    let mut messages: Vec<&str> = json["errors"]
        .as_array()
        .map(|errs| errs.iter().filter_map(|e| e["message"].as_str()).collect())
        .unwrap_or_default();
    if messages.is_empty()
        && let Some(message) = json["message"].as_str()
    {
        messages.push(message);
    }
    Err(if !messages.is_empty() {
        messages.join("; ")
    } else if !stderr.trim().is_empty() {
        format!("gh api graphql failed: {}", stderr.trim())
    } else {
        "GitHub returned no pull request count for this repository".to_string()
    })
}

/// What a `gh` run printed and whether it exited successfully.
pub(super) struct GhOutput {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub success: bool,
    /// The exit code, or None when a signal ended the run.
    pub code: Option<i32>,
}

/// Runs `cmd` to the end and returns what it printed and whether it succeeded, or kills its
/// process tree and fails once `timeout` passes.
pub(super) fn output_within(cmd: &mut Command, timeout: std::time::Duration) -> Result<GhOutput, String> {
    output_within_input(cmd, timeout, None)
}

/// [`output_within`], with `input`, if any, written to the command's standard input. Every `gh` call
/// that reads or changes GitHub ends here, so a GraphQL rate limit is recorded here for the next
/// change probe to report.
pub(super) fn output_within_input(cmd: &mut Command, timeout: std::time::Duration, input: Option<Vec<u8>>) -> Result<GhOutput, String> {
    use crate::spawn::RunError;
    match crate::spawn::output_within(cmd, timeout, input) {
        Ok(out) => {
            let out = GhOutput {
                stdout: out.stdout,
                stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
                success: out.status.success(),
                code: out.status.code(),
            };
            let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
            super::gh::GRAPHQL_RATE_LIMIT.record(&args, &out);
            Ok(out)
        }
        Err(RunError::Start(e)) => Err(format!("Failed to execute gh: {}", e)),
        Err(RunError::TimedOut) => Err(format!("gh did not answer within {} s", timeout.as_secs())),
        Err(RunError::Wait(e)) => Err(format!("Failed to wait for gh: {}", e)),
    }
}

/// How many pull requests are open on the repository at `repo_path`, for the module bar's
/// Source control badge. `gh` gets 20 s before it is killed.
#[tauri::command]
pub async fn count_open_github_prs(repo_path: String) -> Result<u32, String> {
    tokio::task::spawn_blocking(move || {
        let mut cmd = create_gh_command(&repo_path);
        // gh fills {owner} and {repo} from the repository of the working directory.
        cmd.args([
            "api",
            "graphql",
            "-F",
            "owner={owner}",
            "-F",
            "name={repo}",
            "-f",
            &format!("query={}", OPEN_PRS_COUNT_QUERY),
        ]);
        let out = output_within(&mut cmd, OPEN_PRS_COUNT_TIMEOUT)?;
        parse_open_prs_count(&out.stdout, &out.stderr)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_repo_info_reads_owner_and_name_and_refuses_partial_answers() {
        let info = parse_repo_info(br#"{"owner":{"login":"octocat"},"name":"hello"}"#).expect("a repository");
        assert_eq!((info.owner.as_str(), info.name.as_str(), info.nwo.as_str()), ("octocat", "hello", "octocat/hello"));
        assert!(parse_repo_info(br#"{"owner":{"login":""},"name":"hello"}"#).is_none());
        assert!(parse_repo_info(br#"{"name":"hello"}"#).is_none());
        assert!(parse_repo_info(b"not json").is_none());
    }

    /// The repo-info read runs through `output_within`, so a hung `gh repo view` ends (#845).
    #[cfg(windows)]
    #[test]
    fn output_within_kills_a_command_that_outlasts_its_timeout() {
        let mut cmd = crate::spawn::hidden_command("ping");
        cmd.args(["-n", "30", "127.0.0.1"]);
        let started = std::time::Instant::now();
        let err = output_within(&mut cmd, std::time::Duration::from_secs(1)).err().expect("a timeout");
        assert!(err.contains("did not answer within 1 s"), "{err}");
        assert!(started.elapsed() < std::time::Duration::from_secs(10), "took {:?}", started.elapsed());
    }

    #[test]
    fn parse_open_prs_count_reads_the_total() {
        let out = br#"{ "data": { "repository": { "pullRequests": { "totalCount": 7 } } } }"#;
        assert_eq!(parse_open_prs_count(out, ""), Ok(7));
    }

    #[test]
    fn parse_open_prs_count_returns_the_real_cause() {
        let graphql = br#"{ "errors": [{ "message": "Could not resolve to a Repository" }] }"#;
        assert_eq!(
            parse_open_prs_count(graphql, ""),
            Err("Could not resolve to a Repository".to_string())
        );
        let rest = br#"{ "message": "Bad credentials", "status": "401" }"#;
        assert_eq!(parse_open_prs_count(rest, "HTTP 401"), Err("Bad credentials".to_string()));
        assert_eq!(
            parse_open_prs_count(b"", "not a git repository"),
            Err("gh api graphql failed: not a git repository".to_string())
        );
        assert!(parse_open_prs_count(b"{}", "").is_err());
    }

    #[test]
    fn query_aliases_every_issue() {
        let q = build_issue_relations_query(&[12, 7]);
        assert!(q.contains("i12: issue(number: 12)"));
        assert!(q.contains("i7: issue(number: 7)"));
        assert!(q.starts_with("query($owner: String!, $name: String!)"));
    }

    #[test]
    fn parse_keeps_only_open_blockers_and_skips_null_aliases() {
        let json = serde_json::json!({
            "data": { "repository": {
                "i216": {
                    "number": 216,
                    "issueDependenciesSummary": { "blockedBy": 1 },
                    "blockedBy": { "nodes": [
                        { "number": 215, "title": "hold triage", "state": "OPEN",
                          "url": "https://github.com/o/r/issues/215",
                          "repository": { "nameWithOwner": "o/r" } },
                        { "number": 169, "title": "parity pass", "state": "CLOSED",
                          "url": "https://github.com/o/r/issues/169",
                          "repository": { "nameWithOwner": "o/r" } }
                    ]}
                },
                "i219": {
                    "number": 219,
                    "issueDependenciesSummary": { "blockedBy": 0 },
                    "blockedBy": { "nodes": [] }
                },
                "i999": null
            }}
        });
        let map = parse_issue_relations_response(&json);
        let b = &map[&216];
        assert_eq!(b.open_count, 1);
        assert_eq!(b.open.len(), 1);
        assert_eq!(b.open[0].number, 215);
        assert_eq!(b.open[0].repo_nwo, "o/r");
        assert_eq!(map[&219].open_count, 0);
        assert!(!map.contains_key(&999));
    }

    /// Live check against a real clone: `QUAY_GH_TEST_REPO=<path> QUAY_GH_TEST_ISSUES=216,217
    /// cargo test --lib live_blocked_by -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_blocked_by() {
        let repo = std::env::var("QUAY_GH_TEST_REPO").expect("set QUAY_GH_TEST_REPO");
        let numbers: Vec<u32> = std::env::var("QUAY_GH_TEST_ISSUES")
            .expect("set QUAY_GH_TEST_ISSUES")
            .split(',')
            .map(|n| n.trim().parse().expect("issue numbers must be integers"))
            .collect();
        let map = fetch_issue_relations(&repo, &numbers);
        if let Ok(dir) = std::env::var("QUAY_DUMP_DIR") {
            let rt = tokio::runtime::Runtime::new().unwrap();
            let issues = rt
                .block_on(list_github_issues(repo.clone(), Some("open".into()), None, Some(30), None))
                .unwrap()
                .items;
            std::fs::write(
                std::path::Path::new(&dir).join("list_github_issues.json"),
                serde_json::to_string_pretty(&issues).unwrap(),
            )
            .unwrap();
        }
        for n in &numbers {
            println!("#{n}: {:?}", map.get(n));
        }
        assert!(!map.is_empty(), "no blocker data came back");
    }

    #[test]
    fn parse_reads_each_issues_sub_issue_count_and_zero_without_one() {
        assert!(build_issue_relations_query(&[1110]).contains("subIssuesSummary { total }"));
        let json = serde_json::json!({
            "data": { "repository": {
                "i1108": { "number": 1108, "subIssuesSummary": { "total": 13 }, "blockedBy": { "nodes": [] } },
                "i1110": { "number": 1110, "subIssuesSummary": { "total": 0 }, "blockedBy": { "nodes": [] } },
                "i1111": { "number": 1111, "subIssuesSummary": null, "blockedBy": { "nodes": [] } },
                "i1112": { "number": 1112, "blockedBy": { "nodes": [] } }
            }}
        });
        let map = parse_issue_relations_response(&json);
        assert_eq!(map[&1108].sub_issue_count, 13);
        assert_eq!(map[&1110].sub_issue_count, 0);
        assert_eq!(map[&1111].sub_issue_count, 0);
        assert_eq!(map[&1112].sub_issue_count, 0);
    }

    #[test]
    fn open_count_uses_summary_when_more_than_one_page() {
        let json = serde_json::json!({
            "data": { "repository": { "i1": {
                "number": 1,
                "issueDependenciesSummary": { "blockedBy": 30 },
                "blockedBy": { "nodes": [
                    { "number": 2, "title": "a", "state": "OPEN", "url": "",
                      "repository": { "nameWithOwner": "o/r" } }
                ]}
            }}}
        });
        let map = parse_issue_relations_response(&json);
        assert_eq!(map[&1].open_count, 30);
        assert_eq!(map[&1].open.len(), 1);
    }

    #[test]
    fn state_filters_map_to_graphql_states() {
        assert_eq!(issue_states("open").unwrap(), Some("[OPEN]"));
        assert_eq!(issue_states("closed").unwrap(), Some("[CLOSED]"));
        assert_eq!(issue_states("all").unwrap(), None);
        assert!(issue_states("merged").is_err());
        assert_eq!(pr_states("closed").unwrap(), Some("[CLOSED, MERGED]"));
        assert_eq!(pr_states("all").unwrap(), None);
    }

    #[test]
    fn page_queries_take_a_cursor_and_omit_states_for_all() {
        let open = build_issues_page_query(Some("[OPEN]"), false);
        assert!(open.contains("$after: String"));
        assert!(open.contains("issues(first: $first, after: $after, states: [OPEN],"));
        assert!(open.contains("pageInfo { endCursor hasNextPage }"));
        let all = build_prs_page_query(None);
        assert!(all.contains("pullRequests(first: $first, after: $after, orderBy:"));
        assert!(!all.contains("states:"));
    }

    #[test]
    fn an_issues_query_since_a_moment_filters_by_it_and_reads_when_and_why_each_closed() {
        let since = build_issues_page_query(Some("[CLOSED]"), true);
        assert!(since.contains("$since: DateTime"));
        assert!(since.contains("filterBy: { since: $since }"));
        assert!(since.contains("closedAt stateReason"));
        assert!(!build_issues_page_query(Some("[OPEN]"), false).contains("$since"));
    }

    #[test]
    fn the_viewer_is_the_one_login_gh_printed() {
        assert_eq!(parse_viewer(b"octocat\n").as_deref(), Some("octocat"));
        assert_eq!(parse_viewer(b""), None);
        assert_eq!(parse_viewer(b"not a login"), None);
    }

    #[test]
    fn since_takes_only_a_utc_timestamp() {
        assert_eq!(parse_since("2026-11-15T05:00:00Z").unwrap(), "2026-11-15T05:00:00Z");
        for bad in ["", "today", "2026-11-15", "2026-11-15T05:00:00", "2026-13-15T05:00:00Z", "2026-11-15T05:00:00Z;x"] {
            assert!(parse_since(bad).is_err(), "{bad:?} should be refused");
        }
    }

    #[test]
    fn parse_issues_page_reads_closed_at_and_state_reason() {
        let json = serde_json::json!({
            "data": { "repository": { "issues": {
                "pageInfo": { "endCursor": null, "hasNextPage": false },
                "nodes": [{
                    "number": 7, "title": "Done", "state": "CLOSED", "url": "", "updatedAt": "2026-11-15T10:00:00Z",
                    "closedAt": "2026-11-15T09:00:00Z", "stateReason": "COMPLETED",
                    "author": null, "labels": { "nodes": [] }, "assignees": { "nodes": [] }
                }]
            }}}
        });
        let page = parse_issues_page(&json).unwrap();
        assert_eq!(page.items[0].closed_at.as_deref(), Some("2026-11-15T09:00:00Z"));
        assert_eq!(page.items[0].state_reason.as_deref(), Some("COMPLETED"));
    }

    #[test]
    fn parse_issues_page_flattens_connections() {
        let json = serde_json::json!({
            "data": { "repository": { "issues": {
                "pageInfo": { "endCursor": "Y3Vy", "hasNextPage": true },
                "nodes": [{
                    "number": 286, "title": "Open Project dialog", "state": "OPEN",
                    "url": "https://github.com/o/r/issues/286",
                    "updatedAt": "2026-10-26T15:01:35Z",
                    "author": { "login": "sean", "name": "Sean" },
                    "labels": { "nodes": [
                        { "name": "wayfinder:task", "color": "c5def5", "description": null }
                    ]},
                    "assignees": { "nodes": [{ "login": "sean", "name": "Sean" }] }
                }, {
                    "number": 1, "title": "ghost author", "state": "CLOSED",
                    "url": "", "updatedAt": "2026-01-01T00:00:00Z",
                    "author": null,
                    "labels": { "nodes": [] }, "assignees": { "nodes": [] }
                }]
            }}}
        });
        let page = parse_issues_page(&json).unwrap();
        assert_eq!(page.end_cursor.as_deref(), Some("Y3Vy"));
        assert!(page.has_next_page);
        assert_eq!(page.items.len(), 2);
        let first = &page.items[0];
        assert_eq!(first.number, 286);
        assert_eq!(first.labels[0].name, "wayfinder:task");
        assert_eq!(first.labels[0].color, "c5def5");
        assert_eq!(first.assignees[0].login, "sean");
        assert_eq!(first.author.as_ref().unwrap().login, "sean");
        assert!(first.blocked_by.is_empty());
        assert_eq!(first.sub_issue_count, 0);
        assert!(page.items[1].author.is_none());
    }

    #[test]
    fn parse_prs_page_lifts_the_head_commit_id_and_rollup() {
        let json = serde_json::json!({
            "data": { "repository": { "pullRequests": {
                "pageInfo": { "endCursor": null, "hasNextPage": false },
                "nodes": [{
                    "number": 276, "title": "Validation problems", "state": "MERGED",
                    "isDraft": false, "headRefName": "ticket-257", "baseRefName": "master",
                    "url": "https://github.com/o/r/pull/276", "mergeable": "UNKNOWN", "updatedAt": "2026-12-10T14:00:00Z",
                    "author": { "login": "app/dependabot" },
                    "labels": { "nodes": [] },
                    "commits": { "nodes": [{ "commit": { "oid": "11f6062bfea681808eadbeaf236798a50070f0ac", "statusCheckRollup": { "state": "SUCCESS" } } }] }
                }, {
                    "number": 277, "title": "No checks", "state": "OPEN",
                    "isDraft": true, "headRefName": "x", "baseRefName": "master",
                    "url": "", "mergeable": "CONFLICTING", "author": { "login": "sean" },
                    "labels": { "nodes": [] },
                    "commits": { "nodes": [{ "commit": { "statusCheckRollup": null } }] }
                }]
            }}}
        });
        let page = parse_prs_page(&json).unwrap();
        assert!(!page.has_next_page);
        assert_eq!(page.end_cursor, None);
        let pr = &page.items[0];
        assert_eq!(pr.head_ref_name, "ticket-257");
        assert_eq!(pr.status_check_rollup.as_ref().unwrap()["state"], "SUCCESS");
        assert_eq!(pr.head_ref_oid, "11f6062bfea681808eadbeaf236798a50070f0ac");
        assert_eq!(pr.updated_at, "2026-12-10T14:00:00Z");
        let query = build_prs_page_query(None);
        assert!(query.contains("commit { oid statusCheckRollup { state } }"));
        assert!(query.contains(" updatedAt "));
        assert!(pr.author.as_ref().unwrap().name.is_none());
        assert!(page.items[1].status_check_rollup.is_none());
        assert!(page.items[1].is_draft);
        assert_eq!(page.items[1].mergeable.as_deref(), Some("CONFLICTING"));
    }

    #[test]
    fn parse_prs_page_lists_the_tickets_each_pull_request_closes_in_its_own_repository() {
        let json = serde_json::json!({
            "data": { "repository": { "pullRequests": {
                "pageInfo": { "endCursor": null, "hasNextPage": false },
                "nodes": [{
                    "number": 659, "title": "Terminal link", "state": "OPEN",
                    "isDraft": false, "headRefName": "ticket-637", "baseRefName": "master",
                    "url": "", "mergeable": "MERGEABLE", "author": { "login": "sean" },
                    "labels": { "nodes": [] },
                    "repository": { "nameWithOwner": "o/r" },
                    "closingIssuesReferences": { "nodes": [
                        { "number": 637, "repository": { "nameWithOwner": "o/r" } },
                        { "number": 5, "repository": { "nameWithOwner": "other/repo" } },
                        { "number": 640, "repository": { "nameWithOwner": "O/R" } }
                    ]},
                    "commits": { "nodes": [{ "commit": { "statusCheckRollup": null } }] }
                }]
            }}}
        });
        let page = parse_prs_page(&json).unwrap();
        assert_eq!(page.items[0].closing_issues, vec![637, 640]);
        assert!(build_prs_page_query(None).contains("closingIssuesReferences(first: 20)"));
    }

    #[test]
    fn parse_page_reports_graphql_errors() {
        let json = serde_json::json!({
            "data": { "repository": null },
            "errors": [{ "message": "Could not resolve to a Repository" }]
        });
        let err = parse_issues_page(&json).unwrap_err();
        assert!(err.contains("Could not resolve"));
    }

    #[test]
    fn pagination_after_cursor_is_bound_as_raw_graphql_field() {
        for hostile in ["--hostname=evil.example", "-X", "@secret.txt", "{owner}", "a\nb"] {
            let args = build_page_query_args("query{}", 50, Some(hostile), None);
            let pair: Vec<&str> = args
                .windows(2)
                .find(|w| w[1].starts_with("after="))
                .expect("after= field must be present")
                .iter()
                .map(String::as_str)
                .collect();
            assert_eq!(pair[0], "-f", "after cursor must use -f (raw field), not -F");
            assert_eq!(pair[1], format!("after={hostile}"));
            assert!(
                !args.iter().any(|a| a == hostile),
                "cursor {hostile:?} must never appear as a standalone CLI argument"
            );
        }
    }
}
