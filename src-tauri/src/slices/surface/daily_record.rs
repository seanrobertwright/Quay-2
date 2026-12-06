//! The surface record: one line of JSON for each thing that became of a surface, in a file for each day,
//! without its content. What an event holds is all that reaches the file, so no typed text, message's
//! content, error's message or unsent answer is ever handed over.
//!
//! The store queues each event under its lock, as it happens, so the file has them in that order. A thread
//! of the record's own writes them, so no call waits for the disk.

use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;

use super::place::Place;
use super::plain_line::plain_line;
use super::typing::TerminalName;
use crate::day_record::{DayFiles, DayRecord};
use crate::slices::workspace::manager::storage_dir;

mod fired;
mod given;
mod refusal;
mod writer;

pub use crate::day_record::Clock;
pub use fired::{Fired, FiredFunction};
pub use given::Given;
pub use refusal::Refusal;

/// The most characters of a title, an id or another name.
const MOST_NAMED: usize = 200;

/// The folder Quay keeps the record in: `surfaces`, beside the logs.
pub fn record_folder() -> PathBuf {
    storage_dir().join("surfaces")
}

/// What became of a surface.
#[derive(Debug, Serialize)]
#[serde(tag = "event", rename_all = "lowercase")]
pub enum Event {
    Shown,
    Updated,
    Answered(Given),
    Dismissed,
    /// Its agent deleted it, or it left for another, which counts as that.
    Deleted,
    Withdrawn,
    Ended,
    #[serde(rename = "function fired")]
    Fired(Fired),
    Rejected(Refusal),
}

/// What an event is about. A call that was rejected may be about no surface that is known, and one that its
/// terminal does not have has no title or place.
#[derive(Debug)]
pub struct About {
    terminal_id: String,
    tool: String,
    surface_id: Option<String>,
    title: Option<String>,
    place: Option<Place>,
}

impl About {
    /// The surface `id` of `terminal_id`, for an event of `tool`. What its agent named is bounded, and in one line.
    pub fn surface(terminal_id: &str, id: &str, tool: &str, title: &str, place: Place) -> Self {
        Self {
            terminal_id: terminal_id.to_string(),
            tool: tool.to_string(),
            surface_id: Some(plain_line(id, MOST_NAMED)),
            title: Some(plain_line(title, MOST_NAMED)),
            place: Some(place),
        }
    }

    /// A call of `tool` by `terminal_id`, about the surface `id` when that is known, which it does not have.
    pub fn call(terminal_id: &str, tool: &str, id: Option<&str>) -> Self {
        Self {
            terminal_id: terminal_id.to_string(),
            tool: tool.to_string(),
            surface_id: id.map(|id| plain_line(id, MOST_NAMED)),
            title: None,
            place: None,
        }
    }
}

/// What the record's thread is handed.
enum Item {
    /// An event, before its terminal is named.
    Happened(About, Event),
    /// A terminal closed, of which nothing more comes.
    Closed(String),
}

/// Where events are handed over. They go nowhere until `keep`.
#[derive(Clone, Default)]
pub struct DailyRecord(DayRecord<Item>);

impl DailyRecord {
    /// Keeps the record in `folder` from here on, once. `named` says what a terminal is called, while it
    /// is open.
    pub fn keep(
        &self,
        folder: PathBuf,
        clock: Clock,
        named: impl Fn(&str) -> Option<TerminalName> + Send + 'static,
    ) {
        let files = DayFiles::new(folder, "surfaces", writer::DAYS_KEPT, "surface record");
        self.0.keep(files, clock, writer::Writer::new(Box::new(named)));
    }

    /// Queues that `event` has happened, now, to what it is `about`. Never waits.
    pub fn happened(&self, about: About, event: Event) {
        self.0.send(Item::Happened(about, event));
    }

    /// Says that `terminal_id` has closed, after what became of its surfaces. Never waits.
    pub fn closed(&self, terminal_id: &str) {
        // Unheard, only the terminal's name is kept for longer
        self.0.send_unless_full(Item::Closed(terminal_id.to_string()));
    }

    /// Waits until what has happened so far is written, but for what was lost, for `limit` at the most. The
    /// error log is told when that was too short.
    pub fn finish(&self, limit: Duration) {
        self.0.finish(limit);
    }
}
