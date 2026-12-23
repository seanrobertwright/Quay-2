pub mod atomic_file;
pub mod dates;
pub mod day_record;
pub mod feature_tracking;
pub mod rel_path;
pub mod single_instance;
pub mod slices;
pub mod spawn;
#[cfg(test)]
pub(crate) mod test_support;
pub mod webview;
pub mod webview_debug_port;
pub mod webview_recovery;

use tauri::{Emitter, Manager};

use slices::archon::{
    archon_check_health, archon_check_service, archon_get_run_detail, archon_get_runs,
    archon_get_workflows, archon_parse_repo_specs, archon_run_action, archon_run_place_args,
};
use slices::audit::run_pre_pr_audit;
use slices::card_record::{commands::record_card_event, CardRecord};
use slices::bridge::port::{parse_bridge_port, BRIDGE_PORT_VAR};
use slices::bridge::{
    get_bridge_port, get_pending_permissions, resolve_permission, set_terminal_live_mode,
    BridgeServer, BridgeState,
};
use slices::connect::handshake::{report_handshakes, terminal_handshake};
use slices::connect::{antigravity_connect, antigravity_connection, antigravity_remove, Connect};
use slices::git::{
    card_branch::{git_branch_use, git_default_branch, git_fetch_branch},
    check_git_worktree_clean, create_git_worktree, git_graph_close, git_graph_more, git_graph_open, git_graph_refresh, git_graph_watch, git_refs, git_repo_fingerprint,
    git_commit, git_commit_context, git_commit_details, git_commit_files, git_compare_files, git_compare_order, git_log_search, git_search_cancel, git_search_more, git_verify_commit, git_conflict_hand_off, git_conflict_hand_offs, git_conflict_mark_resolved, git_conflict_open, git_conflict_remove, git_conflict_reset, git_conflict_save, git_conflict_take_back, git_conflict_take_side, git_copy_discarded, git_discard_paths, git_discard_selection, git_file_bytes, git_file_diff, git_restore_discarded, git_speedup_apply, git_speedup_check, git_ignore_folder, git_branch_create, git_branch_delete, git_branch_rename, git_branch_set_upstream, git_checkout, git_tag_create, git_tag_delete, git_fetch, git_pull, git_push, git_push_delete, git_push_lease_plan, git_push_tag, git_tag_remotes, git_sync_status, git_op_abort, git_op_cancel, git_op_continue, git_op_skip, git_operation_state, git_stage_paths, git_stage_selection, git_status, git_unstage_paths, git_version_check, is_git_repo, list_git_worktrees,
    remove_git_worktree, topos_repo_filters, topos_settings_read, topos_settings_write, GitOps, GitSearches, StagingLocks, ToposSettingsStore,
    GraphSessions,
};
use slices::github::{
    check_gh_cli_installed, close_github_pr, comment_on_github_pr, count_open_github_prs, delete_github_branch,
    get_github_check_log, get_github_issue, get_github_pr_checks, get_github_pr_commits, get_github_pr_files,
    get_github_pr_readiness, get_github_pr_timeline, get_github_repo_info, get_github_viewer, list_github_issues, list_github_prs, probe_github_changes,
    project_has_github_remote,
    merge_github_pr, reopen_github_pr, restore_github_branch, close_github_issue, comment_on_github_issue,
    edit_github_issue_assignees, edit_github_issue_labels, get_github_issue_choices, get_github_issue_status,
    reopen_github_issue, set_github_issue_type,
};
use slices::group_chat::{
    group_chat_discard, group_chat_interject, group_chat_pause, group_chat_resume, group_chat_room, group_chat_rooms,
    group_chat_start, group_chat_stop, RoomManager, ROOM_CHANGED_EVENT,
};
use slices::group_chat::{group_chat_go_to_gate_now, group_chat_raise_budget, group_chat_set_budget};
use slices::logging::open_logs_folder;
use slices::machina::{
    machina_abort, machina_accept_and_merge, machina_approve_project_config,
    machina_bind_author_terminal,
    machina_get_project_info, machina_get_status, machina_list_work_orders,
    machina_preview_author_message, machina_remove_worktree, machina_resolve_hold,
    machina_resume, machina_run_gate, machina_save_project_config, machina_send_to_author,
    machina_set_loop_mode, machina_submit_work_order, MachinaManager,
};
use slices::orchestrator::{
    a2a_broadcast_toast, a2a_clear_messages, a2a_get_messages, a2a_send_prompt,
    list_saved_swarms, remove_saved_swarm, save_swarm, swarm_launch_prompts, A2ARouter,
    SwarmStore,
};
use slices::praxis::{
    praxis_binding_suggestions, praxis_changes, praxis_check_binding, praxis_check_context, praxis_check_grant, praxis_check_graph_workflow, praxis_check_trigger,
    praxis_contract_triggers, praxis_delete, praxis_diff, praxis_graph_pin, praxis_graph_workflow_bundle, praxis_graph_workflow_changes, praxis_graph_workflow_triggers, praxis_list, praxis_trigger_changes, praxis_trigger_digest,
    praxis_path, praxis_read, praxis_rename, praxis_reveal, praxis_save, praxis_validate,
};
use slices::praxis::host::{
    praxis_cli_settings_read, praxis_cli_settings_write, praxis_host_agents, praxis_host_cancel, praxis_host_condition, praxis_host_graph_check,
    praxis_host_graph_revision, praxis_host_graph_revisions, praxis_host_graph_run, praxis_host_graph_runs, praxis_host_graph_show, praxis_host_graph_status,
    praxis_host_graph_submit, praxis_host_graph_withdraw, praxis_host_graphs_list, praxis_host_run, praxis_host_runs, praxis_host_status, praxis_host_template_preview, praxis_host_terminal_argv, praxis_host_trigger_check, praxis_host_trigger_disable, praxis_host_trigger_fires, praxis_host_trigger_retire, praxis_host_trigger_revision, praxis_host_trigger_revisions, praxis_host_trigger_show, praxis_host_trigger_submit, praxis_host_trigger_withdraw, praxis_host_triggers_list, praxis_host_event_sources_list, praxis_host_workflow_show, praxis_host_workflows_list,
    PraxisCli,
};
use slices::pty::{
    dismiss_plugin_hint, get_pig_tested_version, get_terminal_output, kill_terminal, list_terminals, relaunch_terminal,
    rename_terminal, resize_pty, save_terminal_screens, set_terminal_link, spawn_terminal, windows_build_number, write_pty,
    PtyManager,
};
use slices::redirection_guard::{
    dismiss_redirection_guard_warning, get_redirection_guard_warning, RedirectionGuardState,
};
use slices::sessions::{get_claude_stats, list_claude_sessions, HiddenSessions};
use slices::surface::{
    surface_answer, surface_checks, surface_dismiss, surface_dismiss_locked, surface_function_fired, surface_image,
    surface_list, surface_move, surface_open_page, surface_save_unsent, surface_show_file, surface_verdict, AppWebview, SurfaceTools,
};
use slices::workspace::{
    add_project, get_active_project, get_project_views, inspect_folder, list_folder, list_projects,
    list_recent_projects, open_file_in_vscode, open_in_vscode, open_project_places, remove_project, reorder_projects, save_project_view,
    set_active_project, set_project_hidden,
    update_project_settings, validate_path, WorkspaceManager,
};

