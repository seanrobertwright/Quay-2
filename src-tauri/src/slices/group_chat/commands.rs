//! The room commands the Group chat tab sends, and the event that carries the stream of room
//! changes back to it.

use tauri::{AppHandle, State};

use super::budget::parse_budget;
use super::codex_sandbox::WindowsSandbox;
use super::manager::RoomManager;
use super::room::{RoomView, SetupInput};
use super::store::UnreadableRoom;
use crate::slices::workspace::show_project_for_work;

/// The event each room change is reported on, with the room whole.
pub const ROOM_CHANGED_EVENT: &str = "group-chat-room-changed";

/// The event a room's removal is reported on, by Delete record or a prune, with the room's id.
pub const ROOM_REMOVED_EVENT: &str = "group-chat-room-removed";

/// Creates a room for `folder`, part of the project `project_folder` when the Projects panel shows
/// one for it, and starts it.
#[tauri::command]
pub async fn group_chat_start(
    folder: String,
    project_folder: Option<String>,
    setup: SetupInput,
    rooms: State<'_, RoomManager>,
    app_handle: AppHandle,
) -> Result<RoomView, String> {
    let rooms = rooms.inner().clone();
    let room = tokio::task::spawn_blocking(move || rooms.start_in_project(&folder, project_folder.as_deref(), &setup))
        .await
        .map_err(|e| format!("The room couldn't be started: {e}"))??;
    // A hidden project never has a live room: opening one in it shows it again
    show_project_for_work(&app_handle, room.state.folder.clone()).await;
    Ok(room)
}

