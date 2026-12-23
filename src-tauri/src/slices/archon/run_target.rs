//! Where an Archon run started from a folder works, in the terms Archon 0.20.2's `workflow run`
//! takes: the registered Archon project, by id, whose checkout is the main checkout of the folder's
//! repository, and whether the run works in that checkout or in a worktree Archon cuts for it.
//!
//! Archon no longer runs in a folder Quay names: an in-place run works in the project's registered
//! checkout, and `--branch` refuses a branch another worktree holds, so a launch from one of
//! Quay's worktrees has nowhere to run and is refused with a reason.

use std::path::{Path, PathBuf};
use std::time::Duration;

/// How long `git rev-parse` and `archon project list` each get before they are stopped.
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(20);

/// Where a run works.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunPlace {
    /// A worktree Archon cuts for the run.
    OwnWorktree,
    /// The project's registered checkout, with no worktree: `--no-worktree`.
    ProjectCheckout,
}

/// The Archon project a run starts in, by id, and where in it the run works.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunTarget {
    pub project: String,
    pub place: RunPlace,
}

impl RunTarget {
    /// The `workflow run` flags that say where the run works: `--project=<id>`, then
    /// `--no-worktree` for a run in the project's checkout.
    pub fn args(&self) -> Vec<String> {
        let mut args = vec![format!("--project={}", self.project)];
        if self.place == RunPlace::ProjectCheckout {
            args.push("--no-worktree".to_string());
        }
        args
    }
}

/// A project `archon project list --json` lists: its id and its checkout's path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegisteredProject {
    pub id: String,
    pub path: String,
}

/// The checkouts a launch folder is in: the checkout holding it, and its repository's main
/// checkout, which is the same folder unless the folder is in a linked worktree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchFolder {
    pub checkout: PathBuf,
    pub main_checkout: PathBuf,
}

