//! Group chat (P17): an orchestrated deliberation in which a team of headless agent seats proposes
//! and reviews while Quay moves the room from phase to phase. The room manager is the slice's one
//! test seam; everything it calls out to (the seat runner, the clock, the working-tree check, the
//! factory check, the storage folder and the Codex configuration file) is one of its parameters.

pub mod adapters;
pub mod budget;
pub mod claude_instructions;
pub mod commands;
pub mod codex_sandbox;
pub mod consensus;
pub mod deadlock;
pub mod debate;
pub mod export;
pub mod factory_check;
pub mod gate_facts;
pub mod gate_plan;
mod failed_turns;
pub mod handoff_commands;
pub mod installed;
pub mod interjections;
pub mod manager;
pub mod pool;
pub mod presets;
pub mod prompts;
pub mod replies;
pub mod reservations;
pub mod room;
pub mod run_tie;
mod rounds;
pub mod run_failure;
pub mod seat_runner;
pub mod seat_setup;
pub mod spend;
pub mod store;
pub mod tree_check;
pub mod waiting;
pub mod work_orders;
pub mod work_order_commands;

pub use commands::{
    group_chat_discard, group_chat_interject, group_chat_pause, group_chat_resume, group_chat_room, group_chat_rooms,
    group_chat_start, group_chat_stop, ROOM_CHANGED_EVENT,
};
pub use commands::{group_chat_go_to_gate_now, group_chat_raise_budget, group_chat_set_budget};
pub use manager::RoomManager;

/// The folder Quay keeps its rooms in: `group-chat` in its storage folder.
pub fn rooms_folder() -> std::path::PathBuf {
    crate::slices::workspace::manager::storage_dir().join("group-chat")
}

/// How often Quay prunes the room records older than 90 days, beyond once at startup.
const PRUNE_EVERY: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// The room manager Quay runs: real CLIs, the system clock, its storage folder, Machina's factory
/// config approvals in `machina`, and the Codex configuration Codex itself reads. It prunes old
/// records as it is made and once a day after.
pub fn room_manager(machina: crate::slices::machina::MachinaManager) -> RoomManager {
    let manager = RoomManager::new(
        rooms_folder(),
        std::sync::Arc::new(seat_runner::CliSeatRunner),
        std::sync::Arc::new(crate::dates::now_ms),
        std::sync::Arc::new(tree_check::GitTreeCheck),
    )
    .with_factory_check(std::sync::Arc::new(factory_check::MachinaFactoryCheck(machina)));
    let manager = match codex_sandbox::codex_config_path() {
        Some(config) => manager.with_codex_config(config),
        None => manager,
    };
    let pruner = manager.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(PRUNE_EVERY);
        pruner.prune_room_records();
    });
    manager
}
