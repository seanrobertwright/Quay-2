//! The card record's one command.

use serde_json::Value;
use tauri::State;

use super::CardRecord;

/// Records what became of an action card. The frontend sends the event without a time; Quay
/// parses it, refuses and logs anything it doesn't know, and stamps the line itself.
#[tauri::command]
pub fn record_card_event(card_event: Value, card_record: State<'_, CardRecord>) -> Result<(), String> {
    card_record.record(&card_event)
}
