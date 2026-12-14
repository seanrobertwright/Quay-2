use tauri::State;

use crate::slices::workspace::WorkspaceManager;

use super::ignore::ignored_by_git;
use super::listing::{list_folder, FolderPage};
use super::watch::{FolderWatches, WatchOutcome};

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

/// Watches the folder at `path` inside `root` for live updates (#1316), with the same checks as
/// [`project_files_list`]. Each change to its entries is sent, debounced, as
/// [`super::watch::FOLDER_CHANGED_EVENT`]. Reports when the folder is over the per-root limit or
/// ignored by git, in which case it isn't watched.
#[tauri::command]
pub async fn project_files_watch(
    root: String,
    path: String,
    manager: State<'_, WorkspaceManager>,
    watches: State<'_, FolderWatches>,
) -> Result<WatchOutcome, String> {
    let manager = manager.inner().clone();
    let watches = watches.inner().clone();
    tokio::task::spawn_blocking(move || {
        let registered: Vec<String> = manager.list_projects().into_iter().map(|p| p.path).collect();
        watches.watch(&registered, &root, &path)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// Stops watching the folder at `path` inside `root`; nothing happens when it isn't watched.
#[tauri::command]
pub fn project_files_unwatch(root: String, path: String, watches: State<'_, FolderWatches>) -> Result<(), String> {
    watches.unwatch(&root, &path)
}
