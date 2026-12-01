//! The working-tree check: a snapshot of a room's git working tree, taken when the room starts,
//! which the room manager compares the tree against after every phase. The room manager takes the
//! check as a parameter; Quay passes `GitTreeCheck`.
//!
//! A snapshot counts tracked files changed in the working tree or the index, and untracked files
//! that are not ignored, since a seat creating a file is a write. Ignored files, such as build
//! output, never count. It also keeps the commit HEAD names, so a commit, checkout or reset that
//! leaves the tree clean is a change too, and a hash of each file in the repository's hooks folder
//! and of the repository's config, which git keeps outside the working tree: a seat that got past
//! its CLI's read-only mode could change them to run code later.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// What the check saw of a folder's git working tree.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeSnapshot {
    /// Each path in the folder that differs from HEAD or is untracked and not ignored, relative to
    /// the folder with `/` separators, and a fingerprint of its state: git's status record for it
    /// and the hash of its content in the working tree. Each file in the repository's hooks folder
    /// is here too, as `(git hooks)/` and its name, and the repository's config as `(git config)`,
    /// each with the hash of its content.
    #[serde(default)]
    pub fingerprints: BTreeMap<String, String>,
    /// The commit HEAD named, or none in a repository with no commit yet.
    #[serde(default)]
    pub head: Option<String>,
}

/// What changed in a folder's working tree between two snapshots.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TreeDiff {
    /// HEAD names another commit: a commit, a checkout or a reset, which can leave the tree clean.
    pub head_moved: bool,
    /// Each path that appeared, went, or changed its content or its status, in path order.
    pub paths: Vec<String>,
}

impl TreeSnapshot {
    /// What changed between `before` and this snapshot. A `before` saved by a Quay that didn't read
    /// the repository's hooks and config has no record of them, so they are compared only when it
    /// has: a snapshot of a repository always holds its config.
    pub fn changes_since(&self, before: &TreeSnapshot) -> TreeDiff {
        let paths: std::collections::BTreeSet<&String> =
            self.fingerprints.keys().chain(before.fingerprints.keys()).collect();
        let compares_repository = before.fingerprints.contains_key(CONFIG_NAME);
        TreeDiff {
            head_moved: self.head != before.head,
            paths: paths
                .into_iter()
                .filter(|path| compares_repository || !is_repository_file(path))
                .filter(|path| self.fingerprints.get(*path) != before.fingerprints.get(*path))
                .cloned()
                .collect(),
        }
    }
}

pub trait WorkingTreeCheck: Send + Sync {
    /// The folder's working tree now, or why it couldn't be read.
    fn snapshot(&self, folder: &Path) -> Result<TreeSnapshot, String>;
}

/// The real check: it reads the folder's tree with the system git.
pub struct GitTreeCheck;

/// How long one git command of the check may take before it is killed.
const GIT_PATIENCE: Duration = Duration::from_secs(30);

/// The most files whose content a snapshot hashes. Past it a file's fingerprint is its status
/// record alone, so a change to its content that leaves its status as it was goes unseen.
const MAX_HASHED_FILES: usize = 5_000;

impl WorkingTreeCheck for GitTreeCheck {
    fn snapshot(&self, folder: &Path) -> Result<TreeSnapshot, String> {
        let not_checked = |e: String| format!("Quay couldn't check the git working tree of {}: {e}", folder.display());
        let prefix = git(folder, &["rev-parse", "--show-prefix"], None).map_err(not_checked)?;
        let prefix = prefix.trim_end_matches(['\r', '\n']).to_string();
        let status = git(
            folder,
            &[
                "--no-optional-locks",
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--no-renames",
                "--untracked-files=all",
                "--ignore-submodules=none",
                "--",
                ".",
            ],
            None,
        )
        .map_err(not_checked)?;
        let (head, records) = parse_status(&status, &prefix);
        // A path with a line break can't go through --stdin-paths, so its record stands alone
        let hashed: Vec<&String> = records
            .keys()
            .filter(|path| !path.contains(['\n', '\r']) && folder.join(path).is_file())
            .take(MAX_HASHED_FILES)
            .collect();
        let mut hashes: BTreeMap<&String, String> = BTreeMap::new();
        if !hashed.is_empty() {
            // git reads the paths from the repository's root, so each is given whole
            let input: String = hashed.iter().map(|path| format!("{}\n", folder.join(path).display())).collect();
            let printed = git(folder, &["hash-object", "--no-filters", "--stdin-paths"], Some(input.into_bytes()))
                .map_err(not_checked)?;
            let lines: Vec<&str> = printed.lines().collect();
            if lines.len() != hashed.len() {
                return Err(not_checked("git hashed a different number of files than it was given".to_string()));
            }
            hashes.extend(hashed.iter().copied().zip(lines.into_iter().map(str::to_string)));
        }
        let mut fingerprints: BTreeMap<String, String> = records
            .iter()
            .map(|(path, record)| {
                let content = hashes.get(path).map(String::as_str).unwrap_or("-");
                (path.clone(), format!("{record} {content}"))
            })
            .collect();
        fingerprints.extend(repository_files(folder).map_err(not_checked)?);
        Ok(TreeSnapshot { fingerprints, head })
    }
}

