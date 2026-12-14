//! Which entries of a listed folder git ignores (#1312), so the Files section can dim them.

use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

/// How long one ignore check may take before it is killed and the page shows nothing ignored.
const CHECK_PATIENCE: Duration = Duration::from_secs(10);

/// The `paths`, relative to `root` with `/` between parts, that git ignores, found with one
/// `git check-ignore --stdin -z` run in `root`, so nested `.gitignore` files, `.git/info/exclude`
/// and the global excludes file all apply. A tracked file is never reported, as git doesn't ignore
/// it. Empty when `paths` is empty, when `root` isn't in a git repository, and when git can't be
/// run or doesn't finish in time: a listing never fails for want of ignore status.
pub fn ignored_by_git(root: &Path, paths: &[String]) -> HashSet<String> {
    if paths.is_empty() {
        return HashSet::new();
    }
    let mut input = Vec::new();
    for path in paths {
        input.extend_from_slice(path.as_bytes());
        input.push(0);
    }
    let mut cmd = crate::slices::git::op_runner::headless_git();
    cmd.current_dir(root).env("GIT_OPTIONAL_LOCKS", "0").args(["check-ignore", "--stdin", "-z"]);
    let Ok(out) = crate::spawn::output_within(&mut cmd, CHECK_PATIENCE, Some(input)) else {
        return HashSet::new();
    };
    // 0: some paths are ignored; 1: none are; anything else, such as 128 outside a repository, is a failure.
    if out.status.code() != Some(0) {
        return HashSet::new();
    }
    out.stdout
        .split(|&b| b == 0)
        .filter(|path| !path.is_empty())
        .map(|path| String::from_utf8_lossy(path).into_owned())
        .collect()
}
