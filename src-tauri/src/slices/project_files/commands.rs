use tauri::State;

use crate::slices::workspace::WorkspaceManager;

use super::ignore::ignored_by_git;
use super::listing::{list_folder, FolderPage};

/// The page starting at `offset` of the entries of the folder at `path`, relative to `root`, which
/// must be a registered project's folder or a worktree git lists for one; empty `path` lists the
/// root itself. Runs off the async workers, so a slow drive holds up only this listing.
#[tauri::command]
pub async fn project_files_list(
    root: String,
    path: String,
    offset: usize,
    manager: State<'_, WorkspaceManager>,
) -> Result<FolderPage, String> {
    let manager = manager.inner().clone();
    tokio::task::spawn_blocking(move || {
        let registered: Vec<String> = manager.list_projects().into_iter().map(|p| p.path).collect();
        list_folder(&registered, &root, &path, offset, ignored_by_git)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}
