//! The git steps an action card's send takes before it creates a worktree (#1109): the default
//! branch, whether a branch name is free, and a fetch of the default branch from `origin`.
//!
//! A branch name is checked with `git check-ref-format --branch` before git sees it anywhere else,
//! and the fetch names its refspec in full after `--`, so a name can never be read as an option.

use std::path::Path;
use std::time::Duration;

use serde::Serialize;

use super::checkout::check_branch_name;
use super::commands::parse_worktree_porcelain;
use super::commit::{read_git, read_git_line};
use super::error::GitError;
use super::op_runner::headless_git;

/// The remote an action card fetches from and branches from.
const ORIGIN: &str = "origin";

/// The default branch when `origin/HEAD` names none.
const FALLBACK_DEFAULT: &str = "master";

/// How long the fetch may take before it is stopped and counts as failed.
const FETCH_TIMEOUT: Duration = Duration::from_secs(120);

/// How a branch name stands in a repository, as the frontend receives it: `"free"`, `"taken"` or `"invalid"`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BranchUse {
    /// No local branch has the name and no worktree has it checked out.
    Free,
    /// A local branch has the name, or a worktree has it checked out.
    Taken,
    /// Git would refuse the name as a branch name.
    Invalid,
}

/// The default branch of `repo`'s `origin`, as `refs/remotes/origin/HEAD` records it, else `master`.
pub fn default_branch(repo: &Path) -> Result<String, GitError> {
    let head = format!("refs/remotes/{ORIGIN}/HEAD");
    let prefix = format!("refs/remotes/{ORIGIN}/");
    let target = read_git_line(repo, &["symbolic-ref", "--quiet", &head])?;
    Ok(target
        .and_then(|t| t.strip_prefix(&prefix).map(str::to_string))
        .filter(|b| !b.is_empty())
        .unwrap_or_else(|| FALLBACK_DEFAULT.to_string()))
}

/// How `name` stands in `repo`: invalid when git would refuse it as a branch name, taken when a
/// local branch has it or a worktree has it checked out, else free.
pub fn branch_use(repo: &Path, name: &str) -> Result<BranchUse, GitError> {
    match check_branch_name(repo, name) {
        Ok(()) => {}
        Err(GitError::InvalidRefName { .. }) => return Ok(BranchUse::Invalid),
        Err(other) => return Err(other),
    }
    let full = format!("refs/heads/{name}");
    if read_git(repo, &["show-ref", "--verify", "--quiet", &full])?.is_some() {
        return Ok(BranchUse::Taken);
    }
    let listed = read_git(repo, &["worktree", "list", "--porcelain"])?.ok_or_else(|| GitError::Other { stderr: "git worktree list failed".into() })?;
    let in_worktree = parse_worktree_porcelain(&String::from_utf8_lossy(&listed)).iter().any(|w| w.branch == name);
    Ok(if in_worktree { BranchUse::Taken } else { BranchUse::Free })
}

/// Fetches the branch `name` from `origin` into `refs/remotes/origin/<name>`, without prompting for
/// credentials, stopping it after `FETCH_TIMEOUT`. Refuses a name git would refuse as a branch name.
pub fn fetch_branch(repo: &Path, name: &str) -> Result<(), GitError> {
    check_branch_name(repo, name)?;
    let refspec = format!("+refs/heads/{name}:refs/remotes/{ORIGIN}/{name}");
    let mut cmd = headless_git();
    cmd.current_dir(repo).env("LC_ALL", "C").args(["fetch", "--quiet", "--no-tags", "--", ORIGIN, &refspec]);
    let finished = crate::spawn::output_within(&mut cmd, FETCH_TIMEOUT, None).map_err(|e| GitError::Other {
        stderr: match e {
            crate::spawn::RunError::TimedOut => format!("git fetch took longer than {} s and was stopped", FETCH_TIMEOUT.as_secs()),
            crate::spawn::RunError::Start(e) | crate::spawn::RunError::Wait(e) => format!("could not run git fetch: {e}"),
        },
    })?;
    if finished.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&finished.stderr).trim().to_string();
    Err(GitError::Other { stderr: if stderr.is_empty() { "git fetch failed and printed nothing".into() } else { stderr } })
}

/// The default branch of the repository at `repo_path`. See [`default_branch`].
#[tauri::command]
pub async fn git_default_branch(repo_path: String) -> Result<String, GitError> {
    blocking("read the default branch", move || default_branch(Path::new(&repo_path))).await
}

/// How `branch` stands in the repository at `repo_path`. See [`branch_use`].
#[tauri::command]
pub async fn git_branch_use(repo_path: String, branch: String) -> Result<BranchUse, GitError> {
    blocking("check the branch", move || branch_use(Path::new(&repo_path), &branch)).await
}

/// Fetches `branch` from `origin` in the repository at `repo_path`. See [`fetch_branch`].
#[tauri::command]
pub async fn git_fetch_branch(repo_path: String, branch: String) -> Result<(), GitError> {
    blocking("fetch the branch", move || fetch_branch(Path::new(&repo_path), &branch)).await
}

/// Runs `run` off the async runtime, since each step waits on git.
async fn blocking<T: Send + 'static>(what: &'static str, run: impl FnOnce() -> Result<T, GitError> + Send + 'static) -> Result<T, GitError> {
    tokio::task::spawn_blocking(run).await.map_err(|e| GitError::Other { stderr: format!("could not {what}: {e}") })?
}
