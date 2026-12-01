//! The working-tree check: a snapshot of a room's git working tree, taken when the room starts,
//! which the room manager compares the tree against after every phase. The room manager takes the
//! check as a parameter; Quay passes `GitTreeCheck`.
//!
//! A snapshot counts tracked files changed in the working tree or the index, and untracked files
//! that are not ignored, since a seat creating a file is a write. Ignored files, such as build
//! output, never count. It also keeps the commit HEAD names, so a commit, checkout or reset that
//! leaves the tree clean is a change too.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// What the check saw of a folder's git working tree.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeSnapshot {
    /// Each path in the folder that differs from HEAD or is untracked and not ignored, relative to
    /// the folder with `/` separators, and a fingerprint of its state: git's status record for it
    /// and the hash of its content in the working tree.
    #[serde(default)]
    pub fingerprints: BTreeMap<String, String>,
    /// The commit HEAD named, or none in a repository with no commit yet.
    #[serde(default)]
    pub head: Option<String>,
}

/// What a list of changes says, first, when the folder's HEAD moved since the snapshot.
pub const HEAD_MOVED: &str = "(HEAD moved: a commit, a checkout or a reset)";

impl TreeSnapshot {
    /// What changed between `before` and this snapshot: `HEAD_MOVED` when HEAD moved, then each
    /// path that appeared, went, or changed its content or its status, in path order.
    pub fn changes_since(&self, before: &TreeSnapshot) -> Vec<String> {
        let mut changes = Vec::new();
        if self.head != before.head {
            changes.push(HEAD_MOVED.to_string());
        }
        let paths: std::collections::BTreeSet<&String> =
            self.fingerprints.keys().chain(before.fingerprints.keys()).collect();
        changes.extend(
            paths.into_iter().filter(|path| self.fingerprints.get(*path) != before.fingerprints.get(*path)).cloned(),
        );
        changes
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
        let fingerprints = records
            .iter()
            .map(|(path, record)| {
                let content = hashes.get(path).map(String::as_str).unwrap_or("-");
                (path.clone(), format!("{record} {content}"))
            })
            .collect();
        Ok(TreeSnapshot { fingerprints, head })
    }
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
    let mut cmd: Command = crate::slices::git::op_runner::headless_git();
    cmd.current_dir(folder)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("LC_ALL", "C")
        .args(args)
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut tree = crate::spawn::spawn_tree(&mut cmd).map_err(|e| format!("git couldn't be started: {e}"))?;
    if let (Some(input), Some(mut stdin)) = (input, tree.child().stdin.take()) {
        std::thread::spawn(move || {
            let _ = stdin.write_all(&input);
        });
    }
    let pump = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut buf);
            }
            buf
        })
    };
    let stdout = pump(tree.child().stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let stderr = pump(tree.child().stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let started = Instant::now();
    let status = loop {
        match tree.child().try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < GIT_PATIENCE => std::thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                tree.kill();
                return Err(format!("git {} took more than {} s", args.join(" "), GIT_PATIENCE.as_secs()));
            }
            Err(e) => {
                tree.kill();
                return Err(format!("git couldn't be waited for: {e}"));
            }
        }
    };
    let stdout = String::from_utf8_lossy(&stdout.join().unwrap_or_default()).into_owned();
    let stderr = String::from_utf8_lossy(&stderr.join().unwrap_or_default()).trim().to_string();
    if !status.success() {
        return Err(if stderr.is_empty() { format!("git {} failed", args.join(" ")) } else { stderr });
    }
    Ok(stdout)
}

#[cfg(test)]
#[path = "tree_check_tests.rs"]
mod tests;