/// Lowercased, forward-slash form with no trailing slash, for comparing paths Archon and git
/// print in either separator.
fn path_key(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// The target of a run started from `folder`: the project registered at its main checkout, in
/// that checkout when `in_place`, else in a worktree Archon cuts. Refused, with a reason the pane
/// can show, when no project is registered there, or when `in_place` names a linked worktree.
pub fn run_target(projects: &[RegisteredProject], folder: &LaunchFolder, in_place: bool) -> Result<RunTarget, String> {
    let main = path_key(&folder.main_checkout);
    let project = projects.iter().find(|p| path_key(Path::new(&p.path)) == main).ok_or_else(|| {
        format!(
            "Archon has no project for {}, so it can't start a run there. Add it with `archon project add --path \"{}\"`.",
            folder.main_checkout.display(),
            folder.main_checkout.display()
        )
    })?;
    let place = if !in_place {
        RunPlace::OwnWorktree
    } else if path_key(&folder.checkout) == main {
        RunPlace::ProjectCheckout
    } else {
        return Err(format!(
            "Archon can't run in the worktree {}: since Archon 0.20.2 a run works only in the project's own folder, {}, or in a worktree Archon makes. Start it from the project's own folder instead.",
            folder.checkout.display(),
            folder.main_checkout.display()
        ));
    };
    Ok(RunTarget { project: project.id.clone(), place })
}

/// The projects in `archon project list --json`'s output, `{ "projects": [{ "id", "path", ... }] }`.
pub fn parse_projects(json: &[u8]) -> Result<Vec<RegisteredProject>, String> {
    let value: serde_json::Value =
        serde_json::from_slice(json).map_err(|e| format!("Archon's project list isn't JSON: {e}"))?;
    let list = value["projects"]
        .as_array()
        .ok_or_else(|| "Archon's project list has no projects array".to_string())?;
    Ok(list
        .iter()
        .filter_map(|p| {
            let id = p["id"].as_str().filter(|s| !s.is_empty())?;
            let path = p["path"].as_str().filter(|s| !s.is_empty())?;
            Some(RegisteredProject { id: id.to_string(), path: path.to_string() })
        })
        .collect())
}

/// The checkout holding `folder` and its repository's main checkout, from git. A repository
/// whose shared git directory is not a checkout's `.git` folder counts as its own main checkout.
fn launch_folder(folder: &Path) -> Result<LaunchFolder, String> {
    let mut cmd = crate::spawn::hidden_command("git");
    cmd.arg("-C")
        .arg(folder)
        .args(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
    let out = finished(&mut cmd, "git rev-parse")?;
    if !out.status.success() {
        return Err(format!("{} is not in a git repository, so Archon can't start a run there.", folder.display()));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    let (Some(checkout), Some(common)) = (lines.next(), lines.next()) else {
        return Err(format!("git didn't say which checkout {} is in.", folder.display()));
    };
    let checkout = PathBuf::from(checkout);
    let common = Path::new(common);
    let main_checkout = match (common.file_name(), common.parent()) {
        (Some(name), Some(parent)) if name == ".git" => parent.to_path_buf(),
        _ => checkout.clone(),
    };
    Ok(LaunchFolder { checkout, main_checkout })
}

/// The projects `archon` lists.
fn registered_projects(archon: &Path) -> Result<Vec<RegisteredProject>, String> {
    let mut cmd = crate::spawn::hidden_command(archon);
    cmd.args(["project", "list", "--json"]);
    let out = finished(&mut cmd, "archon project list")?;
    if !out.status.success() {
        return Err(format!(
            "archon project list failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    parse_projects(&out.stdout)
}

/// `cmd` run to its end within `LOOKUP_TIMEOUT`, or why it wasn't.
fn finished(cmd: &mut std::process::Command, what: &str) -> Result<crate::spawn::Finished, String> {
    crate::spawn::output_within(cmd, LOOKUP_TIMEOUT, None).map_err(|e| match e {
        crate::spawn::RunError::Start(e) => format!("Couldn't run {what}: {e}"),
        crate::spawn::RunError::TimedOut => format!("{what} didn't finish within {} seconds", LOOKUP_TIMEOUT.as_secs()),
        crate::spawn::RunError::Wait(e) => format!("Couldn't finish {what}: {e}"),
    })
}

/// The target of a run started from `folder` with the Archon at `archon`: `run_target` over what
/// git says of the folder and what Archon lists.
pub fn resolve_run_target(archon: &Path, folder: &Path, in_place: bool) -> Result<RunTarget, String> {
    let folder = launch_folder(folder)?;
    run_target(&registered_projects(archon)?, &folder, in_place)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(id: &str, path: &str) -> RegisteredProject {
        RegisteredProject { id: id.to_string(), path: path.to_string() }
    }

    fn folder(checkout: &str, main: &str) -> LaunchFolder {
        LaunchFolder { checkout: PathBuf::from(checkout), main_checkout: PathBuf::from(main) }
    }

    fn projects() -> Vec<RegisteredProject> {
        vec![project("sdk-id", "E:\\Projects\\AI-WS-SDK"), project("quay-id", "E:/Projects/Quay2")]
    }

    #[test]
    fn a_run_from_the_main_checkout_starts_in_the_project_registered_there_whatever_its_separators_or_case() {
        let target = run_target(&projects(), &folder("e:\\projects\\quay2\\", "E:\\Projects\\Quay2"), false).unwrap();
        assert_eq!(target, RunTarget { project: "quay-id".to_string(), place: RunPlace::OwnWorktree });
        assert_eq!(target.args(), ["--project=quay-id"]);
    }

    #[test]
    fn an_in_place_run_from_the_main_checkout_works_in_the_project_checkout() {
        let target = run_target(&projects(), &folder("E:/Projects/Quay2", "E:/Projects/Quay2"), true).unwrap();
        assert_eq!(target.place, RunPlace::ProjectCheckout);
        assert_eq!(target.args(), ["--project=quay-id", "--no-worktree"]);
    }

    #[test]
    fn a_run_from_a_linked_worktree_that_archon_may_cut_its_own_starts_in_the_main_checkouts_project() {
        let target = run_target(&projects(), &folder("E:/Projects/Quay2/.wt/fix", "E:/Projects/Quay2"), false).unwrap();
        assert_eq!(target, RunTarget { project: "quay-id".to_string(), place: RunPlace::OwnWorktree });
    }

    #[test]
    fn an_in_place_run_from_a_linked_worktree_is_refused_with_the_folder_to_start_from() {
        let why = run_target(&projects(), &folder("E:/Projects/Quay2/.wt/fix", "E:/Projects/Quay2"), true).unwrap_err();
        assert!(why.contains("E:/Projects/Quay2/.wt/fix"), "{why}");
        assert!(why.contains("Start it from the project's own folder"), "{why}");
    }

    #[test]
    fn a_folder_whose_repository_archon_has_no_project_for_is_refused_with_the_command_that_adds_it() {
        let why = run_target(&projects(), &folder("E:/Projects/Other", "E:/Projects/Other"), false).unwrap_err();
        assert!(why.contains("archon project add --path \"E:/Projects/Other\""), "{why}");
    }

    #[test]
    fn the_project_list_is_read_from_archons_json_skipping_entries_without_an_id_or_path() {
        let json = br#"{ "ok": true, "projects": [
            { "id": "a", "name": "o/a", "kind": "repo", "key": "o/a", "path": "E:\\A", "baseBranch": "main" },
            { "id": "", "path": "E:\\B" },
            { "id": "c" }
        ] }"#;
        assert_eq!(parse_projects(json).unwrap(), [project("a", "E:\\A")]);
        assert!(parse_projects(b"not json").is_err());
        assert!(parse_projects(br#"{ "ok": false }"#).is_err());
    }
}
