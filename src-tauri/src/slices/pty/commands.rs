use tauri::{AppHandle, Emitter, State};

use super::manager::PtyManager;
use super::models::{is_repo_name, SpawnTerminalRequest, TerminalInfo, TerminalLink, TerminalOutputPayload};
use crate::slices::bridge::state::BridgeState;
use crate::slices::card_record::CardRecord;
use crate::slices::orchestrator::A2ARouter;
use crate::slices::workspace::show_project_for_work;

#[tauri::command]
pub async fn spawn_terminal(
    mut request: SpawnTerminalRequest,
    pty_manager: State<'_, PtyManager>,
    bridge_state: State<'_, BridgeState>,
    workspace_manager: State<'_, crate::slices::workspace::manager::WorkspaceManager>,
    app_handle: AppHandle,
) -> Result<TerminalInfo, String> {
    let terminal_id = request
        .id
        .clone()
        .unwrap_or_else(|| format!("term-{}", uuid::Uuid::new_v4().simple()));
    request.id = Some(terminal_id.clone());

    // Inherit workspace environment variables and custom flags
    let mut workspace_env = None;
    if let Some((proj_env, proj_flags)) =
        workspace_manager.get_project_settings(&request.project_path)
    {
        workspace_env = Some(proj_env);

        if request.custom_flags.is_none() && proj_flags.is_some() {
            request.custom_flags = proj_flags;
        }
    }

    let port = bridge_state.port();
    let token = bridge_state.token_for(&terminal_id);

    // Off the async runtime: an OpenCode launch probes OpenCode's version, and a 2.x one waits
    // for its server
    let pty_manager = pty_manager.inner().clone();
    let app = app_handle.clone();
    let terminal = tokio::task::spawn_blocking(move || pty_manager.spawn(request, workspace_env, port, token, app_handle))
        .await
        .map_err(|e| format!("Quay couldn't open the terminal: {}", e))??;
    // A hidden project never has a running terminal: starting one in it shows it again
    show_project_for_work(&app, terminal.project_path.clone()).await;
    Ok(terminal)
}

#[tauri::command]
pub async fn get_terminal_output(
    terminal_id: String,
    pty_manager: State<'_, PtyManager>,
) -> Result<TerminalOutputPayload, String> {
    pty_manager.get_output(&terminal_id)
}

/// Saves what every running terminal shows, for a shutdown that skips Quay's exit event,
/// such as an update's installer closing it.
#[tauri::command]
pub async fn save_terminal_screens(pty_manager: State<'_, PtyManager>) -> Result<(), String> {
    pty_manager.save_all_screens();
    Ok(())
}

#[tauri::command]
pub async fn write_pty(
    terminal_id: String,
    data: String,
    pty_manager: State<'_, PtyManager>,
) -> Result<(), String> {
    pty_manager.write_from_operator(&terminal_id, &data)
}

#[tauri::command]
pub async fn resize_pty(
    terminal_id: String,
    rows: u16,
    cols: u16,
    pty_manager: State<'_, PtyManager>,
) -> Result<(), String> {
    pty_manager.resize(&terminal_id, rows, cols)
}

#[tauri::command]
pub async fn kill_terminal(
    terminal_id: String,
    pty_manager: State<'_, PtyManager>,
    bridge_state: State<'_, BridgeState>,
) -> Result<(), String> {
    bridge_state.cancel_pending_permissions_for_terminal(&terminal_id);
    pty_manager.kill(&terminal_id)
}

#[tauri::command]
pub async fn list_terminals(
    pty_manager: State<'_, PtyManager>,
) -> Result<Vec<TerminalInfo>, String> {
    Ok(pty_manager.list())
}

#[tauri::command]
pub async fn rename_terminal(
    terminal_id: String,
    name: String,
    pty_manager: State<'_, PtyManager>,
) -> Result<(), String> {
    pty_manager.rename(&terminal_id, &name)
}

