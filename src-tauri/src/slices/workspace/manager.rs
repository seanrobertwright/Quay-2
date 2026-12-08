use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use super::folder::parse_project_folder;
use super::models::{ListedProject, Project, ProjectView};
use super::recents::{self, RecentProject};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedWorkspaces {
    pub active_project: Option<String>,
    pub projects: Vec<PersistedProject>,
    /// Each project's stage layout, keyed by project or worktree path. Missing in files
    /// written before per-project view state; a malformed entry is dropped, never the file.
    #[serde(default, deserialize_with = "lenient_views")]
    pub views: HashMap<String, ProjectView>,
    /// Recently opened projects, newest first. Missing in files written before the Open
    /// Project dialog; those are seeded from the project list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recent: Option<Vec<RecentProject>>,
}

/// Reads the `views` map, keeping every entry that parses and dropping any that don't, so a
/// bad view can never stop the project list from loading.
fn lenient_views<'de, D>(deserializer: D) -> Result<HashMap<String, ProjectView>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    let serde_json::Value::Object(entries) = value else {
        return Ok(HashMap::new());
    };
    Ok(entries
        .into_iter()
        .filter_map(|(path, view)| {
            serde_json::from_value::<ProjectView>(view)
                .ok()
                .map(|view| (path, view))
        })
        .collect())
}

