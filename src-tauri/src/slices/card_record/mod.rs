//! The card record: one line of JSON for each thing that became of an action card, and for each
//! terminal's ticket slot filled with a ticket it did not hold, in a file for each UTC day, without
//! their content. No line holds a title, a prompt, a branch name or a folder path.
//!
//! The frontend's events come through `record_card_event`, which parses each at the boundary; Quay
//! writes `linked` itself as a link is saved. A thread of the record's own writes them, so no call
//! waits for the disk.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::slices::pty::models::TicketLinked;
use crate::slices::workspace::manager::storage_dir;

pub mod commands;
mod event;
mod writer;

pub use event::CardLine;

/// How many lines may wait to be written. One past them is lost, which the error log is told.
const MOST_QUEUED: usize = 1024;

/// How long the record may take to be finished, which Quay's exit waits for.
pub const EXIT_LIMIT: Duration = Duration::from_secs(1);

/// How long a request to finish that finds no room waits until it is made again.
const ASK_AGAIN: Duration = Duration::from_millis(5);

/// The folder Quay keeps the record in: `cards`, beside the logs and the surface record.
pub fn record_folder() -> PathBuf {
    storage_dir().join("cards")
}

/// The time now, in milliseconds since the epoch.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

enum Message {
    /// A line, and when it happened, in milliseconds since the epoch.
    Line(i64, CardLine),
    /// Its sender is told, as everything before this is written.
    Finish(SyncSender<()>),
}

struct Queue {
    sender: SyncSender<Message>,
    clock: Clock,
    /// How many lines were lost since the error log was last told.
    lost: Arc<AtomicU64>,
}

/// Where lines are handed over. They go nowhere until `keep`.
#[derive(Clone, Default)]
pub struct CardRecord(Arc<OnceLock<Queue>>);

impl CardRecord {
    /// Keeps the record in `folder` from here on, once, with each line's time from `clock`.
    pub fn keep(&self, folder: PathBuf, clock: Clock) {
        let (sender, messages) = sync_channel(MOST_QUEUED);
        let lost = Arc::new(AtomicU64::new(0));
        let now = clock();
        if self.0.set(Queue { sender, clock, lost: lost.clone() }).is_err() {
            tracing::error!("The card record was started twice; the first stays");
            return;
        }
        let writer = writer::Writer::new(folder, lost);
        // What the thread logs goes where this one's does
        let log = tracing::dispatcher::get_default(Clone::clone);
        let run = move || tracing::dispatcher::with_default(&log, || writer.run(&messages, now));
        if let Err(e) = std::thread::Builder::new().name("card-record".into()).spawn(run) {
            tracing::error!("The card record could not be started: {e}");
        }
    }

    /// Queues the card event the frontend sent as `event`, stamped with the time now, or refuses it and
    /// logs why. Never waits.
    pub fn record(&self, event: &Value) -> Result<(), String> {
        match CardLine::parse(event) {
            Ok(line) => {
                self.queue(line);
                Ok(())
            }
            Err(why) => {
                tracing::error!("A card event was refused: {why}");
                Err(why)
            }
        }
    }

    /// Queues `linked`: a terminal's ticket slot was filled with a ticket it did not hold, by a card's
    /// send when `via_card`. Never waits.
    pub fn linked(&self, linked: &TicketLinked, via_card: bool) {
        self.queue(CardLine::linked(linked, via_card));
    }

    fn queue(&self, line: CardLine) {
        let Some(queue) = self.0.get() else {
            return;
        };
        if queue.sender.try_send(Message::Line((queue.clock)(), line)).is_err() {
            queue.lost.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Waits until what has been handed over so far is written, but for what was lost, for `limit` at the
    /// most. The error log is told when that was too short.
    pub fn finish(&self, limit: Duration) {
        let Some(queue) = self.0.get() else {
            return;
        };
        let until = Instant::now() + limit;
        let (written, done) = sync_channel(1);
        let mut request = Message::Finish(written);
        while let Err(refused) = queue.sender.try_send(request) {
            request = match refused {
                TrySendError::Full(request) if Instant::now() < until => request,
                // `done` is told of no more then
                TrySendError::Full(_) | TrySendError::Disconnected(_) => break,
            };
            std::thread::sleep(ASK_AGAIN);
        }
        if done.recv_timeout(until.saturating_duration_since(Instant::now())).is_err() {
            tracing::error!("The card record could not be finished: its last lines may be lost");
        }
    }
}

#[cfg(test)]
mod card_record_tests;