/// Opens the main window's WebView2 debug port when `QUAY_WEBVIEW_DEBUG_PORT` asks for one, by
/// giving the `main` window's config the arguments before the app is built. The webview
/// recovery builds a lost main window from the same config, so a rebuilt window opens the port
/// too. A bad value stops Quay here, naming the variable, rather than being ignored.
fn with_webview_debug_port(mut context: tauri::Context) -> tauri::Context {
    let raw = std::env::var_os(webview_debug_port::WEBVIEW_DEBUG_PORT_VAR);
    let raw = raw.as_deref().map(|value| value.to_string_lossy());
    let port = match webview_debug_port::parse_webview_debug_port(raw.as_deref()) {
        Ok(port) => port,
        Err(e) => {
            tracing::error!("Quay can't start: {e}");
            panic!("{e}");
        }
    };
    if let Some(args) = webview_debug_port::main_window_browser_args(port) {
        let windows = context.config_mut().app.windows.iter_mut();
        for window in windows.filter(|window| window.label == webview_recovery::MAIN_WINDOW) {
            window.additional_browser_args = Some(args.clone());
        }
        tracing::info!("The main window's WebView2 debug port is open: {args}");
    }
    context
}

/// How long a launch keeps trying for a data folder whose Quay holds it without answering, as one
/// does while it exits for an update's relaunch, before the launch gives up.
const RELAUNCH_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// Brings the main window to the front for a later launch: unminimized, shown and focused. The
/// window is looked up by label each time, as the webview recovery can build a new one.
fn show_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window(webview_recovery::MAIN_WINDOW) else {
        tracing::warn!("A later launch asked for the main window, and there is none");
        return;
    };
    for (step, result) in [
        ("unminimize", window.unminimize()),
        ("show", window.show()),
        ("focus", window.set_focus()),
    ] {
        if let Err(e) = result {
            tracing::warn!("A later launch asked for the main window, and it could not {step}: {e}");
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Held until the app exits so the background log writer keeps draining.
    let _log_guard = slices::logging::init(&slices::logging::logs_dir());

    // One Quay per data folder (#1136), decided before anything that restores, starts or binds.
    // A later launch asks the running Quay to show its window and exits with success.
    let shown_app = std::sync::Arc::new(std::sync::OnceLock::<tauri::AppHandle>::new());
    let mut instance = {
        let shown_app = shown_app.clone();
        let on_show = move || {
            if let Some(app) = shown_app.get() {
                show_main_window(app);
            }
        };
        match single_instance::claim(&slices::workspace::manager::storage_dir(), RELAUNCH_WAIT, on_show) {
            Ok(single_instance::Claim::First(guard)) => Some(guard),
            Ok(single_instance::Claim::AnotherInstance) => {
                tracing::info!("Another Quay uses this data folder; it was asked to show its window, and this launch exits");
                return;
            }
            Err(e) => {
                tracing::error!("The single-instance check failed, so Quay starts without it: {e}");
                None
            }
        }
    };

    let context = with_webview_debug_port(tauri::generate_context!());
    // After logging starts, so its one line reaches the daily log (#629)
    let redirection_guard = RedirectionGuardState::check_at_startup();
    #[cfg(windows)]
    slices::connect::relay_leftovers::sweep_at_startup();

    let pty_manager = PtyManager::new();
    let bridge_state = BridgeState::new();
    let conversation_history = slices::conversation_history::History::start();
    bridge_state.set_history(conversation_history.clone());
    let workspace_manager = WorkspaceManager::new();
    let a2a_router = A2ARouter::new();
    let machina_manager = MachinaManager::new();
    let surfaces = SurfaceTools::new();
    slices::orchestrator::connect_surfaces(&surfaces, &pty_manager, &a2a_router);
    surfaces.keep_record(slices::surface::record_folder(), std::sync::Arc::new(dates::now_ms));
    let card_record = CardRecord::default();
    card_record.keep(slices::card_record::record_folder(), std::sync::Arc::new(dates::now_ms));
    let exiting_card_record = card_record.clone();

    let pty_manager_clone = pty_manager.clone();
    let exiting_terminals = pty_manager.clone();
    let machina_pty = pty_manager.clone();
    let bridge_state_clone = bridge_state.clone();
    let a2a_router_clone = a2a_router.clone();
    let a2a_router_updates = a2a_router.clone();
    let machina_manager_clone = machina_manager.clone();
    let surfaces_clone = surfaces.clone();
    let exiting_surfaces = surfaces.clone();

    // A terminal whose status moved off the bridge's event route (it left Starting, went
    // Unknown, its OSC 7501 output moved it, or it closed) may stop holding its messages: type
    // them in, or mark them Failed, on a thread of their own since each write waits for the
    // submit delay.
    {
        let router = a2a_router.clone();
        let terminals = pty_manager.clone();
        pty_manager.set_status_watcher(move |terminal_id| {
            let router = router.clone();
            let terminals = terminals.clone();
            let terminal_id = terminal_id.to_string();
            std::thread::spawn(move || router.deliver_held(&terminal_id, &terminals));
        });
    }
    // Antigravity reports its turns in its own output, which the PTY reader hands on
    a2a_router.follow_turns(&pty_manager);

    let topos_settings = ToposSettingsStore::new();
    let room_manager = slices::group_chat::room_manager(machina_manager.clone());
    // Session history leaves out Group chat seats' sessions
    let seat_sessions = room_manager.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(pty_manager)
        .manage(bridge_state)
        .manage(conversation_history.clone())
        .manage(redirection_guard)
        .manage(workspace_manager)
        .manage(a2a_router)
        .manage(SwarmStore::new())
        .manage(machina_manager)
        .manage(surfaces)
        .manage(card_record)
        .manage(GraphSessions::default())
        .manage(slices::project_files::watch::FolderWatches::default())
        .manage(GitOps::default())
        .manage(GitSearches::default())
        .manage(StagingLocks::default())
        .manage(topos_settings.clone())
        .manage(PraxisCli::new())
        .manage(Connect::for_operator())
        .manage(webview_recovery::WebviewRecovery::default())
        .manage(room_manager)
        .manage(HiddenSessions::new(move || seat_sessions.seat_session_ids()))
        .manage(slices::group_chat::presets::PresetStore::new())
        .setup(move |app| {
            // Feature tracking for this run. The Usage data section of Settings turns it off, and
            // then nothing is written.
            let mut trusted_origins = vec!["http://tauri.localhost".to_string(), "tauri://localhost".to_string()];
            if tauri::is_dev() {
                trusted_origins.push("http://localhost:1420".to_string());
            }
            // Quay starts without it when it can't start.
            if let Err(e) = feature_tracking::setup_tracking(app.handle(), feature_tracking::SetupOptions {
                trusted_origins,
                os: None,
                max_bytes: None,
                on_error: Some(Box::new(|e: &str| tracing::warn!("{}", e))),
            }) {
                tracing::error!("Feature tracking not started: {}", e);
            }

            let app_handle = app.handle().clone();
            // A later launch's request from here on shows the main window
            let _ = shown_app.set(app_handle.clone());
            surfaces_clone.set_webview(AppWebview(app_handle.clone()));
            if let Some(window) = app.get_webview_window(webview_recovery::MAIN_WINDOW) {
                webview_recovery::watch(&window);
            }

            // Every trail entry the router adds or changes updates Mission Control's trail,
            // and a message raises its toast when it is typed in, waited on or not.
            let a2a_events = webview::WebviewEvents::to_app(app_handle.clone());
            let history_terminals = pty_manager_clone.clone();
            a2a_router_updates
                .set_trail_listener(move |msg| {
                    let folder = history_terminals.get_info(&msg.to_terminal).or_else(|| history_terminals.get_info(&msg.from_terminal)).map(|t| t.project_path).unwrap_or_default();
                    let (conversation, entries) = slices::conversation_history::capture::a2a(&folder, msg);
                    conversation_history.capture(conversation, entries);
                    slices::orchestrator::emit_message(&a2a_events, msg);
                });

            // Tell the window of each terminal's handshake with the MCP server (#733)
            report_handshakes(&pty_manager_clone, webview::WebviewEvents::to_app(app_handle.clone()));

            // Forward Machina changes as events and connect it to the terminals; this
            // also starts queued work orders that are ready.
            let machina_events = app_handle.clone();
            machina_manager_clone.start_supervisor(
                move |status| {
                    let _ = machina_events.emit("machina-state-updated", status);
                },
                machina_pty,
            );

            // Each change to a Group chat room reaches its stage tab, the room whole.
            let group_chat_events = app_handle.clone();
            app.state::<RoomManager>().on_change(move |room| {
                let _ = group_chat_events.emit(ROOM_CHANGED_EVENT, room);
            });
            let group_chat_removals = app_handle.clone();
            app.state::<RoomManager>().on_removed(move |id| {
                let _ = group_chat_removals.emit(slices::group_chat::commands::ROOM_REMOVED_EVENT, id);
            });

            // Topos's repository watch is the only source of `git-repo-changed` (#354, #379).
            let git_events = app_handle.clone();
            app.state::<GraphSessions>().on_repo_changed(move |change| {
                let _ = git_events.emit("git-repo-changed", change);
            });

            // An expanded folder of a Files section that changed reaches its tree (#1316).
            let files_events = app_handle.clone();
            app.state::<slices::project_files::watch::FolderWatches>().on_folder_changed(move |change| {
                let _ = files_events.emit(slices::project_files::watch::FOLDER_CHANGED_EVENT, change);
            });

            // A project's Praxis host condition reaches the builder as `praxis-host-condition` (#446).
            let praxis_events = app_handle.clone();
            app.state::<PraxisCli>().on_condition_changed(move |change| {
                let _ = praxis_events.emit("praxis-host-condition", change);
            });

            // The System One connection adopts a laya-serve on the local Laya's port, or starts its
            // own when the port is free, while running it is on (#1344, #1345).
            let system_one_events = app_handle.clone();
            app.manage(slices::system_one::SystemOne::start(
                slices::system_one::settings::load(),
                move |snapshot| {
                    let _ = system_one_events.emit(slices::system_one::commands::SYSTEM_ONE_CHANGED_EVENT, snapshot);
                },
            ));

            // Launch the claude-mod-events HTTP bridge & MCP server on a Tokio task.
            // A bad QUAY_BRIDGE_PORT stops the bridge instead of falling back to random.
            match parse_bridge_port(std::env::var(BRIDGE_PORT_VAR)) {
                Ok(pinned_port) => {
                    tauri::async_runtime::spawn(async move {
                        if let Err(e) = BridgeServer::start(
                            bridge_state_clone,
                            pty_manager_clone,
                            a2a_router_clone,
                            machina_manager_clone,
                            surfaces_clone,
                            app_handle,
                            pinned_port,
                        )
                        .await
                        {
                            tracing::error!("Failed to start bridge server: {}", e);
                        }
                    });
                }
                Err(e) => tracing::error!("Bridge server not started: {}", e),
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            slices::conversation_history::commands::history_list,
            slices::conversation_history::commands::history_page,
            slices::conversation_history::commands::history_chunk,
            slices::conversation_history::commands::history_agent,
            slices::conversation_history::commands::history_limits,
            slices::conversation_history::commands::history_preview,
            slices::conversation_history::commands::history_apply,
            open_logs_folder,
            record_card_event,
            get_redirection_guard_warning,
            dismiss_redirection_guard_warning,
            get_bridge_port,
            spawn_terminal,
            get_terminal_output,
            write_pty,
            resize_pty,
            kill_terminal,
            list_terminals,
            rename_terminal,
            set_terminal_link,
            relaunch_terminal,
            save_terminal_screens,
            dismiss_plugin_hint,
            get_pig_tested_version,
            windows_build_number,
            terminal_handshake,
            list_projects,
            add_project,
            remove_project,
            reorder_projects,
            set_project_hidden,
            set_active_project,
            get_active_project,
            update_project_settings,
            open_in_vscode,
            open_file_in_vscode,
            get_project_views,
            save_project_view,
            validate_path,
            list_folder,
            inspect_folder,
            open_project_places,
            list_recent_projects,
            a2a_send_prompt,
            a2a_broadcast_toast,
            a2a_get_messages,
            a2a_clear_messages,
            list_saved_swarms,
            save_swarm,
            remove_saved_swarm,
            swarm_launch_prompts,
            resolve_permission,
            get_pending_permissions,
            set_terminal_live_mode,
            is_git_repo,
            list_git_worktrees,
            slices::project_files::project_files_list,
            slices::project_files::project_files_watch,
            slices::project_files::project_files_unwatch,
            create_git_worktree,
            git_default_branch,
            git_branch_use,
            git_fetch_branch,
            check_git_worktree_clean,
            remove_git_worktree,
            git_version_check,
            git_graph_open,
            git_graph_more,
            git_graph_close,
            git_graph_refresh,
            git_graph_watch,
            git_repo_fingerprint,
            git_refs,
            git_op_cancel,
            git_status,
            git_stage_paths,
            git_unstage_paths,
            git_ignore_folder,
            git_file_diff,
            git_commit_details,
            git_commit_files,
            git_compare_order,
            git_compare_files,
            git_log_search,
            git_search_more,
            git_search_cancel,
            git_verify_commit,
            git_stage_selection,
            git_file_bytes,
            git_discard_selection,
            git_discard_paths,
            git_restore_discarded,
            git_copy_discarded,
            git_commit_context,
            git_commit,
            git_operation_state,
            git_conflict_open,
            git_conflict_save,
            git_conflict_reset,
            git_conflict_take_side,
            git_conflict_remove,
            git_conflict_mark_resolved,
            git_conflict_hand_off,
            git_conflict_take_back,
            git_conflict_hand_offs,
            git_op_continue,
            git_op_skip,
            git_op_abort,
            git_checkout,
            git_branch_create,
            git_branch_rename,
            git_branch_set_upstream,
            git_branch_delete,
            git_tag_create,
            git_tag_delete,
            git_fetch,
            git_pull,
            git_push,
            git_push_lease_plan,
            git_push_tag,
            git_push_delete,
            git_tag_remotes,
            git_sync_status,
            git_speedup_check,
            git_speedup_apply,
            topos_settings_read,
            topos_settings_write,
            topos_repo_filters,
            check_gh_cli_installed,
            get_github_repo_info,
            get_github_viewer,
            list_github_issues,
            get_github_issue,
            list_github_prs,
            count_open_github_prs,
            probe_github_changes,
            project_has_github_remote,
            get_github_pr_readiness,
            merge_github_pr,
            delete_github_branch,
            restore_github_branch,
            reopen_github_pr,
            get_github_pr_checks,
            get_github_check_log,
            get_github_pr_timeline,
            comment_on_github_pr,
            close_github_pr,
            get_github_issue_status,
            get_github_issue_choices,
            comment_on_github_issue,
            close_github_issue,
            reopen_github_issue,
            edit_github_issue_assignees,
            edit_github_issue_labels,
            set_github_issue_type,
            get_github_pr_files,
            get_github_pr_commits,
            surface_answer,
            surface_checks,
            surface_dismiss,
            surface_dismiss_locked,
            surface_function_fired,
            surface_image,
            surface_list,
            surface_move,
            surface_open_page,
            surface_save_unsent,
            surface_show_file,
            surface_verdict,
            antigravity_connect,
            antigravity_connection,
            antigravity_remove,
            run_pre_pr_audit,
            list_claude_sessions,
            get_claude_stats,
            archon_check_health,
            archon_check_service,
            archon_get_workflows,
            archon_get_runs,
            archon_get_run_detail,
            archon_run_action,
            archon_parse_repo_specs,
            archon_run_place_args,
            machina_get_status,
            machina_list_work_orders,
            machina_submit_work_order,
            machina_bind_author_terminal,
            machina_send_to_author,
            machina_preview_author_message,
            machina_run_gate,
            machina_resolve_hold,
            machina_accept_and_merge,
            machina_abort,
            machina_resume,
            machina_remove_worktree,
            machina_set_loop_mode,
            machina_get_project_info,
            machina_save_project_config,
            machina_approve_project_config,
            group_chat_start,
            group_chat_rooms,
            group_chat_room,
            group_chat_discard,
            group_chat_pause,
            group_chat_resume,
            group_chat_stop,
            group_chat_interject,
            group_chat_set_budget,
            group_chat_raise_budget,
            group_chat_go_to_gate_now,
            slices::group_chat::commands::group_chat_live_room,
            slices::group_chat::commands::group_chat_folder_found,
            slices::group_chat::installed::group_chat_seat_clis,
            slices::group_chat::commands::group_chat_codex_windows_sandbox,
            slices::group_chat::commands::group_chat_stop_rooms_in,
            slices::group_chat::commands::group_chat_export,
            slices::group_chat::commands::group_chat_unreadable_rooms,
            slices::group_chat::commands::group_chat_delete_room_record,
            slices::group_chat::presets::group_chat_presets,
            slices::group_chat::presets::group_chat_save_preset,
            slices::group_chat::presets::group_chat_remove_preset,
            slices::group_chat::commands::group_chat_choose_plan,
            slices::group_chat::commands::group_chat_save_plan_edit,
            slices::group_chat::commands::group_chat_throw_away_plan_edit,
            slices::group_chat::commands::group_chat_approve_edit,
            slices::group_chat::commands::group_chat_send_to_review,
            slices::group_chat::commands::group_chat_another_round,
            slices::group_chat::commands::group_chat_save_plan,
            slices::group_chat::handoff_commands::group_chat_hand_off_to_terminal,
            slices::group_chat::work_order_commands::group_chat_draft_work_orders,
            slices::group_chat::work_order_commands::group_chat_edit_work_orders,
            slices::group_chat::work_order_commands::group_chat_hand_off_to_work_orders,
            praxis_binding_suggestions,
            praxis_changes,
            praxis_check_binding,
            praxis_check_graph_workflow,
            praxis_check_trigger,
            praxis_check_context,
            praxis_check_grant,
            praxis_contract_triggers,
            praxis_delete,
            praxis_diff,
            praxis_graph_pin,
            praxis_graph_workflow_bundle,
            praxis_trigger_digest,
            praxis_trigger_changes,
            praxis_graph_workflow_changes,
            praxis_graph_workflow_triggers,
            praxis_list,
            praxis_path,
            praxis_read,
            praxis_rename,
            praxis_reveal,
            praxis_save,
            praxis_validate,
            praxis_cli_settings_read,
            praxis_cli_settings_write,
            praxis_host_agents,
            praxis_host_template_preview,
            praxis_host_cancel,
            praxis_host_condition,
            praxis_host_graph_check,
            praxis_host_graph_revision,
            praxis_host_graph_revisions,
            praxis_host_graph_run,
            praxis_host_graph_runs,
            praxis_host_graph_show,
            praxis_host_graph_status,
            praxis_host_graph_submit,
            praxis_host_graph_withdraw,
            praxis_host_graphs_list,
            praxis_host_run,
            praxis_host_runs,
            praxis_host_status,
            praxis_host_terminal_argv,
            praxis_host_trigger_check,
            praxis_host_trigger_disable,
            praxis_host_trigger_fires,
            praxis_host_trigger_retire,
            praxis_host_trigger_revision,
            praxis_host_trigger_revisions,
            praxis_host_trigger_show,
            praxis_host_trigger_submit,
            praxis_host_trigger_withdraw,
            praxis_host_triggers_list,
            praxis_host_event_sources_list,
            praxis_host_workflow_show,
            praxis_host_workflows_list,
            slices::system_one::commands::system_one_snapshot,
            slices::system_one::commands::system_one_save_settings,
            slices::system_one::commands::system_one_restart,
            slices::system_one::commands::system_one_save_key,
            slices::system_one::commands::system_one_check_key,
            slices::system_one::commands::system_one_remove_key,
            slices::system_one::commands::system_one_project_mark,
            slices::system_one::commands::system_one_set_project_mark,
            feature_tracking::commands::feature_tracking_session,
            feature_tracking::commands::feature_tracking_append,
            slices::usage_data::usage_data_enabled,
            slices::usage_data::usage_data_set_enabled,
            slices::usage_data::usage_data_export,
            slices::usage_data::usage_data_reveal,
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(move |app, event| {
            let recovery = app.state::<webview_recovery::WebviewRecovery>();
            match &event {
                // The main window closing for a new one to take its place is no reason to exit
                tauri::RunEvent::ExitRequested { code: None, api, .. } if recovery.rebuilding() => {
                    api.prevent_exit();
                }
                // No page is there to allow the close, so it would wait for ever
                tauri::RunEvent::WindowEvent {
                    label,
                    event: tauri::WindowEvent::CloseRequested { .. },
                    ..
                } if label == webview_recovery::MAIN_WINDOW && recovery.page_lost() => {
                    tracing::info!("Quay exits as its window closes, with no page to ask first");
                    app.exit(0);
                }
                _ => {}
            }
            // Terminals still running when Quay closes come back showing their last screen
            if let tauri::RunEvent::Exit = event {
                exiting_terminals.save_all_screens();
                exiting_terminals.end_sidecars();
                exiting_surfaces.finish_record();
                exiting_card_record.finish(slices::card_record::EXIT_LIMIT);
                // A laya-serve Quay started goes with it; one it adopted keeps running (#1345).
                if let Some(system_one) = app.try_state::<slices::system_one::SystemOne>() {
                    system_one.stop_server();
                }
                // A pref changed in the last 500 ms is written now rather than lost.
                if let Err(e) = topos_settings.flush() {
                    tracing::warn!("{}", e);
                }
                // Ends this run's usage-data file once nothing else can track
                if let Some(tracking) = app.try_state::<feature_tracking::Tracking>() {
                    tracking.close();
                }
                // Last, once everything is saved, and before Tauri starts a relaunch's new Quay
                drop(instance.take());
            }
        });
}
