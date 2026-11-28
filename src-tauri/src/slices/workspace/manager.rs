use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use super::models::{Project, ProjectView};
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

fn write_workspaces(file: &Path, persisted: &PersistedWorkspaces) -> Result<(), String> {
    let json = serde_json::to_string_pretty(persisted)
        .map_err(|e| format!("Could not encode the workspaces file: {}", e))?;
    std::fs::write(file, json).map_err(|e| format!("Could not write {}: {}", file.display(), e))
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

#[derive(Clone)]
pub struct WorkspaceManager {
    projects: Arc<Mutex<Vec<Project>>>,
    active_project: Arc<Mutex<Option<String>>>,
    views: Arc<Mutex<HashMap<String, ProjectView>>>,
    recent: Arc<Mutex<Vec<RecentProject>>>,
}

impl WorkspaceManager {
    pub fn new() -> Self {
        let storage_path = get_storage_path();
        if let Ok(content) = std::fs::read_to_string(&storage_path) {
            if let Ok(persisted) = serde_json::from_str::<PersistedWorkspaces>(&content) {
                if !persisted.projects.is_empty() {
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
                        })
                        .collect();

                    let active = persisted
                        .active_project
                        .filter(|act| projects.iter().any(|p| &p.path == act))
                        .or_else(|| projects.first().map(|p| p.path.clone()));
                    let recent = persisted.recent.unwrap_or_else(|| {
                        recents::seed(
                            projects.iter().map(|p| (p.path.as_str(), p.name.as_str())),
                            active.as_deref(),
                        )
                    });

                    return Self {
                        projects: Arc::new(Mutex::new(projects)),
                        active_project: Arc::new(Mutex::new(active)),
                        views: Arc::new(Mutex::new(persisted.views)),
                        recent: Arc::new(Mutex::new(recent)),
                    };
                }
            }
        }

        // Initialize with default current directory if nothing stored
        let default_path = std::env::current_dir()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|_| "E:\\Projects\\Quay2".to_string());

        let name = Path::new(&default_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Quay2")
            .to_string();

        let initial_project = Project {
            path: default_path.clone(),
            name,
            terminal_ids: Vec::new(),
            last_viewed_terminal: None,
            env_vars: HashMap::new(),
            default_flags: None,
        };

        let manager = Self {
            recent: Arc::new(Mutex::new(recents::seed(
                [(initial_project.path.as_str(), initial_project.name.as_str())],
                None,
            ))),
            projects: Arc::new(Mutex::new(vec![initial_project])),
            active_project: Arc::new(Mutex::new(Some(default_path))),
            views: Arc::new(Mutex::new(HashMap::new())),
        };
        manager.save_to_disk();
        manager
    }

    fn save_to_disk(&self) {
        let persisted = self.persisted(&self.projects.lock());
        // A failed write is not reported yet (#854).
        let _ = write_workspaces(&get_storage_path(), &persisted);
    }

    /// What the workspaces file holds for `projects`, in that order, with the rest of the
    /// manager's state as it is now.
    fn persisted(&self, projects: &[Project]) -> PersistedWorkspaces {
        let active_guard = self.active_project.lock();
        let views_guard = self.views.lock();

        PersistedWorkspaces {
            active_project: active_guard.clone(),
            projects: projects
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
                })
                .collect(),
            views: views_guard.clone(),
            recent: Some(self.recent.lock().clone()),
        }
    }

    pub fn list_projects(&self) -> Vec<Project> {
        self.projects.lock().clone()
    }

    pub fn add_project(&self, path: &str) -> Project {
        let mut projects = self.projects.lock();
        if let Some(existing) = projects.iter().find(|p| p.path == path) {
            return existing.clone();
        }

        let name = Path::new(path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(path)
            .to_string();

        let project = Project {
            path: path.to_string(),
            name,
            terminal_ids: Vec::new(),
            last_viewed_terminal: None,
            env_vars: HashMap::new(),
            default_flags: None,
        };

        projects.push(project.clone());
        drop(projects);

        self.save_to_disk();
        project
    }

    pub fn remove_project(&self, path: &str) -> Vec<Project> {
        let mut projects = self.projects.lock();
        projects.retain(|p| p.path != path);

        let mut active = self.active_project.lock();
        if active.as_deref() == Some(path) {
            *active = projects.first().map(|p| p.path.clone());
        }
        drop(active);
        drop(projects);
        prune_views(&mut self.views.lock(), path);

        self.save_to_disk();
        self.list_projects()
    }

    /// Puts the projects in `order`, which must name every project's path once, and saves the
    /// new order. On any error, a failed write included, the order stays as it was.
    pub fn reorder_projects(&self, order: &[String]) -> Result<Vec<Project>, String> {
        self.reorder_projects_in(order, &get_storage_path())
    }

    /// `reorder_projects`, saving to `file`.
    fn reorder_projects_in(&self, order: &[String], file: &Path) -> Result<Vec<Project>, String> {
        // Held across the write, so the order in memory changes only once it is on disk.
        let mut projects = self.projects.lock();
        let reordered = reordered(&projects, order)?;
        write_workspaces(file, &self.persisted(&reordered))?;
        *projects = reordered.clone();
        Ok(reordered)
    }

    /// Makes `path` the active project. Opening or switching to a project (not a worktree)
    /// also moves it to the front of the recent-projects list.
    pub fn set_active_project(&self, path: &str) {
        *self.active_project.lock() = Some(path.to_string());
        let project = self.projects.lock().iter().find(|p| p.path == path).cloned();
        if let Some(project) = project {
            recents::touch(&mut self.recent.lock(), &project.path, &project.name, recents::now_secs());
        }
        self.save_to_disk();
    }

    /// Recently opened projects, newest first.
    pub fn list_recent_projects(&self) -> Vec<RecentProject> {
        self.recent.lock().clone()
    }

    pub fn get_active_project(&self) -> Option<String> {
        self.active_project.lock().clone()
    }

    /// Every saved project view, keyed by project or worktree path.
    pub fn get_project_views(&self) -> HashMap<String, ProjectView> {
        self.views.lock().clone()
    }

    /// Saves how `path`'s stage is laid out and writes it to disk.
    pub fn save_project_view(&self, path: &str, view: ProjectView) {
        self.views.lock().insert(path.to_string(), view);
        self.save_to_disk();
    }

    pub fn associate_terminal(&self, project_path: &str, terminal_id: &str) {
        let mut projects = self.projects.lock();
        if let Some(proj) = projects.iter_mut().find(|p| p.path == project_path) {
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
        let mut projects = self.projects.lock();
        if let Some(proj) = projects.iter_mut().find(|p| p.path == path) {
            proj.env_vars = env_vars;
            proj.default_flags = default_flags;
            let updated = proj.clone();
            drop(projects);
            self.save_to_disk();
            Ok(updated)
        } else {
            Err(format!("Project not found: {}", path))
        }
    }

    pub fn get_project_settings(
        &self,
        path: &str,
    ) -> Option<(HashMap<String, String>, Option<String>)> {
        let projects = self.projects.lock();
        projects
            .iter()
            .find(|p| p.path == path)
            .map(|p| (p.env_vars.clone(), p.default_flags.clone()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
                },
                PersistedProject {
                    path: "C:\\Projects\\AnotherApp".to_string(),
                    name: "AnotherApp".to_string(),
                    env_vars: None,
                    default_flags: None,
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

    #[test]
    fn test_workspace_manager_add_and_remove() {
        let manager = WorkspaceManager {
            projects: Arc::new(Mutex::new(Vec::new())),
            active_project: Arc::new(Mutex::new(None)),
            views: Arc::new(Mutex::new(HashMap::new())),
            recent: Arc::new(Mutex::new(Vec::new())),
        };

        manager.add_project("C:\\Test\\Alpha");
        manager.add_project("C:\\Test\\Beta");
        manager.set_active_project("C:\\Test\\Alpha");

        assert_eq!(manager.list_projects().len(), 2);
        assert_eq!(manager.get_active_project().as_deref(), Some("C:\\Test\\Alpha"));

        // Removing active project should fallback to Beta
        let remaining = manager.remove_project("C:\\Test\\Alpha");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].path, "C:\\Test\\Beta");
        assert_eq!(manager.get_active_project().as_deref(), Some("C:\\Test\\Beta"));

        // Removing Beta should result in empty list and None active
        let empty = manager.remove_project("C:\\Test\\Beta");
        assert_eq!(empty.len(), 0);
        assert_eq!(manager.get_active_project(), None);
    }

    #[test]
    fn test_workspace_manager_update_settings() {
        let manager = WorkspaceManager {
            projects: Arc::new(Mutex::new(Vec::new())),
            active_project: Arc::new(Mutex::new(None)),
            views: Arc::new(Mutex::new(HashMap::new())),
            recent: Arc::new(Mutex::new(Vec::new())),
        };

        manager.add_project("C:\\Test\\Alpha");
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

    /// A manager holding projects at `paths`, in that order.
    fn manager_with(paths: &[&str]) -> WorkspaceManager {
        let manager = WorkspaceManager {
            projects: Arc::new(Mutex::new(Vec::new())),
            active_project: Arc::new(Mutex::new(None)),
            views: Arc::new(Mutex::new(HashMap::new())),
            recent: Arc::new(Mutex::new(Vec::new())),
        };
        for path in paths {
            manager.add_project(path);
        }
        manager
    }

    fn paths(projects: &[Project]) -> Vec<&str> {
        projects.iter().map(|p| p.path.as_str()).collect()
    }

    fn order(paths: &[&str]) -> Vec<String> {
        paths.iter().map(|p| p.to_string()).collect()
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
        let manager = manager_with(&["C:\\A", "C:\\B"]);
        let file = storage_dir().join("reorder-written.json");

        manager.reorder_projects_in(&order(&["C:\\B", "C:\\A"]), &file).unwrap();

        let saved: PersistedWorkspaces = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        let saved: Vec<&str> = saved.projects.iter().map(|p| p.path.as_str()).collect();
        assert_eq!(saved, vec!["C:\\B", "C:\\A"]);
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
        let manager = manager_with(&["C:\\A", "C:\\B"]);
        let unwritable = storage_dir().join("no-such-folder").join("workspaces.json");

        let result = manager.reorder_projects_in(&order(&["C:\\B", "C:\\A"]), &unwritable);

        assert!(result.is_err());
        assert_eq!(paths(&manager.list_projects()), vec!["C:\\A", "C:\\B"]);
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
}

