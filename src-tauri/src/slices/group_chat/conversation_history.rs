//! Bounded views over the manager's existing records; no copied archive or changed retention.
use super::RoomManager;
use crate::slices::conversation_history::store::{
    CHUNK_CHARS, Conversation, Entry, PAGE_SIZE, folder_key,
};
use crate::slices::group_chat::room::{Entry as RoomEntry, RoomId, RoomView};

fn summary(room: &RoomView) -> Conversation {
    Conversation {
        id: format!("room:{}", room.state.id),
        folder: room.state.folder.clone(),
        title: room.state.setup.problem.chars().take(120).collect(),
        source: "room".into(),
        notice: "Saved Group chat record. Its existing room retention policy applies.".into(),
        started_at: room.state.created_at_ms,
    }
}

fn entry(room: &RoomView, index: usize) -> Entry {
    let item = &room.transcript[index];
    let (speaker, recipient, detail, content, at) = match item {
        RoomEntry::Problem { at_ms, text } => (
            "Operator".into(),
            "Room".into(),
            "Problem".into(),
            text.clone(),
            *at_ms,
        ),
        RoomEntry::Prompt {
            at_ms,
            phase,
            round,
            seat_id,
            text,
        } => (
            "Moderator".into(),
            seat_id.clone().unwrap_or_else(|| "Room".into()),
            format!("{phase:?} · round {round}"),
            text.clone(),
            *at_ms,
        ),
        RoomEntry::Reprompt {
            at_ms,
            phase,
            round,
            seat_id,
            text,
        } => (
            "Moderator".into(),
            seat_id.clone(),
            format!("Corrective prompt · {phase:?} · round {round}"),
            text.clone(),
            *at_ms,
        ),
        RoomEntry::Reply {
            at_ms,
            phase,
            round,
            seat_id,
            text,
            truncated,
            ..
        } => (
            room.state
                .seat(seat_id)
                .map(|s| s.name.clone())
                .unwrap_or_else(|| seat_id.clone()),
            "Room".into(),
            format!(
                "{phase:?} · round {round}{}",
                if *truncated {
                    " · source reply truncated"
                } else {
                    ""
                }
            ),
            text.clone(),
            *at_ms,
        ),
        RoomEntry::Draft {
            at_ms,
            round,
            plan,
            disagreements,
            ..
        } => (
            "Synthesizer".into(),
            "Room".into(),
            format!("Draft · round {round}"),
            format!("{plan}\n\n{disagreements}"),
            *at_ms,
        ),
        RoomEntry::Interjection {
            at_ms,
            phase,
            round,
            text,
        } => (
            "Operator".into(),
            "Room".into(),
            format!("Interjection · {phase:?} · round {round}"),
            text.clone(),
            *at_ms,
        ),
        RoomEntry::Deadlock {
            at_ms,
            round,
            text,
            truncated,
            ..
        } => (
            "Synthesizer".into(),
            "Room".into(),
            format!(
                "Deadlock · round {round}{}",
                if *truncated {
                    " · source reply truncated"
                } else {
                    ""
                }
            ),
            text.clone(),
            *at_ms,
        ),
        _ => {
            let value = serde_json::to_value(item).expect("room entries serialize");
            (
                "Quay".into(),
                "Room".into(),
                value["kind"].as_str().unwrap_or("Room status").into(),
                value.to_string(),
                value["atMs"].as_i64().unwrap_or(room.state.created_at_ms),
            )
        }
    };
    Entry {
        id: index as i64 + 1,
        key: format!("room:{}:{index}", room.state.id),
        at,
        participant: speaker.clone(),
        speaker,
        recipient,
        detail,
        chars: content.chars().count(),
        content,
    }
}

impl RoomManager {
    pub fn history_list(&self, folder: &str, after: &str) -> Vec<Conversation> {
        let rooms = self.inner.rooms.lock();
        let mut selected: Vec<_> = rooms
            .values()
            .filter(|r| folder_key(&r.state.folder) == folder_key(folder))
            .filter(|r| format!("room:{}", r.state.id).as_str() > after)
            .collect();
        selected.sort_by_key(|r| r.state.id.to_string());
        selected.into_iter().take(PAGE_SIZE).map(summary).collect()
    }
    pub fn history_page(
        &self,
        id: &str,
        before: Option<i64>,
    ) -> Result<(Conversation, Vec<Entry>, i64), String> {
        let id = RoomId::parse(id)?;
        let rooms = self.inner.rooms.lock();
        let room = rooms
            .get(&id)
            .ok_or("This room record is no longer retained")?;
        let end = before
            .map(|b| b.saturating_sub(1).max(0) as usize)
            .unwrap_or(room.transcript.len())
            .min(room.transcript.len());
        let entries = (end.saturating_sub(PAGE_SIZE)..end)
            .map(|i| {
                let mut e = entry(room, i);
                e.content = e.content.chars().take(CHUNK_CHARS).collect();
                e
            })
            .collect();
        Ok((summary(room), entries, room.transcript.len() as i64))
    }
    pub fn history_chunk(&self, id: &str, row: i64, offset: usize) -> Result<String, String> {
        let id = RoomId::parse(id)?;
        let rooms = self.inner.rooms.lock();
        let room = rooms
            .get(&id)
            .ok_or("This room record is no longer retained")?;
        if row <= 0 || row as usize > room.transcript.len() {
            return Err("This room entry is no longer retained".into());
        }
        Ok(entry(room, row as usize - 1)
            .content
            .chars()
            .skip(offset)
            .take(CHUNK_CHARS)
            .collect())
    }
}
