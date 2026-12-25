//! The card record: one line of JSON for each thing that became of an action card, and for each
//! terminal link slot filled with a ticket or pull request it did not hold, in a file for each UTC
//! day, without their content. No line holds a title, a prompt, a branch name or a folder path.
//!
//! The frontend's events come through `record_card_event`, which parses each at the boundary; Quay
//! writes `linked` and `pull_request_linked` itself as a link is saved. A thread of the record's own writes them, so no call
//! waits for the disk.

use std::path::PathBuf;
use std::time::Duration;

use serde_json::Value;

use crate::day_record::{Clock, DayFiles, DayRecord};
use crate::slices::pty::models::SlotLinked;
use crate::slices::workspace::manager::storage_dir;

pub mod commands;
mod event;
mod writer;

pub use event::CardLine;

/// How long the record may take to be finished, which Quay's exit waits for.
pub const EXIT_LIMIT: Duration = Duration::from_secs(1);

/// The folder Quay keeps the record in: `cards`, beside the logs and the surface record.
pub fn record_folder() -> PathBuf {
    storage_dir().join("cards")
}

/// Where lines are handed over. They go nowhere until `keep`.
#[derive(Clone, Default)]
pub struct CardRecord(DayRecord<CardLine>);

impl CardRecord {
    /// Keeps the record in `folder` from here on, once, with each line's time from `clock`.
    pub fn keep(&self, folder: PathBuf, clock: Clock) {
        let files = DayFiles::new(folder, "cards", writer::DAYS_KEPT, "card record");
        self.0.keep(files, clock, writer::Writer::default());
    }

    /// Queues the card event the frontend sent as `event`, stamped with the time now, or refuses it and
    /// logs why. Never waits.
    pub fn record(&self, event: &Value) -> Result<(), String> {
        match CardLine::parse(event) {
            Ok(line) => {
                self.0.send(line);
                Ok(())
            }
            Err(why) => {
                tracing::error!("A card event was refused: {why}");
                Err(why)
            }
        }
    }

    /// Queues `linked` or `pull_request_linked`: a terminal's ticket or pull request slot was filled
    /// with one it did not hold, by a card's send when `via_card`. Never waits.
    pub fn linked(&self, linked: &SlotLinked, via_card: bool) {
        self.0.send(CardLine::linked(linked, via_card));
    }

    /// Waits until what has been handed over so far is written, but for what was lost, for `limit` at the
    /// most. The error log is told when that was too short.
    pub fn finish(&self, limit: Duration) {
        self.0.finish(limit);
    }
}

#[cfg(test)]
mod card_record_tests;