/// Records the terminal's link, which the frontend resolved from a signal or a pin, and saves it.
/// An action card's send sets `via_card`, which the card record's `linked` and
/// `pull_request_linked` lines carry, beside `own_repo`, the terminal's own repository as
/// `owner/name` when the frontend knows it.
#[tauri::command]
pub async fn set_terminal_link(
    terminal_id: String,
    link: TerminalLink,
    via_card: Option<bool>,
    own_repo: Option<String>,
    pty_manager: State<'_, PtyManager>,
    card_record: State<'_, CardRecord>,
) -> Result<(), String> {
    save_link(&pty_manager, &card_record, &terminal_id, link, via_card.unwrap_or(false), own_repo.as_deref())
}

/// Saves `link` as the terminal's link, and writes a line to the card record for each slot that
/// was empty or held another ticket or pull request: `linked` for the ticket slot, then
/// `pull_request_linked` for the pull request slot, each saying whether a card's send did it with
/// `via_card`. A ref the link holds without a repository is in `own_repo`, the terminal's own,
/// which the line names when it is given. A save that leaves both slots as they were writes
/// nothing, and one whose `own_repo` is not `owner/name` saves nothing.
pub fn save_link(
    pty_manager: &PtyManager,
    card_record: &CardRecord,
    terminal_id: &str,
    link: TerminalLink,
    via_card: bool,
    own_repo: Option<&str>,
) -> Result<(), String> {
    if let Some(repo) = own_repo
        && !is_repo_name(repo)
    {
        return Err(format!("Not a repository (owner/name): {}", repo));
    }
    for mut linked in pty_manager.set_link(terminal_id, link)? {
        if linked.target.repo.is_none() {
            linked.target.repo = own_repo.map(str::to_string);
        }
        card_record.linked(&linked, via_card);
    }
    Ok(())
}

/// The PiG version Quay's PiG extension was tested with, for the tag Mission Control shows on
/// a PiG terminal whose extension isn't reporting.
#[tauri::command]
pub fn get_pig_tested_version() -> &'static str {
    super::plugin_watch::PIG_TESTED_VERSION
}

/// Hides the plugin hint in the terminal's pane until it is relaunched.
#[tauri::command]
pub async fn dismiss_plugin_hint(
    terminal_id: String,
    pty_manager: State<'_, PtyManager>,
    app_handle: AppHandle,
) -> Result<(), String> {
    let status = pty_manager
        .dismiss_plugin_hint(&terminal_id)
        .ok_or_else(|| format!("Terminal {} not found", terminal_id))?;
    let _ = app_handle.emit("terminal-status", status);
    Ok(())
}

#[tauri::command]
pub async fn relaunch_terminal(
    terminal_id: String,
    rows: Option<u16>,
    cols: Option<u16>,
    pty_manager: State<'_, PtyManager>,
    bridge_state: State<'_, BridgeState>,
    workspace_manager: State<'_, crate::slices::workspace::manager::WorkspaceManager>,
    a2a_router: State<'_, A2ARouter>,
    app_handle: AppHandle,
) -> Result<TerminalInfo, String> {
    // No turn of the new launch answers a message typed into the old one. A Claude terminal's
    // plugin already said so with `session.ended`; a Codex terminal reports no session end.
    a2a_router.forget_turns(&terminal_id);

    // Relaunch re-reads workspace env vars, which `PtyManager::relaunch` adds to the terminal's
    // own, so a restarted terminal matches a fresh spawn. Its launch flags come from the stored
    // terminal info, so they are not re-merged here.
    let workspace_env = pty_manager
        .get_info(&terminal_id)
        .and_then(|info| workspace_manager.get_project_settings(&info.project_path))
        .map(|(env, _flags)| env);

    let port = bridge_state.port();
    let token = bridge_state.token_for(&terminal_id);
    // The pane's fitted size; a zero dimension falls back to the session default.
    let rows = rows.filter(|&n| n > 0);
    let cols = cols.filter(|&n| n > 0);
    // Off the async runtime, as `spawn_terminal` is
    let pty_manager = pty_manager.inner().clone();
    let app = app_handle.clone();
    let terminal = tokio::task::spawn_blocking(move || {
        pty_manager.relaunch(&terminal_id, rows, cols, port, token, workspace_env, app_handle)
    })
    .await
    .map_err(|e| format!("Quay couldn't relaunch the terminal: {}", e))??;
    // A relaunch is new work, so it shows a hidden project as `spawn_terminal` does
    show_project_for_work(&app, terminal.project_path.clone()).await;
    Ok(terminal)
}