/// The name a tree change gives the repository's config, and what each hook's name starts with.
const CONFIG_NAME: &str = "(git config)";
const HOOKS_PREFIX: &str = "(git hooks)/";

/// Whether `name` is a file git keeps outside the working tree that the snapshot records: a hook
/// or the config.
fn is_repository_file(name: &str) -> bool {
    name == CONFIG_NAME || name.starts_with(HOOKS_PREFIX)
}

/// The most hook files a snapshot hashes. Past it a hook is named with no hash, so a change to
/// its content goes unseen.
const MAX_HOOK_FILES: usize = 200;

/// The files git keeps outside the working tree that a seat could change to run code later, each
/// by the name a tree change gives it, with the hash of its content: every file in the
/// repository's hooks folder (`core.hooksPath` when it is set) and the repository's config.
fn repository_files(folder: &Path) -> Result<Vec<(String, String)>, String> {
    let git_path = |name: &str| -> Result<PathBuf, String> {
        let printed = git(folder, &["rev-parse", "--path-format=absolute", "--git-path", name], None)?;
        Ok(PathBuf::from(printed.trim_end_matches(['\r', '\n'])))
    };
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    let hooks = git_path("hooks")?;
    if let Ok(entries) = std::fs::read_dir(&hooks) {
        let mut hook_files: Vec<(String, PathBuf)> = entries
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().is_ok_and(|t| t.is_file()))
            .filter_map(|entry| Some((format!("{HOOKS_PREFIX}{}", entry.file_name().to_str()?), entry.path())))
            .collect();
        hook_files.sort();
        files.extend(hook_files);
    }
    let config = git_path("config")?;
    if config.is_file() {
        files.push((CONFIG_NAME.to_string(), config));
    }
    let (hashed, named): (Vec<_>, Vec<_>) = files
        .into_iter()
        .enumerate()
        .partition(|(at, (_, path))| *at < MAX_HOOK_FILES && !path.to_string_lossy().contains(['\n', '\r']));
    let mut out: Vec<(String, String)> = named.into_iter().map(|(_, (name, _))| (name, "-".to_string())).collect();
    if hashed.is_empty() {
        return Ok(out);
    }
    let input: String = hashed.iter().map(|(_, (_, path))| format!("{}\n", path.display())).collect();
    let printed = git(folder, &["hash-object", "--no-filters", "--stdin-paths"], Some(input.into_bytes()))?;
    let lines: Vec<&str> = printed.lines().collect();
    if lines.len() != hashed.len() {
        return Err("git hashed a different number of files than it was given".to_string());
    }
    out.extend(hashed.into_iter().zip(lines).map(|((_, (name, _)), hash)| (name, hash.to_string())));
    Ok(out)
}

/// Reads `git status --porcelain=v2 -z --branch` run in a folder `prefix` below the repository's
/// root: the commit HEAD names, and each path's status record without its path, by the path
/// relative to the folder.
fn parse_status(printed: &str, prefix: &str) -> (Option<String>, BTreeMap<String, String>) {
    let mut head = None;
    let mut records = BTreeMap::new();
    for record in printed.split('\0').filter(|r| !r.is_empty()) {
        if let Some(oid) = record.strip_prefix("# branch.oid ") {
            head = (oid != "(initial)").then(|| oid.to_string());
            continue;
        }
        // The fields before the path: `1 XY sub mH mI mW hH hI`, `u XY sub m1 m2 m3 mW h1 h2 h3`, `?`
        let fields = match record.as_bytes().first() {
            Some(b'1') => 8,
            Some(b'u') => 10,
            Some(b'?') => 1,
            _ => continue,
        };
        let mut parts = record.splitn(fields + 1, ' ');
        let meta: Vec<&str> = parts.by_ref().take(fields).collect();
        let Some(path) = parts.next() else { continue };
        let path = path.strip_prefix(prefix).unwrap_or(path);
        records.insert(path.to_string(), meta.join(" "));
    }
    (head, records)
}

/// Runs git with `args` in `folder`, with `input` on its standard input, and returns what it
/// printed, or why it failed. It is killed after `GIT_PATIENCE`.
fn git(folder: &Path, args: &[&str], input: Option<Vec<u8>>) -> Result<String, String> {
    use crate::spawn::RunError;
    let mut cmd: Command = crate::slices::git::op_runner::headless_git();
    cmd.current_dir(folder).env("GIT_LITERAL_PATHSPECS", "1").env("LC_ALL", "C").args(args);
    let out = crate::spawn::output_within(&mut cmd, GIT_PATIENCE, input).map_err(|e| match e {
        RunError::Start(e) => format!("git couldn't be started: {e}"),
        RunError::TimedOut => format!("git {} took more than {} s", args.join(" "), GIT_PATIENCE.as_secs()),
        RunError::Wait(e) => format!("git couldn't be waited for: {e}"),
    })?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() { format!("git {} failed", args.join(" ")) } else { stderr });
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(test)]
#[path = "tree_check_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "tree_check_hooks_tests.rs"]
pub(crate) mod hooks_tests;
