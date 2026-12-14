use tauri::{AppHandle, Emitter, Manager, State};

use crate::slices::group_chat::RoomManager;
use crate::slices::pty::manager::PtyManager;

use super::manager::{count_within, RunningWork, WorkspaceManager};
use super::browse::{self, FolderInfo, FolderListing};
use super::models::{ListedProject, ProjectView};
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
    checking_folders(move || manager.remove_project(&path).map(ListedProject::checked_all)).await
}

/// Puts the projects in `order`, every project's path once, and returns them in it, each with
/// whether its folder can be used now.
#[tauri::command]
pub async fn reorder_projects(
    order: Vec<String>,
    manager: State<'_, WorkspaceManager>,
) -> Result<Vec<ListedProject>, String> {
    let manager = manager.inner().clone();
    checking_folders(move || manager.reorder_projects(&order).map(ListedProject::checked_all)).await
}

/// Hides (`hidden` true) or shows the project at `path`, and returns every project, each with
/// whether its folder can be used now. Hiding is refused, naming what runs, while a terminal runs
/// or a room is live in the project's folder, one of its worktrees, or a folder inside either.
#[tauri::command]
pub async fn set_project_hidden(
    path: String,
    hidden: bool,
    manager: State<'_, WorkspaceManager>,
    terminals: State<'_, PtyManager>,
    rooms: State<'_, RoomManager>,
) -> Result<Vec<ListedProject>, String> {
    let worktrees = if hidden { worktree_folders(&path).await? } else { Vec::new() };
    let manager = manager.inner().clone();
    let terminals = terminals.inner().clone();
    let rooms = rooms.inner().clone();
    checking_folders(move || {
        manager
            .set_project_hidden(&path, hidden, &worktrees, |folders| RunningWork {
                terminals: count_within(terminals.running_terminal_folders(), folders),
                rooms: count_within(rooms.live_room_folders(), folders),
            })
            .map(ListedProject::checked_all)
    })
    .await
}

/// The folders of the git worktrees of the project at `path`, other than the main one; none for a
/// folder that is not a git repository. An error when git can't list them: a hide that can't see a
/// worktree's work must not go ahead, and a show for work logs it and checks the folder alone.
async fn worktree_folders(path: &str) -> Result<Vec<String>, String> {
    let worktrees = crate::slices::git::list_git_worktrees(path.to_string()).await.map_err(|e| {
        format!("Couldn't list the worktrees of {path} to check them for running work: {e}")
    })?;
    Ok(secondary_folders(worktrees))
}

/// The folders of `worktrees` other than the main one. A project registered at a linked worktree
/// does not own its repository's main folder. Its own folder is among them; the running-work check
/// counts it once, and the manager leaves it out of the folders it saves on a hide, which are then
/// the worktrees the Projects panel lists under the project.
fn secondary_folders(worktrees: Vec<crate::slices::git::models::GitWorktree>) -> Vec<String> {
    worktrees.into_iter().filter(|wt| !wt.is_main).map(|wt| wt.path).collect()
}

/// The event that tells the frontend the project list changed in the backend, so the Projects
/// panel reads it again.
pub const PROJECT_LIST_CHANGED_EVENT: &str = "project-list-changed";

/// Shows the hidden project that owns `folder`, where work has just started, and tells the
/// frontend when it did. Every path that starts a terminal or opens a room calls it once the work
/// is registered, so a hide running at the same time either sees the work or is undone here. The
/// work has already started, so a failure goes to the log and the start still succeeds.
pub async fn show_project_for_work(app: &AppHandle, folder: String) {
    let manager = app.state::<WorkspaceManager>().inner().clone();
    let shown = tokio::task::spawn_blocking(move || {
        manager
            .show_for_work(&folder, |project| {
                // Off the async workers, so waiting on git here blocks no other command
                tauri::async_runtime::block_on(worktree_folders(project)).unwrap_or_else(|e| {
                    tracing::warn!("{e}");
                    Vec::new()
                })
            })
            .map_err(|e| format!("Couldn't show the hidden project that owns {folder}: {e}"))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))
    .and_then(|shown| shown);
    match shown {
        Ok(true) => {
            let _ = app.emit(PROJECT_LIST_CHANGED_EVENT, ());
        }
        Ok(false) => {}
        Err(e) => tracing::error!("{e}"),
    }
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

/// Opens the file at `path` in VS Code, in the window for its folder root `root`. Both must be
/// absolute, existing paths that don't start with `-`; see [`super::vscode::open_file_in_vscode`].
#[tauri::command]
pub async fn open_file_in_vscode(root: String, path: String) -> Result<super::vscode::VscodeOpenResult, String> {
    tokio::task::spawn_blocking(move || super::vscode::open_file_in_vscode(&root, &path))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::slices::git::models::GitWorktree;

    fn worktree(path: &str, is_main: bool) -> GitWorktree {
        GitWorktree {
            path: path.to_string(),
            head: String::new(),
            branch: String::new(),
            is_main,
            is_bare: false,
            is_locked: false,
        }
    }

    #[test]
    fn a_projects_worktree_folders_leave_out_the_main_one_and_keep_its_own() {
        // A project registered at the linked worktree C:/repo-linked: git lists the main one first.
        let listed = vec![worktree("C:/repo", true), worktree("C:/repo-linked", false), worktree("D:/wt/other", false)];

        assert_eq!(secondary_folders(listed), vec!["C:/repo-linked".to_string(), "D:/wt/other".to_string()]);
    }
}