/// Normalises a path for comparison: forward slashes, no trailing slash, lower case.
fn normalize_path(path: &str) -> String {
    path.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// Whether `a` and `b` name the same folder, compared as `normalize_path` does.
fn same_folder(a: &str, b: &str) -> bool {
    normalize_path(a) == normalize_path(b)
}

/// Drops the saved views of `removed` and of every worktree under it.
fn prune_views(views: &mut HashMap<String, ProjectView>, removed: &str) {
    let root = normalize_path(removed);
    let prefix = format!("{}/", root);
    views.retain(|path, _| {
        let path = normalize_path(path);
        path != root && !path.starts_with(&prefix)
    });
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedProject {
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub env_vars: Option<HashMap<String, String>>,
    #[serde(default)]
    pub default_flags: Option<String>,
    /// Missing in files written before hidden projects, and left out while false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    /// A hidden project's worktree folders when it was hidden. Missing in files written before
    /// them, and left out while empty.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_worktrees: Vec<String>,
}

/// The directory Quay keeps all its data in: workspaces, terminal sessions, the token
/// ledger and Machina's state. Every path into the user's Quay data goes through here.
///
/// In tests this is a folder of the test process's own under the temp directory, so no
/// test can read or overwrite the user's real data.
pub fn storage_dir() -> PathBuf {
    #[cfg(not(test))]
    let dir = user_storage_dir();
    #[cfg(test)]
    let dir = std::env::temp_dir().join(format!("quay2-test-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// The user's real Quay data folder: `%LOCALAPPDATA%\Quay2`, or `%USERPROFILE%\.quay2`
/// when `LOCALAPPDATA` is unset.
fn user_storage_dir() -> PathBuf {
    match std::env::var("LOCALAPPDATA") {
        Ok(local_app_data) if !local_app_data.trim().is_empty() => {
            Path::new(&local_app_data).join("Quay2")
        }
        _ => {
            let home = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".to_string());
            Path::new(&home).join(".quay2")
        }
    }
}

fn get_storage_path() -> PathBuf {
    storage_dir().join("workspaces.json")
}

/// Where `write_workspaces` puts the new contents before they replace `file`. The name carries
/// this process's id, since two Quay processes can share one data folder.
fn temp_path(file: &Path) -> PathBuf {
    let mut name = file.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}.tmp", std::process::id()));
    file.with_file_name(name)
}

/// Replaces `file` with `persisted`. The new contents go to a temporary file beside it, which is
/// then renamed over it, so a write that fails part-way leaves the old file as it was. The
/// folder is not synced after the rename: Windows, Quay's platform, has no way to do it.
fn write_workspaces(file: &Path, persisted: &PersistedWorkspaces) -> Result<(), String> {
    let json = serde_json::to_string_pretty(persisted)
        .map_err(|e| format!("Couldn't encode your projects: {}", e))?;
    let temp = temp_path(file);
    std::fs::File::create(&temp)
        .and_then(|mut new| {
            new.write_all(json.as_bytes())?;
            new.sync_all()
        })
        .and_then(|_| std::fs::rename(&temp, file))
        .map_err(|e| {
            let _ = std::fs::remove_file(&temp);
            format!("Couldn't save your projects to {}: {}", file.display(), e)
        })
}

/// What a workspaces file holds, or `None` when there is no usable file or it lists no projects.
fn read_workspaces(file: &Path) -> Option<Workspaces> {
    let content = std::fs::read_to_string(file).ok()?;
    let persisted: PersistedWorkspaces = serde_json::from_str(&content).ok()?;
    if persisted.projects.is_empty() {
        return None;
    }
    let projects: Vec<Project> = persisted
        .projects
        .into_iter()
        .map(|p| Project {
            path: p.path,
            name: p.name,
            terminal_ids: Vec::new(),
            last_viewed_terminal: None,
            env_vars: p.env_vars.unwrap_or_default(),
            default_flags: p.default_flags,
            hidden: p.hidden,
            hidden_worktrees: p.hidden_worktrees,
        })
        .collect();
    // Quay never opens a hidden project at launch, even one saved as the active project.
    let active_project = persisted
        .active_project
        .filter(|act| projects.iter().any(|p| &p.path == act && !p.hidden))
        .or_else(|| projects.iter().find(|p| !p.hidden).map(|p| p.path.clone()));
    let recent = persisted.recent.unwrap_or_else(|| {
        recents::seed(
            projects.iter().map(|p| (p.path.as_str(), p.name.as_str())),
            active_project.as_deref(),
        )
    });
    Some(Workspaces { projects, active_project, views: persisted.views, recent })
}

/// A project at `path` with no settings, named after its folder, or `fallback_name` when the
/// path has no folder name.
fn new_project(path: &str, fallback_name: &str) -> Project {
    Project {
        path: path.to_string(),
        name: Path::new(path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(fallback_name)
            .to_string(),
        terminal_ids: Vec::new(),
        last_viewed_terminal: None,
        env_vars: HashMap::new(),
        default_flags: None,
        hidden: false,
        hidden_worktrees: Vec::new(),
    }
}

/// How many of `paths` are one of `folders` or sit inside one, compared as `normalize_path` does.
pub fn count_within(paths: impl IntoIterator<Item = String>, folders: &[String]) -> usize {
    let roots: Vec<String> = folders.iter().map(|f| normalize_path(f)).collect();
    paths
        .into_iter()
        .filter(|path| {
            let path = normalize_path(path);
            roots.iter().any(|root| path == *root || path.starts_with(&format!("{root}/")))
        })
        .count()
}

/// What runs in a project's folders: its running terminals, which have a live PTY session, and its
/// live rooms, which are Running, Paused or At the gate. Either keeps the project from being hidden.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RunningWork {
    pub terminals: usize,
    pub rooms: usize,
}

impl RunningWork {
    /// What runs, in words: "2 running terminals, 1 live Group chat". Empty when nothing does.
    pub fn words(&self) -> String {
        let plural = |n: usize, one: &str, many: &str| format!("{n} {}", if n == 1 { one } else { many });
        let mut parts = Vec::new();
        if self.terminals > 0 {
            parts.push(plural(self.terminals, "running terminal", "running terminals"));
        }
        if self.rooms > 0 {
            parts.push(plural(self.rooms, "live Group chat", "live Group chats"));
        }
        parts.join(", ")
    }
}

/// `projects` in `order`, when `order` names each project's path exactly once.
fn reordered(projects: &[Project], order: &[String]) -> Result<Vec<Project>, String> {
    if order.len() != projects.len() {
        return Err(format!(
            "The new order names {} projects, but there are {}",
            order.len(),
            projects.len()
        ));
    }
    let mut reordered: Vec<Project> = Vec::with_capacity(projects.len());
    for path in order {
        if reordered.iter().any(|p| &p.path == path) {
            return Err(format!("The new order names {} twice", path));
        }
        let project = projects
            .iter()
            .find(|p| &p.path == path)
            .ok_or_else(|| format!("Project not found: {}", path))?;
        reordered.push(project.clone());
    }
    Ok(reordered)
}

/// Everything the workspaces file holds, as the running app has it.
#[derive(Clone, Default)]
struct Workspaces {
    projects: Vec<Project>,
    active_project: Option<String>,
    views: HashMap<String, ProjectView>,
    recent: Vec<RecentProject>,
}

impl Workspaces {
    /// What the workspaces file holds for this state.
    fn persisted(&self) -> PersistedWorkspaces {
        PersistedWorkspaces {
            active_project: self.active_project.clone(),
            projects: self
                .projects
                .iter()
                .map(|p| PersistedProject {
                    path: p.path.clone(),
                    name: p.name.clone(),
                    env_vars: if p.env_vars.is_empty() {
                        None
                    } else {
                        Some(p.env_vars.clone())
                    },
                    default_flags: p.default_flags.clone(),
                    hidden: p.hidden,
                    hidden_worktrees: p.hidden_worktrees.clone(),
                })
                .collect(),
            views: self.views.clone(),
            recent: Some(self.recent.clone()),
        }
    }
}

#[derive(Clone)]
pub struct WorkspaceManager {
    /// One lock for all of it, held across each write to the file, so two writes never overlap.
    state: Arc<Mutex<Workspaces>>,
    /// The workspaces file.
    file: Arc<PathBuf>,
}

impl WorkspaceManager {
    pub fn new() -> Self {
        Self::load(get_storage_path())
    }

    /// A manager for the workspaces file at `file`. With no usable file, it starts with the
    /// current directory as its one project.
    fn load(file: PathBuf) -> Self {
        if let Some(state) = read_workspaces(&file) {
            return Self::holding(state, file);
        }

        let default_path = std::env::current_dir()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|_| "E:\\Projects\\Quay2".to_string());
        let initial_project = new_project(&default_path, "Quay2");
        let state = Workspaces {
            recent: recents::seed(
                [(initial_project.path.as_str(), initial_project.name.as_str())],
                None,
            ),
            projects: vec![initial_project],
            active_project: Some(default_path),
            views: HashMap::new(),
        };
        let manager = Self::holding(state, file);
        // Quay starts without the file; a failed write is in the log.
        let _ = manager.write(&manager.state.lock());
        manager
    }

    fn holding(state: Workspaces, file: PathBuf) -> Self {
        Self { state: Arc::new(Mutex::new(state)), file: Arc::new(file) }
    }

    /// Writes `state` to the workspaces file, and records a failure in the log.
    fn write(&self, state: &Workspaces) -> Result<(), String> {
        write_workspaces(&self.file, &state.persisted()).inspect_err(|e| tracing::error!("{}", e))
    }

    /// Makes a change the user must be able to rely on: it shows in memory only once it is in
    /// the file. On any error, a failed write included, nothing changes. A change that leaves
    /// the file's contents as they are writes nothing, so it cannot fail on the write.
    fn change<T>(
        &self,
        change: impl FnOnce(&mut Workspaces) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut state = self.state.lock();
        let mut next = state.clone();
        let result = change(&mut next)?;
        if serde_json::to_value(next.persisted()).ok() != serde_json::to_value(state.persisted()).ok() {
            self.write(&next)?;
        }
        *state = next;
        Ok(result)
    }

    /// Makes a change that is kept for the session even when it cannot be saved. These happen
    /// often and in the background, so a failed write goes to the log and nowhere else.
    fn change_and_keep(&self, change: impl FnOnce(&mut Workspaces)) {
        let mut state = self.state.lock();
        change(&mut state);
        let _ = self.write(&state);
    }

    pub fn list_projects(&self) -> Vec<Project> {
        self.state.lock().projects.clone()
    }

    /// Every project, each with whether its folder can be used now. The folders are checked after
    /// the state lock is let go, so a slow drive holds up only this listing.
    pub fn listed_projects(&self) -> Vec<ListedProject> {
        ListedProject::checked_all(self.list_projects())
    }

    /// Adds the project at `path` and saves it, or returns the project already there. Does not
    /// check `path`: callers outside this module go through `add_project_folder`.
    fn add_project(&self, path: &str) -> Result<Project, String> {
        self.change(|state| {
            if let Some(existing) = state.projects.iter().find(|p| p.path == path) {
                return Ok(existing.clone());
            }
            let project = new_project(path, path);
            state.projects.push(project.clone());
            Ok(project)
        })
    }

    /// Adds the project at the folder `path` the frontend sent and saves it, or returns the
    /// project already there.
    pub fn add_project_folder(&self, path: &str) -> Result<Project, String> {
        self.add_project(parse_project_folder(path)?)
    }

    /// Removes the project at `path`, with its views, and saves. Returns the projects left.
    pub fn remove_project(&self, path: &str) -> Result<Vec<Project>, String> {
        self.change(|state| {
            state.projects.retain(|p| p.path != path);
            if state.active_project.as_deref() == Some(path) {
                state.active_project = state.projects.first().map(|p| p.path.clone());
            }
            prune_views(&mut state.views, path);
            Ok(state.projects.clone())
        })
    }

    /// Puts the projects in `order`, which must name every project's path once, and saves the
    /// new order.
    pub fn reorder_projects(&self, order: &[String]) -> Result<Vec<Project>, String> {
        self.change(|state| {
            state.projects = reordered(&state.projects, order)?;
            Ok(state.projects.clone())
        })
    }

    /// Hides (`hidden` true) or shows the project at `path`, saves it, and returns every project.
    /// Hiding first asks `probe` what runs in the project's folder and in each of `worktrees`, with
    /// the workspace state locked, and refuses, naming what runs, when anything does. Showing never
    /// asks. A refused or failed change leaves the project as it was.
    pub fn set_project_hidden(
        &self,
        path: &str,
        hidden: bool,
        worktrees: &[String],
        probe: impl FnOnce(&[String]) -> RunningWork,
    ) -> Result<Vec<Project>, String> {
        self.change(|state| {
            let project = state
                .projects
                .iter_mut()
                .find(|p| p.path == path)
                .ok_or_else(|| format!("Project not found: {}", path))?;
            if hidden && !project.hidden {
                let folders: Vec<String> = std::iter::once(path.to_string()).chain(worktrees.iter().cloned()).collect();
                let running = probe(&folders);
                if running != RunningWork::default() {
                    return Err(format!("Can't hide {} while it has {}.", project.name, running.words()));
                }
            }
            if hidden && !project.hidden {
                // Saved so its terminals stay the project's after a restart, while nothing lists them
                project.hidden_worktrees = worktrees.iter().filter(|w| !same_folder(w, &project.path)).cloned().collect();
            } else if !hidden {
                project.hidden_worktrees.clear();
            }
            project.hidden = hidden;
            Ok(state.projects.clone())
        })
    }

    /// Shows every hidden project that owns `folder`, where work just started, and saves it, so a
    /// hidden project never has running work. A project owns `folder` when it is the project's
    /// folder or inside it, or is one of the project's worktrees or inside one: those saved when it
    /// was hidden, or, failing those, the ones `worktrees_of` lists now. Returns whether any project
    /// was shown. With no project
    /// hidden it returns false at once, asking `worktrees_of` nothing, and it writes nothing when
    /// no hidden project owns `folder`.
    pub fn show_for_work(
        &self,
        folder: &str,
        mut worktrees_of: impl FnMut(&str) -> Vec<String>,
    ) -> Result<bool, String> {
        // Git is asked with the state unlocked, so a slow listing holds up nothing else
        let hidden: Vec<(String, Vec<String>)> = self
            .state
            .lock()
            .projects
            .iter()
            .filter(|p| p.hidden)
            .map(|p| (p.path.clone(), p.hidden_worktrees.clone()))
            .collect();
        let within = |folders: &[String]| count_within([folder.to_string()], folders) > 0;
        // The worktrees saved when it was hidden answer first; git only for one made since
        let owners: Vec<String> = hidden
            .into_iter()
            .filter(|(path, saved)| within(std::slice::from_ref(path)) || within(saved) || within(&worktrees_of(path)))
            .map(|(path, _)| path)
            .collect();
        if owners.is_empty() {
            return Ok(false);
        }
        self.change(|state| {
            let mut shown = false;
            for project in state.projects.iter_mut().filter(|p| p.hidden && owners.contains(&p.path)) {
                project.hidden = false;
                project.hidden_worktrees.clear();
                shown = true;
            }
            Ok(shown)
        })
    }

    /// Makes `path` the active project. Opening or switching to a project (not a worktree)
    /// also moves it to the front of the recent-projects list. Does not check `path`: callers
    /// outside this module go through `set_active_project_folder`.
    fn set_active_project(&self, path: &str) {
        self.change_and_keep(|state| {
            state.active_project = Some(path.to_string());
            if let Some(project) = state.projects.iter().find(|p| p.path == path) {
                recents::touch(&mut state.recent, &project.path, &project.name, recents::now_secs());
            }
        });
    }

    /// Makes the folder `path` the frontend sent the active project, as `set_active_project`,
    /// once it is the full path of a folder that exists.
    pub fn set_active_project_folder(&self, path: &str) -> Result<(), String> {
        self.set_active_project(parse_project_folder(path)?);
        Ok(())
    }

    /// Recently opened projects, newest first.
    pub fn list_recent_projects(&self) -> Vec<RecentProject> {
        self.state.lock().recent.clone()
    }

    pub fn get_active_project(&self) -> Option<String> {
        self.state.lock().active_project.clone()
    }

    /// Every saved project view, keyed by project or worktree path.
    pub fn get_project_views(&self) -> HashMap<String, ProjectView> {
        self.state.lock().views.clone()
    }

    /// Saves how `path`'s stage is laid out. Does not check `path`: callers outside this module
    /// go through `save_project_folder_view`.
    fn save_project_view(&self, path: &str, view: ProjectView) {
        self.change_and_keep(|state| {
            state.views.insert(path.to_string(), view);
        });
    }

    /// Saves how the stage of the folder `path` the frontend sent is laid out, as
    /// `save_project_view`, once it is the full path of a folder that exists.
    pub fn save_project_folder_view(&self, path: &str, view: ProjectView) -> Result<(), String> {
        self.save_project_view(parse_project_folder(path)?, view);
        Ok(())
    }

    pub fn associate_terminal(&self, project_path: &str, terminal_id: &str) {
        let mut state = self.state.lock();
        if let Some(proj) = state.projects.iter_mut().find(|p| p.path == project_path) {
            if !proj.terminal_ids.contains(&terminal_id.to_string()) {
                proj.terminal_ids.push(terminal_id.to_string());
            }
            proj.last_viewed_terminal = Some(terminal_id.to_string());
        }
    }

    pub fn update_project_settings(
        &self,
        path: &str,
        env_vars: HashMap<String, String>,
        default_flags: Option<String>,
    ) -> Result<Project, String> {
        self.change(|state| {
            let proj = state
                .projects
                .iter_mut()
                .find(|p| p.path == path)
                .ok_or_else(|| format!("Project not found: {}", path))?;
            proj.env_vars = env_vars;
            proj.default_flags = default_flags;
            Ok(proj.clone())
        })
    }

    pub fn get_project_settings(
        &self,
        path: &str,
    ) -> Option<(HashMap<String, String>, Option<String>)> {
        self.state
            .lock()
            .projects
            .iter()
            .find(|p| p.path == path)
            .map(|p| (p.env_vars.clone(), p.default_flags.clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::slices::workspace::folder::FolderState;

    /// Guard: a test run must never read or write the user's real Quay data (#293).
    #[test]
    fn tests_never_reach_the_users_real_quay_data() {
        let test_dir = storage_dir();
        let real_dirs = [
            user_storage_dir(),
            std::env::var("LOCALAPPDATA").map(|d| Path::new(&d).join("Quay2")).unwrap_or_default(),
            std::env::var("USERPROFILE").map(|d| Path::new(&d).join(".quay2")).unwrap_or_default(),
        ];
        for real in real_dirs.iter().filter(|d| !d.as_os_str().is_empty()) {
            assert!(!test_dir.starts_with(real), "tests store data in {}", test_dir.display());
        }
        assert!(test_dir.starts_with(std::env::temp_dir()), "{}", test_dir.display());

        let data_paths = [
            get_storage_path(),
            crate::slices::pty::manager::get_sessions_dir(),
            crate::slices::sessions::commands::get_ledger_path().unwrap(),
            crate::slices::machina::vault::machina_data_dir(),
            crate::slices::machina::vault::default_vault_root(),
        ];
        for path in data_paths {
            assert!(path.starts_with(&test_dir), "{} is outside {}", path.display(), test_dir.display());
        }
    }

    #[test]
    fn test_persisted_workspaces_serialization() {
        let workspaces = PersistedWorkspaces {
            active_project: Some("C:\\Projects\\TestApp".to_string()),
            projects: vec![
                PersistedProject {
                    path: "C:\\Projects\\TestApp".to_string(),
                    name: "TestApp".to_string(),
                    env_vars: None,
                    default_flags: None,
                    hidden: false,
                    hidden_worktrees: Vec::new(),
                },
                PersistedProject {
                    path: "C:\\Projects\\AnotherApp".to_string(),
                    name: "AnotherApp".to_string(),
                    env_vars: None,
                    default_flags: None,
                    hidden: false,
                    hidden_worktrees: Vec::new(),
                },
            ],
            views: HashMap::new(),
            recent: None,
        };

        let json = serde_json::to_string(&workspaces).unwrap();
        let deserialized: PersistedWorkspaces = serde_json::from_str(&json).unwrap();

        assert_eq!(deserialized.active_project.as_deref(), Some("C:\\Projects\\TestApp"));
        assert_eq!(deserialized.projects.len(), 2);
        assert_eq!(deserialized.projects[0].name, "TestApp");
        assert_eq!(deserialized.projects[1].name, "AnotherApp");
    }

    /// A workspaces file of this test's own, so tests running side by side never share one.
    fn test_file(name: &str) -> PathBuf {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        storage_dir().join(format!("workspaces-{name}-{n}.json"))
    }

    /// A manager saving to `file`, holding projects at `paths`, in that order.
    fn manager_at(file: PathBuf, paths: &[&str]) -> WorkspaceManager {
        let projects = paths.iter().map(|path| new_project(path, path)).collect();
        WorkspaceManager::holding(Workspaces { projects, ..Workspaces::default() }, file)
    }

    /// A manager holding projects at `paths`, in that order.
    fn manager_with(paths: &[&str]) -> WorkspaceManager {
        manager_at(test_file("manager"), paths)
    }

    /// A manager holding projects at `paths` whose every write fails: its file's folder is missing.
    fn manager_that_cannot_save(paths: &[&str]) -> WorkspaceManager {
        manager_at(storage_dir().join("no-such-folder").join("workspaces.json"), paths)
    }

    fn paths(projects: &[Project]) -> Vec<&str> {
        projects.iter().map(|p| p.path.as_str()).collect()
    }

    fn order(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|p| p.to_string()).collect()
    }

    /// The workspaces file at `file`, as saved.
    fn saved_workspaces(file: &Path) -> PersistedWorkspaces {
        serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
    }

    /// The paths of the projects in the workspaces file at `file`.
    fn saved_paths(file: &Path) -> Vec<String> {
        saved_workspaces(file).projects.into_iter().map(|p| p.path).collect()
    }

    #[test]
    fn test_workspace_manager_add_and_remove() {
        let manager = manager_with(&[]);

        manager.add_project("C:\\Test\\Alpha").unwrap();
        manager.add_project("C:\\Test\\Beta").unwrap();
        manager.set_active_project("C:\\Test\\Alpha");

        assert_eq!(manager.list_projects().len(), 2);
        assert_eq!(manager.get_active_project().as_deref(), Some("C:\\Test\\Alpha"));

        // Removing active project should fallback to Beta
        let remaining = manager.remove_project("C:\\Test\\Alpha").unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].path, "C:\\Test\\Beta");
        assert_eq!(manager.get_active_project().as_deref(), Some("C:\\Test\\Beta"));

        // Removing Beta should result in empty list and None active
        let empty = manager.remove_project("C:\\Test\\Beta").unwrap();
        assert_eq!(empty.len(), 0);
        assert_eq!(manager.get_active_project(), None);
    }

    #[test]
    fn test_workspace_manager_update_settings() {
        let manager = manager_with(&["C:\\Test\\Alpha"]);
        let mut envs = HashMap::new();
        envs.insert("ANTHROPIC_API_KEY".to_string(), "sk-test-123".to_string());
        envs.insert("NODE_ENV".to_string(), "development".to_string());

        let res = manager.update_project_settings(
            "C:\\Test\\Alpha",
            envs.clone(),
            Some("--model claude-sonnet-5-5".to_string()),
        );
        assert!(res.is_ok());

        let (retrieved_envs, flags) = manager.get_project_settings("C:\\Test\\Alpha").unwrap();
        assert_eq!(retrieved_envs.get("ANTHROPIC_API_KEY").map(|s| s.as_str()), Some("sk-test-123"));
        assert_eq!(flags.as_deref(), Some("--model claude-sonnet-5-5"));
    }

    #[test]
    fn what_a_manager_saves_is_what_the_next_one_loads() {
        let file = test_file("reload");
        let manager = manager_at(file.clone(), &["C:\\A"]);
        manager.add_project("C:\\B").unwrap();
        manager
            .update_project_settings("C:\\A", HashMap::new(), Some("--verbose".to_string()))
            .unwrap();
        manager.set_active_project("C:\\B");

        let reloaded = WorkspaceManager::load(file);

        assert_eq!(paths(&reloaded.list_projects()), vec!["C:\\A", "C:\\B"]);
        assert_eq!(reloaded.get_active_project().as_deref(), Some("C:\\B"));
        assert_eq!(reloaded.list_projects()[0].default_flags.as_deref(), Some("--verbose"));
    }

    #[test]
    fn adding_a_project_that_cannot_be_saved_is_an_error_and_adds_nothing() {
        let manager = manager_that_cannot_save(&["C:\\A"]);

        let result = manager.add_project("C:\\B");

        assert!(result.is_err());
        assert_eq!(paths(&manager.list_projects()), vec!["C:\\A"]);
    }

    #[test]
    fn a_change_that_changes_nothing_succeeds_even_when_nothing_can_be_saved() {
        let manager = manager_that_cannot_save(&["C:\\A", "C:\\B"]);

        assert_eq!(manager.add_project("C:\\A").map(|p| p.path), Ok("C:\\A".to_string()));
        assert_eq!(manager.remove_project("C:\\X").map(|left| left.len()), Ok(2));
        assert!(manager.reorder_projects(&order(&["C:\\A", "C:\\B"])).is_ok());
    }

    #[test]
    fn removing_a_project_that_cannot_be_saved_is_an_error_and_removes_nothing() {
        let manager = manager_that_cannot_save(&["C:\\A", "C:\\B"]);
        manager.set_active_project("C:\\A");
        manager.save_project_view("C:\\A", ProjectView::default());

        let result = manager.remove_project("C:\\A");

        assert!(result.is_err());
        assert_eq!(paths(&manager.list_projects()), vec!["C:\\A", "C:\\B"]);
        assert_eq!(manager.get_active_project().as_deref(), Some("C:\\A"));
        assert!(manager.get_project_views().contains_key("C:\\A"));
    }

    #[test]
    fn project_settings_that_cannot_be_saved_are_an_error_and_are_not_applied() {
        let manager = manager_that_cannot_save(&["C:\\A"]);
        let env_vars = HashMap::from([("NODE_ENV".to_string(), "development".to_string())]);

        let result = manager.update_project_settings("C:\\A", env_vars, Some("--verbose".to_string()));

        assert!(result.is_err());
        assert_eq!(manager.get_project_settings("C:\\A"), Some((HashMap::new(), None)));
    }

    #[test]
    fn the_active_project_and_a_view_are_kept_for_the_session_when_they_cannot_be_saved() {
        let manager = manager_that_cannot_save(&["C:\\A", "C:\\B"]);

        manager.set_active_project("C:\\B");
        manager.save_project_view("C:\\B", ProjectView::default());

        assert_eq!(manager.get_active_project().as_deref(), Some("C:\\B"));
        assert!(manager.get_project_views().contains_key("C:\\B"));
    }

    #[test]
    fn a_write_that_fails_leaves_the_workspaces_file_as_it_was() {
        let file = test_file("intact");
        let manager = manager_at(file.clone(), &["C:\\A"]);
        manager.add_project("C:\\B").unwrap();
        // A folder where the new contents would go makes the next write fail.
        std::fs::create_dir_all(temp_path(&file)).unwrap();

        let result = manager.add_project("C:\\C");

        assert!(result.is_err());
        assert_eq!(saved_paths(&file), vec!["C:\\A", "C:\\B"]);
    }

    #[test]
    fn reordering_puts_the_projects_in_the_given_order_and_keeps_their_settings() {
        let manager = manager_with(&["C:\\A", "C:\\B", "C:\\C"]);
        manager
            .update_project_settings("C:\\A", HashMap::new(), Some("--verbose".to_string()))
            .unwrap();

        let returned = manager.reorder_projects(&order(&["C:\\C", "C:\\A", "C:\\B"])).unwrap();

        assert_eq!(paths(&returned), vec!["C:\\C", "C:\\A", "C:\\B"]);
        assert_eq!(paths(&manager.list_projects()), vec!["C:\\C", "C:\\A", "C:\\B"]);
        assert_eq!(returned[1].default_flags.as_deref(), Some("--verbose"));
    }

    #[test]
    fn the_project_order_is_written_to_the_workspaces_file() {
        let file = test_file("reorder");
        let manager = manager_at(file.clone(), &["C:\\A", "C:\\B"]);

        manager.reorder_projects(&order(&["C:\\B", "C:\\A"])).unwrap();

        assert_eq!(saved_paths(&file), vec!["C:\\B", "C:\\A"]);
    }

    #[test]
    fn an_order_that_is_not_exactly_the_projects_is_rejected_and_changes_nothing() {
        let manager = manager_with(&["C:\\A", "C:\\B", "C:\\C"]);
        let bad_orders: [(&str, &[&str]); 4] = [
            ("an unknown path", &["C:\\A", "C:\\B", "C:\\X"]),
            ("a missing path", &["C:\\B", "C:\\A"]),
            ("a repeated path", &["C:\\A", "C:\\A", "C:\\B"]),
            ("an extra path", &["C:\\A", "C:\\B", "C:\\C", "C:\\A"]),
        ];
        for (what, bad) in bad_orders {
            assert!(manager.reorder_projects(&order(bad)).is_err(), "{what} was accepted");
            assert_eq!(paths(&manager.list_projects()), vec!["C:\\A", "C:\\B", "C:\\C"], "{what}");
        }
    }

    #[test]
    fn a_reorder_that_cannot_be_saved_is_an_error_and_changes_nothing() {
        let manager = manager_that_cannot_save(&["C:\\A", "C:\\B"]);

        let result = manager.reorder_projects(&order(&["C:\\B", "C:\\A"]));

        assert!(result.is_err());
        assert_eq!(paths(&manager.list_projects()), vec!["C:\\A", "C:\\B"]);
    }

    /// A probe that finds nothing running anywhere.
    fn nothing_runs(_: &[String]) -> RunningWork {
        RunningWork::default()
    }

    /// A probe that finds `work` only when it is asked about `folder`.
    fn runs_in(folder: &'static str, work: RunningWork) -> impl Fn(&[String]) -> RunningWork {
        move |folders| if folders.iter().any(|f| f == folder) { work } else { RunningWork::default() }
    }

    fn hidden_paths(projects: &[Project]) -> Vec<&str> {
        projects.iter().filter(|p| p.hidden).map(|p| p.path.as_str()).collect()
    }

    #[test]
    fn hiding_a_project_saves_the_flag_and_keeps_its_views_settings_and_place() {
        let file = test_file("hide");
        let manager = manager_at(file.clone(), &["C:\\A", "C:\\B", "C:\\C"]);
        manager.update_project_settings("C:\\B", HashMap::new(), Some("--verbose".to_string())).unwrap();
        manager.save_project_view("C:\\B", ProjectView::default());

        let returned = manager.set_project_hidden("C:\\B", true, &[], nothing_runs).unwrap();

        assert_eq!(paths(&returned), vec!["C:\\A", "C:\\B", "C:\\C"]);
        assert_eq!(hidden_paths(&returned), vec!["C:\\B"]);
        assert_eq!(returned[1].default_flags.as_deref(), Some("--verbose"));
        assert!(manager.get_project_views().contains_key("C:\\B"));
        let reloaded = WorkspaceManager::load(file);
        assert_eq!(hidden_paths(&reloaded.list_projects()), vec!["C:\\B"]);
    }

    #[test]
    fn the_probe_is_asked_about_the_project_folder_and_each_worktree() {
        let manager = manager_with(&["C:\\A"]);
        let asked = std::cell::RefCell::new(Vec::new());

        manager
            .set_project_hidden("C:\\A", true, &order(&["D:\\wt\\one", "D:\\wt\\two"]), |folders| {
                asked.borrow_mut().extend_from_slice(folders);
                RunningWork::default()
            })
            .unwrap();

        assert_eq!(asked.into_inner(), order(&["C:\\A", "D:\\wt\\one", "D:\\wt\\two"]));
    }

    #[test]
    fn hiding_a_project_with_running_work_is_refused_naming_it_and_nothing_is_written() {
        let cases = [
            ("terminals only", "C:\\A", RunningWork { terminals: 2, rooms: 0 }, "2 running terminals"),
            ("rooms only", "C:\\A", RunningWork { terminals: 0, rooms: 1 }, "1 live Group chat"),
            ("both", "C:\\A", RunningWork { terminals: 1, rooms: 2 }, "1 running terminal, 2 live Group chats"),
            ("work in a worktree", "D:\\wt\\one", RunningWork { terminals: 1, rooms: 0 }, "1 running terminal"),
        ];
        for (what, folder, work, says) in cases {
            let file = test_file("hide-refused");
            let manager = manager_at(file.clone(), &["C:\\A", "C:\\B"]);

            let refusal = manager
                .set_project_hidden("C:\\A", true, &order(&["D:\\wt\\one"]), runs_in(folder, work))
                .expect_err(what);

            assert!(refusal.contains(says), "{what}: {refusal}");
            assert!(hidden_paths(&manager.list_projects()).is_empty(), "{what}");
            assert!(!file.exists(), "{what}: refusing wrote the workspaces file");
        }
    }

    #[test]
    fn hiding_a_project_saves_its_worktree_folders_and_a_reload_keeps_them() {
        let file = test_file("hide-worktrees");
        let manager = manager_at(file.clone(), &["C:\\A", "C:\\B"]);

        let returned = manager
            .set_project_hidden("C:\\A", true, &order(&["C:\\A", "D:\\wt\\one", "D:\\wt\\two"]), nothing_runs)
            .unwrap();

        assert_eq!(returned[0].hidden_worktrees, order(&["D:\\wt\\one", "D:\\wt\\two"]), "the project's own folder is not one");
        assert!(returned[1].hidden_worktrees.is_empty());
        let reloaded = WorkspaceManager::load(file);
        assert_eq!(reloaded.list_projects()[0].hidden_worktrees, order(&["D:\\wt\\one", "D:\\wt\\two"]));
    }

    #[test]
    fn showing_a_project_forgets_its_saved_worktree_folders() {
        let manager = manager_with(&["C:\\A", "C:\\B"]);
        manager.set_project_hidden("C:\\A", true, &order(&["D:\\wt\\one"]), nothing_runs).unwrap();
        manager.set_project_hidden("C:\\B", true, &order(&["D:\\wt\\two"]), nothing_runs).unwrap();

        manager.set_project_hidden("C:\\A", false, &[], nothing_runs).unwrap();
        manager.show_for_work("D:\\wt\\two", |_| Vec::new()).unwrap();

        assert!(manager.list_projects().iter().all(|p| !p.hidden && p.hidden_worktrees.is_empty()));
    }

    #[test]
    fn work_in_a_saved_worktree_shows_its_project_without_asking_git() {
        let manager = manager_with(&["C:\\A"]);
        manager.set_project_hidden("C:\\A", true, &order(&["D:\\wt\\one"]), nothing_runs).unwrap();

        let shown = manager.show_for_work("D:\\wt\\one\\src", |_| panic!("git was asked")).unwrap();

        assert!(shown);
        assert!(hidden_paths(&manager.list_projects()).is_empty());
    }

    #[test]
    fn a_workspaces_file_without_saved_worktree_folders_loads_with_none() {
        let file = test_file("no-hidden-worktrees");
        write_hidden_workspaces(&file, &["C:\\A"], &["C:\\A"], "C:\\A");

        let manager = WorkspaceManager::load(file);

        assert!(manager.list_projects()[0].hidden);
        assert!(manager.list_projects()[0].hidden_worktrees.is_empty());
    }

    #[test]
    fn showing_a_project_clears_the_flag_without_asking_the_probe() {
        let manager = manager_with(&["C:\\A", "C:\\B"]);
        manager.set_project_hidden("C:\\A", true, &[], nothing_runs).unwrap();

        let returned = manager
            .set_project_hidden("C:\\A", false, &[], |_| panic!("showing asked the probe"))
            .unwrap();

        assert!(hidden_paths(&returned).is_empty());
        assert!(hidden_paths(&manager.list_projects()).is_empty());
    }

    #[test]
    fn hiding_or_showing_an_unknown_project_is_an_error() {
        let manager = manager_with(&["C:\\A"]);

        assert!(manager.set_project_hidden("C:\\X", true, &[], nothing_runs).is_err());
        assert!(manager.set_project_hidden("C:\\X", false, &[], nothing_runs).is_err());
    }

    #[test]
    fn a_hide_or_show_that_cannot_be_saved_is_an_error_and_leaves_the_flag_as_it_was() {
        let manager = manager_that_cannot_save(&["C:\\A"]);

        assert!(manager.set_project_hidden("C:\\A", true, &[], nothing_runs).is_err());
        assert!(hidden_paths(&manager.list_projects()).is_empty());

        manager.state.lock().projects[0].hidden = true;
        assert!(manager.set_project_hidden("C:\\A", false, &[], nothing_runs).is_err());
        assert_eq!(hidden_paths(&manager.list_projects()), vec!["C:\\A"]);
    }

    #[test]
    fn reordering_still_takes_every_project_hidden_ones_included() {
        let manager = manager_with(&["C:\\A", "C:\\H", "C:\\B"]);
        manager.set_project_hidden("C:\\H", true, &[], nothing_runs).unwrap();

        assert!(manager.reorder_projects(&order(&["C:\\B", "C:\\A"])).is_err(), "an order without the hidden project");
        let returned = manager.reorder_projects(&order(&["C:\\B", "C:\\A", "C:\\H"])).unwrap();

        assert_eq!(paths(&returned), vec!["C:\\B", "C:\\A", "C:\\H"]);
        assert_eq!(hidden_paths(&returned), vec!["C:\\H"]);
    }

    #[test]
    fn a_workspaces_file_without_the_hidden_flag_loads_every_project_as_not_hidden() {
        let file = test_file("no-hidden");
        write_old_workspaces(&file, &["C:\\A", "C:\\B"]);

        let manager = WorkspaceManager::load(file);

        assert_eq!(paths(&manager.list_projects()), vec!["C:\\A", "C:\\B"]);
        assert!(hidden_paths(&manager.list_projects()).is_empty());
    }

    /// A workspaces file at `file` holding projects at `paths`, those in `hidden` hidden, with
    /// `active` saved as the active project.
    fn write_hidden_workspaces(file: &Path, paths: &[&str], hidden: &[&str], active: &str) {
        let projects: Vec<serde_json::Value> = paths
            .iter()
            .map(|p| serde_json::json!({ "path": p, "name": p, "hidden": hidden.contains(p) }))
            .collect();
        let json = serde_json::json!({ "active_project": active, "projects": projects });
        std::fs::write(file, serde_json::to_string(&json).unwrap()).unwrap();
    }

    #[test]
    fn at_launch_a_hidden_saved_active_project_gives_way_to_the_first_visible_one() {
        let file = test_file("launch-hidden");
        write_hidden_workspaces(&file, &["C:\\H1", "C:\\A", "C:\\H2", "C:\\B"], &["C:\\H1", "C:\\H2"], "C:\\H2");

        let manager = WorkspaceManager::load(file);

        assert_eq!(manager.get_active_project().as_deref(), Some("C:\\A"));
    }

    #[test]
    fn at_launch_with_every_project_hidden_no_project_is_active() {
        let file = test_file("launch-all-hidden");
        write_hidden_workspaces(&file, &["C:\\A", "C:\\B"], &["C:\\A", "C:\\B"], "C:\\A");

        let manager = WorkspaceManager::load(file);

        assert_eq!(manager.get_active_project(), None);
        assert_eq!(paths(&manager.list_projects()), vec!["C:\\A", "C:\\B"], "no project is dropped");
    }

    /// A worktree lister that finds none, for a folder no hidden project's worktree holds.
    fn no_worktrees(_: &str) -> Vec<String> {
        Vec::new()
    }

    #[test]
    fn work_in_a_hidden_projects_folder_or_inside_it_shows_the_project_and_saves_it() {
        for folder in ["C:\\A", "C:\\A\\.wt\\fix", "c:/a/src"] {
            let file = test_file("show-for-work");
            let manager = manager_at(file.clone(), &["C:\\A", "C:\\B"]);
            manager.set_project_hidden("C:\\A", true, &[], nothing_runs).unwrap();

            let shown = manager.show_for_work(folder, no_worktrees).unwrap();

            assert!(shown, "{folder}");
            assert!(hidden_paths(&manager.list_projects()).is_empty(), "{folder}");
            assert!(hidden_paths(&WorkspaceManager::load(file).list_projects()).is_empty(), "{folder}: not saved");
        }
    }

    #[test]
    fn work_in_a_hidden_projects_worktree_shows_the_project() {
        for folder in ["D:\\wt\\fix", "D:\\wt\\fix\\src"] {
            let manager = manager_with(&["C:\\A", "C:\\B"]);
            manager.set_project_hidden("C:\\A", true, &[], nothing_runs).unwrap();
            let worktrees = |project: &str| {
                if project == "C:\\A" { order(&["C:\\A", "D:\\wt\\fix"]) } else { Vec::new() }
            };

            assert_eq!(manager.show_for_work(folder, worktrees), Ok(true), "{folder}");
            assert!(hidden_paths(&manager.list_projects()).is_empty(), "{folder}");
        }
    }

    #[test]
    fn work_in_a_visible_project_or_a_folder_no_project_owns_writes_nothing() {
        for (what, folder) in [("a visible project", "C:\\A\\src"), ("no project", "E:\\Other"), ("a sibling name", "C:\\B-2")] {
            let file = test_file("show-nothing");
            let manager = manager_at(file.clone(), &["C:\\A", "C:\\B"]);
            manager.set_project_hidden("C:\\B", true, &[], nothing_runs).unwrap();
            std::fs::remove_file(&file).unwrap();

            assert_eq!(manager.show_for_work(folder, no_worktrees), Ok(false), "{what}");
            assert_eq!(hidden_paths(&manager.list_projects()), vec!["C:\\B"], "{what}");
            assert!(!file.exists(), "{what}: the workspaces file was written");
        }
    }

    #[test]
    fn with_no_project_hidden_work_starts_without_asking_git() {
        let file = test_file("show-none-hidden");
        let manager = manager_at(file.clone(), &["C:\\A", "C:\\B"]);

        let shown = manager.show_for_work("C:\\A", |_| panic!("git was asked for worktrees")).unwrap();

        assert!(!shown);
        assert!(!file.exists(), "the workspaces file was written");
    }

    /// Running terminals as a start registers them, standing in for the PTY manager.
    #[derive(Default)]
    struct Running(Mutex<Vec<String>>);

    impl Running {
        fn register(&self, folder: &str) {
            self.0.lock().push(folder.to_string());
        }

        /// The probe a hide asks, as the command builds it from the PTY manager.
        fn probe(&self, folders: &[String]) -> RunningWork {
            RunningWork { terminals: count_within(self.0.lock().clone(), folders), rooms: 0 }
        }

        /// A start in `folder`: it registers the terminal, then shows the project that owns it.
        fn start(&self, manager: &WorkspaceManager, folder: &str) {
            self.register(folder);
            manager.show_for_work(folder, no_worktrees).unwrap();
        }
    }

    #[test]
    fn a_hide_that_misses_a_starting_terminal_is_undone_by_the_show_that_follows() {
        let manager = manager_with(&["C:\\A", "C:\\B"]);
        let running = Running::default();
        let (registered_tx, registered_rx) = std::sync::mpsc::channel();
        let (go_tx, go_rx) = std::sync::mpsc::channel();

        std::thread::scope(|scope| {
            let (manager, running) = (&manager, &running);
            let start = scope.spawn(move || {
                go_rx.recv().unwrap();
                running.register("C:\\A\\.wt\\fix");
                registered_tx.send(()).unwrap();
                // The hide still holds the lock, so this waits for it to save
                manager.show_for_work("C:\\A\\.wt\\fix", no_worktrees).unwrap()
            });
            manager
                .set_project_hidden("C:\\A", true, &[], |folders| {
                    // The probe looks before the terminal is registered
                    let seen = running.probe(folders);
                    go_tx.send(()).unwrap();
                    registered_rx.recv().unwrap();
                    seen
                })
                .expect("the hide saw nothing running");
            assert!(start.join().unwrap(), "the start showed the project");
        });

        assert!(hidden_paths(&manager.list_projects()).is_empty(), "the project ends visible");
        assert_eq!(running.probe(&order(&["C:\\A"])).terminals, 1, "with its work running");
    }

    #[test]
    fn a_hide_after_a_terminal_started_sees_it_and_is_refused() {
        let manager = manager_with(&["C:\\A", "C:\\B"]);
        let running = Running::default();

        running.start(&manager, "C:\\A");
        let refusal = manager.set_project_hidden("C:\\A", true, &[], |f| running.probe(f)).map(|_| ());

        assert_eq!(refusal, Err("Can't hide A while it has 1 running terminal.".to_string()));
        assert!(hidden_paths(&manager.list_projects()).is_empty());
    }

    #[test]
    fn relaunching_a_hidden_projects_dormant_terminal_shows_the_project() {
        let manager = manager_with(&["C:\\A", "C:\\B"]);
        let running = Running::default();
        // A dormant terminal is saved, not running, so it does not keep the project from hiding
        manager.associate_terminal("C:\\A", "term-dormant");
        manager.set_project_hidden("C:\\A", true, &[], |f| running.probe(f)).unwrap();

        running.start(&manager, "C:\\A");

        assert!(hidden_paths(&manager.list_projects()).is_empty());
        assert_eq!(manager.list_projects()[0].terminal_ids, order(&["term-dormant"]));
    }

    #[test]
    fn running_work_counts_what_is_in_a_folder_or_inside_one() {
        let folders = order(&["C:\\Repos\\Quay", "D:\\wt\\one"]);
        let paths = order(&["c:/repos/quay", "C:\\Repos\\Quay\\.wt\\x", "D:\\wt\\one\\", "C:\\Repos\\Quay-2", "E:\\Other"]);

        assert_eq!(count_within(paths, &folders), 3);
    }

    #[test]
    fn a_workspaces_file_from_before_view_state_still_loads() {
        let json = r#"{
            "active_project": "C:\\Projects\\Old",
            "projects": [{ "path": "C:\\Projects\\Old", "name": "Old" }]
        }"#;
        let loaded: PersistedWorkspaces = serde_json::from_str(json).unwrap();
        assert_eq!(loaded.projects.len(), 1);
        assert!(loaded.views.is_empty());
    }

    #[test]
    fn project_views_round_trip_through_the_workspaces_file() {
        let view = ProjectView {
            layout: "grid".to_string(),
            primary_terminal_id: Some("t1".to_string()),
            secondary_terminal_id: None,
            grid_terminal_ids: vec![Some("t1".to_string()), None, Some("t3".to_string()), None],
            split_ratio: 62.5,
            zoomed_from_layout: None,
            focused_pane: "grid-2".to_string(),
            active_terminal_id: Some("t3".to_string()),
        };
        let mut views = HashMap::new();
        views.insert("C:\\Projects\\A".to_string(), view.clone());
        let workspaces = PersistedWorkspaces {
            active_project: None,
            projects: Vec::new(),
            views,
            recent: None,
        };

        let json = serde_json::to_string(&workspaces).unwrap();
        let loaded: PersistedWorkspaces = serde_json::from_str(&json).unwrap();
        assert_eq!(loaded.views.get("C:\\Projects\\A"), Some(&view));
    }

    #[test]
    fn a_partial_view_fills_in_defaults() {
        let json = r#"{
            "active_project": null,
            "projects": [],
            "views": { "C:\\A": { "layout": "split-vertical", "split_ratio": 30 } }
        }"#;
        let loaded: PersistedWorkspaces = serde_json::from_str(json).unwrap();
        let view = loaded.views.get("C:\\A").unwrap();
        assert_eq!(view.layout, "split-vertical");
        assert_eq!(view.split_ratio, 30.0);
        assert_eq!(view.focused_pane, "primary");
        assert_eq!(view.grid_terminal_ids, vec![None; 4]);
    }

    #[test]
    fn a_malformed_view_is_dropped_without_losing_the_projects() {
        let json = r#"{
            "active_project": "C:\\A",
            "projects": [{ "path": "C:\\A", "name": "A" }],
            "views": {
                "C:\\A": { "layout": "single", "split_ratio": "wide" },
                "C:\\B": { "layout": "grid" }
            }
        }"#;
        let loaded: PersistedWorkspaces = serde_json::from_str(json).unwrap();
        assert_eq!(loaded.projects.len(), 1);
        assert!(!loaded.views.contains_key("C:\\A"));
        assert_eq!(loaded.views.get("C:\\B").map(|v| v.layout.as_str()), Some("grid"));

        let not_a_map = r#"{ "active_project": null, "projects": [], "views": [1, 2] }"#;
        let loaded: PersistedWorkspaces = serde_json::from_str(not_a_map).unwrap();
        assert!(loaded.views.is_empty());
    }

    #[test]
    fn removing_a_project_prunes_its_view_and_its_worktrees_views() {
        let mut views = HashMap::new();
        for path in [
            "C:\\Repos\\Quay",
            "c:/repos/quay/.claude/worktrees/wt-1",
            "C:\\Repos\\Quay-2",
            "C:\\Repos\\Other",
        ] {
            views.insert(path.to_string(), ProjectView::default());
        }

        prune_views(&mut views, "C:\\Repos\\Quay");

        let mut left: Vec<&str> = views.keys().map(|k| k.as_str()).collect();
        left.sort();
        assert_eq!(left, vec!["C:\\Repos\\Other", "C:\\Repos\\Quay-2"]);
    }

    /// Asserts that adding the project folder `path` is refused with a message containing each
    /// of `says`, and that nothing is added or saved.
    fn assert_add_refused(path: &str, says: &[&str]) {
        let file = test_file("refused");
        let manager = manager_at(file.clone(), &["C:\\A"]);

        let refusal = manager.add_project_folder(path).expect_err(&format!("{path:?} was added"));

        for part in says {
            assert!(refusal.contains(part), "{path:?} was refused with {refusal:?}, which lacks {part:?}");
        }
        assert_eq!(paths(&manager.list_projects()), vec!["C:\\A"], "{path:?}");
        assert!(!file.exists(), "refusing {path:?} wrote the workspaces file");
    }

    #[test]
    fn an_empty_project_folder_path_is_refused_and_nothing_is_saved() {
        assert_add_refused("", &["empty", "\"\""]);
    }

    #[test]
    fn a_whitespace_only_project_folder_path_is_refused_and_nothing_is_saved() {
        assert_add_refused(" \t ", &["empty", "\" \t \""]);
    }

    #[test]
    fn a_relative_project_folder_path_is_refused_and_nothing_is_saved() {
        // "." is a folder that exists, so only its being relative refuses it.
        assert!(Path::new(".").is_dir());
        assert_add_refused(".", &["relative", "\".\""]);
        assert_add_refused("Projects\\App", &["relative", "\"Projects\\App\""]);
        // Rooted, but on no drive: it depends on the current drive.
        assert_add_refused("\\Projects\\App", &["relative", "\"\\Projects\\App\""]);
    }

    #[test]
    fn a_project_folder_path_to_nothing_is_refused_and_nothing_is_saved() {
        let dir = crate::test_support::TempDir::new("workspace-missing");
        let missing = dir.join("gone").to_string_lossy().to_string();

        assert_add_refused(&missing, &["no folder", &format!("\"{missing}\"")]);
    }

    #[test]
    fn a_project_folder_path_to_a_file_is_refused_and_nothing_is_saved() {
        let dir = crate::test_support::TempDir::new("workspace-file");
        let file = dir.join("notes.txt");
        std::fs::write(&file, "not a folder").unwrap();
        let file = file.to_string_lossy().to_string();

        assert_add_refused(&file, &["not a folder", &format!("\"{file}\"")]);
    }

    #[test]
    fn a_refusal_quotes_only_the_start_of_a_runaway_path() {
        let runaway = format!("C:\\{}", "x".repeat(1000));
        let file = test_file("runaway");
        let manager = manager_at(file, &[]);

        let refusal = manager.add_project_folder(&runaway).unwrap_err();

        assert!(refusal.contains(&format!("\"C:\\{}...\"", "x".repeat(257))), "{refusal}");
        assert!(!refusal.contains(&"x".repeat(258)), "{refusal}");
    }

    #[test]
    fn an_existing_folder_is_added_and_saved_as_its_path_was_sent() {
        let dir = crate::test_support::TempDir::new("workspace-add");
        // Sent with a trailing slash, which is kept: the stored form is what was sent.
        let sent = format!("{}\\", dir.display());
        let file = test_file("added");
        let manager = manager_at(file.clone(), &["C:\\A"]);

        let added = manager.add_project_folder(&sent).unwrap();

        assert_eq!(added.path, sent);
        assert_eq!(paths(&manager.list_projects()), vec!["C:\\A", sent.as_str()]);
        assert_eq!(saved_paths(&file), vec!["C:\\A".to_string(), sent.clone()]);
    }

    #[test]
    fn a_project_whose_folder_was_deleted_can_still_be_removed() {
        let dir = crate::test_support::TempDir::new("workspace-deleted");
        let folder = dir.join("app");
        std::fs::create_dir_all(&folder).unwrap();
        let folder = folder.to_string_lossy().to_string();
        let file = test_file("deleted");
        let manager = manager_at(file.clone(), &["C:\\A"]);
        manager.add_project_folder(&folder).unwrap();
        std::fs::remove_dir_all(&folder).unwrap();

        let left = manager.remove_project(&folder).unwrap();

        assert_eq!(paths(&left), vec!["C:\\A"]);
        assert_eq!(saved_paths(&file), vec!["C:\\A".to_string()]);
    }

    /// Asserts that `refuse` refuses an empty path, a relative path and `missing`, each with a
    /// message naming the problem.
    fn assert_not_folders_refused(missing: &str, refuse: impl Fn(&str) -> Result<(), String>) {
        for (path, says) in [("", "empty"), ("App", "relative"), (missing, "no folder")] {
            let refusal = refuse(path).expect_err(path);
            assert!(refusal.contains(says), "{path:?} was refused with {refusal:?}");
        }
    }

    #[test]
    fn making_a_path_that_is_not_a_folder_active_is_refused_and_nothing_is_saved() {
        let dir = crate::test_support::TempDir::new("workspace-active");
        let missing = dir.join("gone").to_string_lossy().to_string();
        let file = test_file("active");
        let manager = manager_at(file.clone(), &["C:\\A"]);

        assert_not_folders_refused(&missing, |path| manager.set_active_project_folder(path));

        assert_eq!(manager.get_active_project(), None);
        assert!(!file.exists());
    }

    #[test]
    fn an_existing_folder_is_made_active_and_saved() {
        let dir = crate::test_support::TempDir::new("workspace-active-ok");
        let folder = dir.display().to_string();
        let file = test_file("active-ok");
        let manager = manager_at(file.clone(), &["C:\\A"]);

        manager.set_active_project_folder(&folder).unwrap();

        assert_eq!(manager.get_active_project(), Some(folder.clone()));
        assert_eq!(saved_workspaces(&file).active_project, Some(folder));
    }

    #[test]
    fn a_view_for_a_path_that_is_not_a_folder_is_refused_and_nothing_is_saved() {
        let dir = crate::test_support::TempDir::new("workspace-view");
        let missing = dir.join("gone").to_string_lossy().to_string();
        let file = test_file("view");
        let manager = manager_at(file.clone(), &["C:\\A"]);

        assert_not_folders_refused(&missing, |path| manager.save_project_folder_view(path, ProjectView::default()));

        assert!(manager.get_project_views().is_empty());
        assert!(!file.exists());
    }

    #[test]
    fn a_view_for_an_existing_folder_is_saved() {
        let dir = crate::test_support::TempDir::new("workspace-view-ok");
        let folder = dir.display().to_string();
        let file = test_file("view-ok");
        let manager = manager_at(file.clone(), &["C:\\A"]);

        manager.save_project_folder_view(&folder, ProjectView::default()).unwrap();

        assert!(saved_workspaces(&file).views.contains_key(&folder));
    }

    /// A workspaces file at `file` holding projects at `paths`, the first active, with a saved view
    /// for each, as Quay before #988 could have written it.
    fn write_old_workspaces(file: &Path, paths: &[&str]) -> String {
        let projects: Vec<serde_json::Value> =
            paths.iter().map(|p| serde_json::json!({ "path": p, "name": format!("name of {p}") })).collect();
        let views: serde_json::Map<String, serde_json::Value> =
            paths.iter().map(|p| (p.to_string(), serde_json::json!({ "layout": "grid" }))).collect();
        let json = serde_json::to_string_pretty(&serde_json::json!({
            "active_project": paths[0],
            "projects": projects,
            "views": views,
        }))
        .unwrap();
        std::fs::write(file, &json).unwrap();
        json
    }

    fn folder_states(projects: &[ListedProject]) -> Vec<FolderState> {
        projects.iter().map(|p| p.folder_state).collect()
    }

    #[test]
    fn projects_saved_under_unusable_paths_all_load_marked_and_the_file_is_unchanged() {
        let dir = crate::test_support::TempDir::new("workspace-states");
        let missing = dir.join("gone").to_string_lossy().to_string();
        let fine = dir.display().to_string();
        let file = test_file("states");
        let written = write_old_workspaces(&file, &["", "Projects\\App", &missing, &fine]);

        let manager = WorkspaceManager::load(file.clone());
        let listed = manager.listed_projects();

        assert_eq!(paths(&listed.iter().map(|p| p.project.clone()).collect::<Vec<_>>()), vec!["", "Projects\\App", missing.as_str(), fine.as_str()]);
        assert_eq!(
            folder_states(&listed),
            vec![FolderState::Invalid, FolderState::Invalid, FolderState::Missing, FolderState::Ok]
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), written);
    }

    #[test]
    fn a_missing_project_folder_is_ok_on_the_next_listing_once_it_is_there() {
        let dir = crate::test_support::TempDir::new("workspace-back");
        let folder = dir.join("offline-drive");
        let path = folder.to_string_lossy().to_string();
        let file = test_file("back");
        write_old_workspaces(&file, &[&path]);
        let manager = WorkspaceManager::load(file);
        assert_eq!(folder_states(&manager.listed_projects()), vec![FolderState::Missing]);

        std::fs::create_dir_all(&folder).unwrap();

        assert_eq!(folder_states(&manager.listed_projects()), vec![FolderState::Ok]);
    }

    #[test]
    fn views_saved_under_unusable_paths_are_kept_on_load() {
        let dir = crate::test_support::TempDir::new("workspace-old-views");
        let missing = dir.join("gone").to_string_lossy().to_string();
        let file = test_file("old-views");
        write_old_workspaces(&file, &["", "Projects\\App", &missing]);

        let manager = WorkspaceManager::load(file);
        manager.listed_projects();

        let views = manager.get_project_views();
        for path in ["", "Projects\\App", missing.as_str()] {
            assert_eq!(views.get(path).map(|v| v.layout.as_str()), Some("grid"), "{path:?}");
        }
    }
}

