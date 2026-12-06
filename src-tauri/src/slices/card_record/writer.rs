//! How the card record's thread writes each line.

use serde::Serialize;

use super::CardLine;
use crate::dates;
use crate::day_record::{DayFiles, DayWriter};

/// How many days are kept, the one being written among them.
pub(super) const DAYS_KEPT: i64 = 90;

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

#[derive(Default)]
pub(super) struct Writer {
    /// The file of the day last written to, as it stands.
    count: Option<DayCount>,
}

impl DayWriter for Writer {
    type Item = CardLine;

    fn write(&mut self, files: &DayFiles, at: i64, line: CardLine) {
        let day = dates::utc_day(at);
        if self.count.as_ref().is_none_or(|count| count.day != day) {
            self.count = Some(DayCount { day, lines: lines_of(files, day), told: false });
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
        match files.append(day, &Stamped { time: dates::format_timestamp(at), line: &line }) {
            Ok(()) => count.lines += 1,
            Err(e) => tracing::error!("A line of the card record could not be written in {}: {e}", files.folder().display()),
        }
    }
}

/// How many lines the file of `day` already holds: none when there is none.
fn lines_of(files: &DayFiles, day: i64) -> usize {
    std::fs::read(files.path(day)).map(|bytes| bytes.iter().filter(|b| **b == b'\n').count()).unwrap_or(0)
}
