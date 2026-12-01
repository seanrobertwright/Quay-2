//! The room commands the Group chat tab sends, and the event that carries the stream of room
//! changes back to it.

use tauri::State;

use super::codex_sandbox::WindowsSandbox;
use super::manager::RoomManager;
use super::room::{RoomView, SetupInput};

/// The event each room change is reported on, with the room whole.
pub const ROOM_CHANGED_EVENT: &str = "group-chat-room-changed";

/// Creates a room for `folder` and starts it.
#[tauri::command]
pub async fn group_chat_start(
    folder: String,
    setup: SetupInput,
    rooms: State<'_, RoomManager>,
) -> Result<RoomView, String> {
    let rooms = rooms.inner().clone();
    tokio::task::spawn_blocking(move || rooms.start(&folder, &setup))
        .await
        .map_err(|e| format!("The room couldn't be started: {e}"))?
}

/// Every open room.
#[tauri::command]
pub fn group_chat_rooms(rooms: State<'_, RoomManager>) -> Vec<RoomView> {
    rooms.rooms()
}

/// One room, by its id.
#[tauri::command]
pub fn group_chat_room(room_id: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.room(&room_id)
}

/// Discards a room at its gate. The tab asks the operator to confirm first.
#[tauri::command]
pub fn group_chat_discard(room_id: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.discard(&room_id)
}

/// Pauses a running room: running turns finish and no new turn starts until Resume.
#[tauri::command]
pub fn group_chat_pause(room_id: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.pause(&room_id)
}

/// Resumes a room the operator paused.
#[tauri::command]
pub fn group_chat_resume(room_id: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.resume(&room_id)
}

/// Stops a running or paused room: its running turns are killed and their partial replies thrown
/// away. The tab asks the operator to confirm first. The room reports Stopped once its process
/// trees have gone.
#[tauri::command]
pub fn group_chat_stop(room_id: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.stop(&room_id)
}

/// Sends the operator's message to the whole room, for every prompt of its next phase.
#[tauri::command]
pub fn group_chat_interject(room_id: String, text: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.interject(&room_id, &text)
}

/// The live room of `folder`, if it has one: the room the New Group chat dialog offers to open
/// when a start there is refused.
#[tauri::command]
pub fn group_chat_live_room(folder: String, rooms: State<'_, RoomManager>) -> Option<RoomView> {
    rooms.live_room_in(&folder)
}

/// Stops every live room in `folders` or inside one, because the folders are being removed, and
/// answers once each shows Stopped, or after a bounded wait. Each room's record is kept.
#[tauri::command]
pub async fn group_chat_stop_rooms_in(
    folders: Vec<String>,
    rooms: State<'_, RoomManager>,
) -> Result<Vec<RoomView>, String> {
    let rooms = rooms.inner().clone();
    tokio::task::spawn_blocking(move || rooms.stop_rooms_in(&folders))
        .await
        .map_err(|e| format!("The folder's Group chats couldn't be stopped: {e}"))?
}

/// The Windows sandbox mode a room started now would run its Codex seats under, for the New Group
/// chat dialog to show when a Codex seat is chosen.
#[tauri::command]
pub fn group_chat_codex_windows_sandbox(rooms: State<'_, RoomManager>) -> Option<WindowsSandbox> {
    rooms.codex_windows_sandbox()
}
