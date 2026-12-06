//! The thread that writes the card record.

use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;

use serde::Serialize;

use super::{CardLine, Message};
use crate::dates;
use crate::day_files::DayFiles;

/// How many days are kept, the one being written among them.
const DAYS_KEPT: i64 = 90;

/// The most lines a day's file holds. Those past it are dropped.
pub(super) const MOST_LINES: usize = 20_000;

/// A line as the file has it: the time Quay stamped, then the event.
#[derive(Serialize)]
struct Stamped<'a> {
    time: String,
    #[serde(flatten)]
    line: &'a CardLine,
}

/// How many lines the file of a day holds.
struct DayCount {
    day: i64,
    lines: usize,
    /// Whether the error log was told that the day's lines are being dropped.
    told: bool,
}

pub(super) struct Writer {
    files: DayFiles,
    /// The file of the day last written to, as it stands.
    count: Option<DayCount>,
    lost: Arc<AtomicU64>,
}

impl Writer {
    pub(super) fn new(folder: PathBuf, lost: Arc<AtomicU64>) -> Self {
        Self { files: DayFiles::new(folder, "cards", DAYS_KEPT, "card record"), count: None, lost }
    }

    /// Writes what comes until nothing more can. `now` is when it starts, in milliseconds since the epoch.
    pub(super) fn run(mut self, messages: &Receiver<Message>, now: i64) {
        self.files.sort_out(dates::utc_day(now));
        while let Ok(message) = messages.recv() {
            match message {
                Message::Line(at, line) => self.write(at, &line),
                // One that waits no longer is not told
                Message::Finish(written) => drop(written.send(())),
            }
            let lost = self.lost.swap(0, Ordering::Relaxed);
            if lost > 0 {
                tracing::error!("{lost} lines of the card record were lost: too many waited to be written");
            }
        }
    }

    fn write(&mut self, at: i64, line: &CardLine) {
        let day = dates::utc_day(at);
        self.files.sort_out(day);
        if self.count.as_ref().is_none_or(|count| count.day != day) {
            self.count = Some(DayCount { day, lines: self.lines_of(day), told: false });
        }
        let Some(count) = self.count.as_mut() else {
            return;
        };
        if count.lines >= MOST_LINES {
            if !std::mem::replace(&mut count.told, true) {
                tracing::error!(
                    "The card record's file for {} holds {MOST_LINES} lines, so its later lines that day are dropped",
                    dates::day_to_string(day)
                );
            }
            return;
        }
        count.lines += 1;
        if let Err(e) = self.append(at, day, line) {
            // Not written, so it doesn't count
            if let Some(count) = self.count.as_mut() {
                count.lines -= 1;
            }
            tracing::error!("A line of the card record could not be written in {}: {e}", self.files.folder().display());
        }
    }

    /// How many lines the file of `day` already holds: none when there is none.
    fn lines_of(&self, day: i64) -> usize {
        std::fs::read(self.files.path(day)).map(|bytes| bytes.iter().filter(|b| **b == b'\n').count()).unwrap_or(0)
    }

    fn append(&self, at: i64, day: i64, line: &CardLine) -> std::io::Result<()> {
        let mut text = serde_json::to_string(&Stamped { time: dates::format_timestamp(at), line })?;
        text.push('\n');
        std::fs::create_dir_all(self.files.folder())?;
        std::fs::OpenOptions::new().create(true).append(true).open(self.files.path(day))?.write_all(text.as_bytes())
    }
}
