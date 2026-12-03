use tauri::State;

use super::manager::WorkspaceManager;
use super::browse::{self, FolderInfo, FolderListing};
use super::models::{ListedProject, Project, ProjectView};
use super::recents::RecentProjectInfo;

/// Runs `work`, which checks folders on disk, off the async workers, so a slow drive holds up
/// only the command waiting on it.
async fn checking_folders<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

/// `projects`, each with whether its folder can be used now.
fn checked(projects: Vec<Project>) -> Vec<ListedProject> {
    projects.into_iter().map(ListedProject::checked).collect()
}

/// Every project, each with whether its folder can be used now.
#[tauri::command]
pub async fn list_projects(
    manager: State<'_, WorkspaceManager>,
) -> Result<Vec<ListedProject>, String> {
    let manager = manager.inner().clone();
    checking_folders(move || Ok(manager.listed_projects())).await
}

#[tauri::command]
pub async fn add_project(
    path: String,
    manager: State<'_, WorkspaceManager>,
) -> Result<ListedProject, String> {
    let manager = manager.inner().clone();
    checking_folders(move || manager.add_project_folder(&path).map(ListedProject::checked)).await
}

/// Removes the project at `path`, and returns the projects left, each with whether its folder
/// can be used now.
#[tauri::command]
pub async fn remove_project(
    path: String,
    manager: State<'_, WorkspaceManager>,
) -> Result<Vec<ListedProject>, String> {
    let manager = manager.inner().clone();
    checking_folders(move || manager.remove_project(&path).map(checked)).await
}

/// Puts the projects in `order`, every project's path once, and returns them in it, each with
/// whether its folder can be used now.
#[tauri::command]
pub async fn reorder_projects(
    order: Vec<String>,
    manager: State<'_, WorkspaceManager>,
) -> Result<Vec<ListedProject>, String> {
    let manager = manager.inner().clone();
    checking_folders(move || manager.reorder_projects(&order).map(checked)).await
}

/// Makes the folder `path` the active project, or refuses with `parse_project_folder`'s message
/// when it can't be used now.
#[tauri::command]
pub async fn set_active_project(
    path: String,
    manager: State<'_, WorkspaceManager>,
) -> Result<(), String> {
    let manager = manager.inner().clone();
    checking_folders(move || manager.set_active_project_folder(&path)).await
}

#[tauri::command]
pub async fn get_active_project(
    manager: State<'_, WorkspaceManager>,
) -> Result<Option<String>, String> {
    Ok(manager.get_active_project())
}

#[tauri::command]
pub async fn get_project_views(
    manager: State<'_, WorkspaceManager>,
) -> Result<std::collections::HashMap<String, ProjectView>, String> {
    Ok(manager.get_project_views())
}

#[tauri::command]
pub async fn save_project_view(
    path: String,
    view: ProjectView,
    manager: State<'_, WorkspaceManager>,
) -> Result<(), String> {
    manager.save_project_folder_view(&path, view)
}

#[tauri::command]
pub async fn validate_path(path: String) -> Result<bool, String> {
    Ok(std::path::Path::new(&path).is_dir())
}

#[tauri::command]
pub async fn update_project_settings(
    path: String,
    env_vars: std::collections::HashMap<String, String>,
    default_flags: Option<String>,
    manager: State<'_, WorkspaceManager>,
) -> Result<ListedProject, String> {
    let manager = manager.inner().clone();
    checking_folders(move || {
        manager.update_project_settings(&path, env_vars, default_flags).map(ListedProject::checked)
    })
    .await
}

/// One folder's visible subfolders, with git state, for the Open Project dialog.
#[tauri::command]
pub async fn list_folder(path: String) -> Result<FolderListing, String> {
    tokio::task::spawn_blocking(move || browse::list_folder(&path))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

/// Whether `path` is a folder, and its git state, for the Open Project path bar.
#[tauri::command]
pub async fn inspect_folder(path: String) -> Result<FolderInfo, String> {
    tokio::task::spawn_blocking(move || browse::inspect_folder(&path))
        .await
        .map_err(|e| format!("Task join error: {}", e))
}

#[derive(serde::Serialize)]
pub struct OpenProjectPlaces {
    pub home: Option<String>,
    pub drives: Vec<String>,
}

/// The home folder and drive roots for the Open Project sidebar.
#[tauri::command]
pub async fn open_project_places() -> Result<OpenProjectPlaces, String> {
    Ok(OpenProjectPlaces { home: browse::home_folder(), drives: browse::drives() })
}

/// Recently opened projects, newest first, with each folder's current git state.
#[tauri::command]
pub async fn list_recent_projects(
    manager: State<'_, WorkspaceManager>,
) -> Result<Vec<RecentProjectInfo>, String> {
    let recent = manager.list_recent_projects();
    tokio::task::spawn_blocking(move || {
        recent
            .into_iter()
            .map(|r| {
                let info = browse::inspect_folder(&r.path);
                RecentProjectInfo {
                    path: r.path,
                    name: r.name,
                    last_opened: r.last_opened,
                    exists: info.exists,
                    is_git: info.is_git,
                    branch: info.branch,
                }
            })
            .collect()
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))
}

#[tauri::command]
pub async fn open_in_vscode(path: String) -> Result<super::vscode::VscodeOpenResult, String> {
    tokio::task::spawn_blocking(move || super::vscode::open_or_focus_vscode(&path))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}
