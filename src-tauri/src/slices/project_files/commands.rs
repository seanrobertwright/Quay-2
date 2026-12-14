use tauri::State;

use crate::slices::workspace::WorkspaceManager;

use super::ignore::ignored_by_git;
use super::listing::{list_folder, FileEntry};

/// The entries of the folder at `path`, relative to `root`, which must be a registered project's
/// folder or a worktree git lists for one; empty `path` lists the root itself. Runs off the async
/// workers, so a slow drive holds up only this listing.
#[tauri::command]
pub async fn project_files_list(
    root: String,
    path: String,
    manager: State<'_, WorkspaceManager>,
) -> Result<Vec<FileEntry>, String> {
    let manager = manager.inner().clone();
    tokio::task::spawn_blocking(move || {
        let registered: Vec<String> = manager.list_projects().into_iter().map(|p| p.path).collect();
        list_folder(&registered, &root, &path, ignored_by_git)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}
