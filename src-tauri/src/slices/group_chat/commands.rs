//! The room commands the Group chat tab sends, and the event that carries the stream of room
//! changes back to it.

use tauri::State;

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
