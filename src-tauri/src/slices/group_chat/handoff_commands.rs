//! The command behind Run in one terminal: the room manager plans the handoff and records it, and
//! the launch it asks for opens an ordinary Quay terminal, the same way the New terminal dialog
//! does. After launch the terminal is no different from any other.

use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, State};

use super::manager::handoff::{run_kind, TerminalChoice, TerminalLaunch};
use super::manager::RoomManager;
use super::room::RoomView;
use crate::slices::bridge::state::BridgeState;
use crate::slices::pty::manager::PtyManager;
use crate::slices::pty::models::{SpawnTerminalRequest, TerminalInfo};
use crate::slices::workspace::manager::WorkspaceManager;
use crate::slices::workspace::show_project_for_work;

/// What a handoff to a terminal answers: the room, now Handed off, and the terminal it opened.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandedOffToTerminal {
    pub room: RoomView,
    pub terminal: TerminalInfo,
}

/// The custom flags a handoff terminal launches with: the project's own, as a new terminal of the
/// project gets them, then the resume arguments.
fn launch_flags(project_flags: Option<String>, resume_args: &[String]) -> Option<String> {
    let flags: Vec<String> = project_flags.into_iter().chain(resume_args.iter().cloned()).filter(|f| !f.trim().is_empty()).collect();
    (!flags.is_empty()).then(|| flags.join(" "))
}

/// How long a terminal that resumes a session must keep running before the resume counts. A CLI
/// that rejects its resume argument (its session file is gone, say) prints why and exits; that
/// launch counts as failed, and the room manager launches the terminal once more, fresh.
///
/// The CLI runs from the moment the terminal is spawned, with no pane mounted yet, because the
/// PTY session answers the cursor query ConPTY opens every session with. So a rejection lands
/// inside the grace. On a busy Windows machine PiG 0.5.1 rejected a session that never existed
/// after 0.3 to 6.3 seconds, most often within 2, so the grace leaves room above the slowest.
const RESUME_GRACE: Duration = Duration::from_secs(8);

/// How often the resume grace asks whether the terminal exited.
const RESUME_POLL: Duration = Duration::from_millis(100);

/// Whether a terminal is still running at the end of `grace`, asking `exited` every `poll` and
/// answering false as soon as it says yes. It asks at least once.
fn stayed_up(grace: Duration, poll: Duration, mut exited: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + grace;
    loop {
        if exited() {
            return false;
        }
        if Instant::now() >= deadline {
            return true;
        }
        std::thread::sleep(poll);
    }
}