/// Every live room, and each folder's newest room records, oldest first.
#[tauri::command]
pub fn group_chat_rooms(rooms: State<'_, RoomManager>) -> Vec<RoomView> {
    rooms.listed_rooms()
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

/// Sets a room's budget in dollars, or clears it when `budget` is null, parsed here at the boundary.
/// Lowering it to the room's spend pauses the room at once.
#[tauri::command]
pub fn group_chat_set_budget(
    room_id: String,
    budget: serde_json::Value,
    rooms: State<'_, RoomManager>,
) -> Result<RoomView, String> {
    rooms.set_budget(&room_id, parse_budget(&budget)?)
}

/// Raises a room's budget by 50%, as its budget pause offers.
#[tauri::command]
pub fn group_chat_raise_budget(room_id: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.raise_budget(&room_id)
}

/// Takes a room paused at its budget to a No-consensus gate through one closing Synthesizer turn.
#[tauri::command]
pub fn group_chat_go_to_gate_now(room_id: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.go_to_gate_now(&room_id)
}

/// The live room of `folder`, if it has one: the room the New Group chat dialog offers to open
/// when a start there is refused.
#[tauri::command]
pub fn group_chat_live_room(folder: String, rooms: State<'_, RoomManager>) -> Option<RoomView> {
    rooms.live_room_in(&folder)
}

/// Whether room `room_id`'s folder is there now: what keeps Resume off on a Folder not found band.
#[tauri::command]
pub fn group_chat_folder_found(room_id: String, rooms: State<'_, RoomManager>) -> Result<bool, String> {
    rooms.folder_found(&room_id)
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

/// What an export saved: the file the operator confirmed, and the room as it now is.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    pub path: String,
    pub room: RoomView,
}

/// Exports the room's plan or whole transcript as Markdown through a save dialog, which opens in
/// the room's folder the first time and where the room's last export went after that, with the
/// date and the problem's first words as the suggested name. Quay writes only the file the
/// operator confirms there; answers none when the operator cancels. The dialog is opened here, in
/// the backend, so no command writes to a path the webview names.
#[tauri::command]
pub async fn group_chat_export(
    room_id: String,
    kind: super::export::ExportKind,
    local_day: String,
    window: tauri::Window,
    rooms: State<'_, RoomManager>,
) -> Result<Option<Exported>, String> {
    use tauri_plugin_dialog::DialogExt;
    let rooms = rooms.inner().clone();
    tokio::task::spawn_blocking(move || {
        rooms.check_export(&room_id, kind)?;
        let (folder, name) = rooms.export_target(&room_id, kind, &local_day)?;
        let title = match kind {
            super::export::ExportKind::Plan => "Export plan",
            super::export::ExportKind::Transcript => "Export transcript",
        };
        let picked = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title(title)
            .set_directory(folder)
            .set_file_name(name)
            .add_filter("Markdown", &["md"])
            .blocking_save_file();
        let Some(picked) = picked else { return Ok(None) };
        let path = picked.into_path().map_err(|e| format!("The save dialog chose a place Quay can't write to: {e}"))?;
        let room = rooms.export_to(&room_id, kind, &path)?;
        Ok(Some(Exported { path: path.display().to_string(), room }))
    })
    .await
    .map_err(|e| format!("The room couldn't be exported: {e}"))?
}

/// The Windows sandbox mode a room started now would run its Codex seats under, for the New Group
/// chat dialog to show when a Codex seat is chosen.
#[tauri::command]
pub fn group_chat_codex_windows_sandbox(rooms: State<'_, RoomManager>) -> Option<WindowsSandbox> {
    rooms.codex_windows_sandbox()
}

/// The rooms Quay found in its storage folder at startup but couldn't read: damaged, or saved by a
/// newer Quay. None of them is live.
#[tauri::command]
pub fn group_chat_unreadable_rooms(rooms: State<'_, RoomManager>) -> Vec<UnreadableRoom> {
    rooms.unreadable_rooms()
}

/// Deletes a room's record, or a room that couldn't be read: removes its folder in Quay's storage
/// folder and nothing else. Refused for a live room. The tab asks the operator to confirm first.
#[tauri::command]
pub fn group_chat_delete_room_record(room_id: String, rooms: State<'_, RoomManager>) -> Result<(), String> {
    rooms.delete_room_record(&room_id)
}

/// Picks, at a No-consensus gate, the leading draft or a competing option as the plan the gate's
/// actions apply to.
#[tauri::command]
pub fn group_chat_choose_plan(
    room_id: String,
    choice: super::gate_plan::PlanChoice,
    rooms: State<'_, RoomManager>,
) -> Result<RoomView, String> {
    rooms.choose_plan(&room_id, choice)
}

/// Keeps the operator's unfinished edit of the plan with the room. The tab sends it about a second
/// after typing stops.
#[tauri::command]
pub fn group_chat_save_plan_edit(room_id: String, text: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.save_plan_edit(&room_id, &text)
}

/// Throws away the unfinished edit of the plan.
#[tauri::command]
pub fn group_chat_throw_away_plan_edit(room_id: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.throw_away_plan_edit(&room_id)
}

/// Approves the edit of the plan as edited: it becomes the plan, the facts say so, and no seat
/// reviews it.
#[tauri::command]
pub fn group_chat_approve_edit(room_id: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.approve_edit(&room_id)
}

/// Sends the edit of the plan straight into a Review, for one extra round.
#[tauri::command]
pub fn group_chat_send_to_review(room_id: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.send_to_review(&room_id)
}

/// Another round: the operator's answer to "What should change?" becomes an interjection, and the
/// room runs one extra round of Synthesis and Review.
#[tauri::command]
pub fn group_chat_another_round(room_id: String, text: String, rooms: State<'_, RoomManager>) -> Result<RoomView, String> {
    rooms.another_round(&room_id, &text)
}

/// Save plan: writes the room's plan as Markdown through a save dialog, as Export plan does, then
/// ends the room as Plan saved. Answers none, and the room stays at its gate, when the operator
/// cancels. The suggested name starts with `local_day`, the operator's own day.
#[tauri::command]
pub async fn group_chat_save_plan(
    room_id: String,
    local_day: String,
    window: tauri::Window,
    rooms: State<'_, RoomManager>,
) -> Result<Option<Exported>, String> {
    use tauri_plugin_dialog::DialogExt;
    let rooms = rooms.inner().clone();
    tokio::task::spawn_blocking(move || {
        rooms.check_save_plan(&room_id)?;
        let (folder, name) = rooms.export_target(&room_id, super::export::ExportKind::Plan, &local_day)?;
        let picked = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("Save plan")
            .set_directory(folder)
            .set_file_name(name)
            .add_filter("Markdown", &["md"])
            .blocking_save_file();
        let Some(picked) = picked else { return Ok(None) };
        let path = picked.into_path().map_err(|e| format!("The save dialog chose a place Quay can't write to: {e}"))?;
        let room = rooms.save_plan_to(&room_id, &path)?;
        Ok(Some(Exported { path: path.display().to_string(), room }))
    })
    .await
    .map_err(|e| format!("The plan couldn't be saved: {e}"))?
}
