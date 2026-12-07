use super::{
    History, capture,
    store::{Conversation, Entry, Limits, Preview, folder_key},
};
use crate::slices::{
    bridge::state::BridgeState, group_chat::RoomManager, pty::manager::PtyManager,
};
use serde::Serialize;
use std::sync::atomic::Ordering;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    conversations: Vec<Conversation>,
    error: Option<String>,
    gaps: bool,
    capture_start: i64,
}
#[derive(Serialize)]
pub struct Page {
    conversation: Conversation,
    entries: Vec<Entry>,
    revision: i64,
    error: Option<String>,
}

#[tauri::command]
pub async fn history_list(
    folder: String,
    after: Option<String>,
    history: State<'_, History>,
    rooms: State<'_, RoomManager>,
) -> Result<Listing, String> {
    let history = history.inner().clone();
    let rooms = rooms.inner().clone();
    tokio::task::spawn_blocking(move || {
        let after = after.unwrap_or_default();
        let mut conversations = rooms.history_list(&folder, &after);
        let mut error = history.error();
        let (gaps, capture_start) = match history
            .read(|s| Ok((s.list(&folder, &after)?, s.has_gaps()?, s.capture_start()?)))
        {
            Ok((list, gaps, start)) => {
                conversations.extend(list);
                (gaps, start)
            }
            Err(e) => {
                error = Some(e);
                (true, 0)
            }
        };
        conversations.sort_by(|a, b| a.id.cmp(&b.id));
        conversations.truncate(40);
        Ok(Listing {
            conversations,
            error,
            gaps,
            capture_start,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn history_page(
    folder: String,
    id: String,
    before: Option<(i64, i64)>,
    participant: Option<String>,
    history: State<'_, History>,
    rooms: State<'_, RoomManager>,
) -> Result<Page, String> {
    let history = history.inner().clone();
    let rooms = rooms.inner().clone();
    tokio::task::spawn_blocking(move || {
        let (conversation, entries, revision) = if let Some(room) = id.strip_prefix("room:") {
            rooms.history_page(room, before.map(|(_, id)| id))?
        } else {
            history.read(|s| {
                Ok((
                    s.conversation(&id)?,
                    s.page(&id, before, participant.as_deref().unwrap_or(""))?,
                    s.revision()?,
                ))
            })?
        };
        if folder_key(&conversation.folder) != folder_key(&folder) {
            return Err("This conversation belongs to another folder".into());
        }
        Ok(Page {
            conversation,
            entries,
            revision,
            error: history.error(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn history_chunk(
    folder: String,
    id: String,
    entry: i64,
    offset: usize,
    history: State<'_, History>,
    rooms: State<'_, RoomManager>,
) -> Result<String, String> {
    let history = history.inner().clone();
    let rooms = rooms.inner().clone();
    tokio::task::spawn_blocking(move || {
        if offset > super::store::MAX_ENTRY_BYTES {
            return Err("Invalid content offset".into());
        }
        if let Some(room) = id.strip_prefix("room:") {
            let (c, _, _) = rooms.history_page(room, Some(0))?;
            if folder_key(&c.folder) != folder_key(&folder) {
                return Err("This conversation belongs to another folder".into());
            }
            rooms.history_chunk(room, entry, offset)
        } else {
            history.read(|s| {
                if folder_key(&s.conversation(&id)?.folder) != folder_key(&folder) {
                    return Err("This conversation belongs to another folder".into());
                }
                s.chunk(&id, entry, offset)
            })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct AgentHistory {
    id: Option<String>,
    notice: String,
}
#[tauri::command]
pub fn history_agent(
    terminal: String,
    pty: State<'_, PtyManager>,
    bridge: State<'_, BridgeState>,
) -> Result<AgentHistory, String> {
    let info = pty
        .get_info(&terminal)
        .ok_or("The terminal closed. Open retained sessions from Conversation history.")?;
    let events = bridge.get_history(Some(&terminal));
    let last = events.iter().rev().find(|e| {
        e.ts >= info.created_at
            && matches!(e.event_type.as_str(), "turn.started" | "turn.completed")
    });
    if let Some(reason) = last.and_then(|e| capture::capture_issue(&info, e)) {
        return Ok(AgentHistory {
            id: None,
            notice: reason.into(),
        });
    }
    let session = last.map(|e| e.session_id.as_str());
    let conversation = session.and_then(|s| capture::session(&info, s, crate::dates::now_ms()));
    Ok(AgentHistory {
        id: conversation.map(|c| c.id),
        notice: format!(
            "{}{}",
            capture::capability(info.run_kind),
            if session.is_none() {
                " No session has been reported for this launch."
            } else {
                ""
            }
        ),
    })
}

#[tauri::command]
pub fn history_limits(history: State<'_, History>) -> Result<Limits, String> {
    history.read(|s| s.limits())
}

#[tauri::command]
pub async fn history_preview(
    limits: Limits,
    history: State<'_, History>,
) -> Result<Preview, String> {
    let history = history.inner().clone();
    tokio::task::spawn_blocking(move || {
        history.read(|s| {
            if history.inner.pending.load(Ordering::SeqCst) != 0 {
                return Err("History is being recorded. Try the preview again.".into());
            }
            let preview = s.preview(limits, crate::dates::now_ms())?;
            history.inner.preview_arrival.store(
                history.inner.arrivals.load(Ordering::SeqCst),
                Ordering::SeqCst,
            );
            Ok(preview)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn history_apply(
    token: String,
    export: bool,
    window: tauri::WebviewWindow,
    history: State<'_, History>,
) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let history = history.inner().clone();
    tokio::task::spawn_blocking(move || {
        let path = if export {
            let picked = window.dialog().file().set_parent(&window).set_title("Export affected conversations")
                .set_file_name("conversation-history.md").add_filter("Markdown", &["md"]).blocking_save_file();
            let Some(picked) = picked else { return Ok(false) };
            let path = picked.into_path().map_err(|e| e.to_string())?;
            let parent = path.parent().ok_or("Choose a file in an existing folder")?.canonicalize().map_err(|e| e.to_string())?;
            let managed = crate::slices::workspace::manager::storage_dir().canonicalize().map_err(|e| e.to_string())?;
            if parent.starts_with(managed) { return Err("Choose an export outside Quay's managed storage folder.".into()); }
            Some(path)
        } else { None };
        history.read(|s| s.apply_with_clock(&token, path.as_deref(), crate::dates::now_ms, || {
            let admission = history.inner.admission.lock();
            if history.inner.pending.load(Ordering::SeqCst) != 0 || history.inner.arrivals.load(Ordering::SeqCst) != history.inner.preview_arrival.load(Ordering::SeqCst) {
                return Err("New history arrived. Preview again; the smaller limit has not been applied.".into());
            }
            Ok(admission)
        }))?;
        Ok(true)
    }).await.map_err(|e| e.to_string())?
}