/// Approve and start work, Run in one terminal: opens one terminal in the room's folder that
/// resumes the chosen seat's session with the brief as its first message, and hands the room off.
/// `cols` and `rows` are the size the stage lays a new terminal out at.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn group_chat_hand_off_to_terminal(
    room_id: String,
    choice: TerminalChoice,
    cols: Option<u16>,
    rows: Option<u16>,
    rooms: State<'_, RoomManager>,
    pty_manager: State<'_, PtyManager>,
    bridge_state: State<'_, BridgeState>,
    workspace_manager: State<'_, WorkspaceManager>,
    app_handle: AppHandle,
) -> Result<HandedOffToTerminal, String> {
    let rooms = rooms.inner().clone();
    let pty_manager = pty_manager.inner().clone();
    let bridge = bridge_state.inner().clone();
    let workspace = workspace_manager.inner().clone();
    let app = app_handle.clone();
    // Off the async runtime: an OpenCode launch waits for its server
    let handed_off = tokio::task::spawn_blocking(move || -> Result<HandedOffToTerminal, String> {
        let mut opened: Option<TerminalInfo> = None;
        let open = |launch: &TerminalLaunch| -> Result<String, String> {
            let terminal_id = format!("term-{}", uuid::Uuid::new_v4().simple());
            let settings = workspace.get_project_settings(&launch.folder);
            let (workspace_env, project_flags) = match settings {
                Some((env, flags)) => (Some(env), flags),
                None => (None, None),
            };
            let request = SpawnTerminalRequest {
                id: Some(terminal_id.clone()),
                name: Some(launch.name.clone()),
                project_path: launch.folder.clone(),
                run_kind: run_kind(launch.cli),
                permission_mode: Some(launch.permission_mode),
                command_text: None,
                archon_launch: None,
                rows,
                cols,
                env_vars: None,
                custom_flags: launch_flags(project_flags, &launch.resume_args),
                initial_prompt: Some(launch.prompt.clone()),
            };
            let token = bridge.token_for(&terminal_id);
            let terminal = pty_manager.spawn(request, workspace_env, bridge.port(), token, app_handle.clone())?;
            let id = terminal.id.clone();
            let resuming = !launch.resume_args.is_empty();
            let exited = || pty_manager.get_info(&id).is_none_or(|info| info.exit_code.is_some());
            if resuming && !stayed_up(RESUME_GRACE, RESUME_POLL, exited) {
                // Never shown on the stage, so it goes from the terminal list
                let _ = pty_manager.kill(&id);
                return Err("The CLI ended right after it started, so it didn't take the session.".to_string());
            }
            opened = Some(terminal);
            Ok(id)
        };
        let room = rooms.hand_off_to_terminal(&room_id, &choice, open)?;
        let terminal = opened.ok_or_else(|| "The handoff opened no terminal.".to_string())?;
        Ok(HandedOffToTerminal { room, terminal })
    })
    .await
    .map_err(|e| format!("The plan couldn't be handed off: {e}"))??;
    // A hidden project never has a running terminal: the handoff's terminal shows it again
    show_project_for_work(&app, handed_off.terminal.project_path.clone()).await;
    Ok(handed_off)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::slices::group_chat::adapters::Cli;
    use crate::slices::pty::models::RunKind;

    #[test]
    fn a_terminal_that_exits_within_the_grace_did_not_stay_up() {
        let mut polls = 0;
        let up = stayed_up(Duration::from_secs(5), Duration::ZERO, || {
            polls += 1;
            polls >= 3
        });
        assert!(!up, "the CLI ended right after it started");
        assert_eq!(polls, 3, "it stops asking once the terminal exited");
    }

    #[test]
    fn a_terminal_still_running_after_the_grace_stayed_up() {
        assert!(stayed_up(Duration::from_millis(30), Duration::from_millis(5), || false));
        assert!(stayed_up(Duration::ZERO, Duration::ZERO, || false), "a zero grace asks once");
    }

    #[test]
    fn a_handoff_terminal_keeps_the_projects_flags_and_adds_only_the_resume_arguments() {
        let resume = vec!["--resume".to_string(), "0b9d4a52-6a1e-4c1f-9d55-3f0b8d7e2a10".to_string()];
        assert_eq!(
            launch_flags(Some("--model opus".to_string()), &resume).as_deref(),
            Some("--model opus --resume 0b9d4a52-6a1e-4c1f-9d55-3f0b8d7e2a10")
        );
        assert_eq!(launch_flags(None, &resume).as_deref(), Some("--resume 0b9d4a52-6a1e-4c1f-9d55-3f0b8d7e2a10"));
        assert_eq!(launch_flags(Some("  ".to_string()), &[]), None);
        assert_eq!(launch_flags(None, &[]), None);
    }

    #[test]
    fn each_seat_cli_opens_its_own_terminal_kind() {
        let table = [
            (Cli::Claude, RunKind::Claude),
            (Cli::Codex, RunKind::Codex),
            (Cli::Pig, RunKind::Pig),
            (Cli::OpenCode, RunKind::OpenCode),
            (Cli::Antigravity, RunKind::Antigravity),
        ];
        for (cli, kind) in table {
            assert_eq!(run_kind(cli), kind, "{cli:?}");
        }
    }
}
