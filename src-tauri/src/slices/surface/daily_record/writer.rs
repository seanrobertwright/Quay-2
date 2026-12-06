//! The thread that writes the surface record.

use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;

use serde::Serialize;

use super::super::place::Place;
use super::super::plain_line::plain_line;
use super::super::typing::TerminalName;
use super::{Entry, Event, Message, MOST_NAMED};
use crate::dates;
use crate::day_files::DayFiles;

/// How many days are kept, the one being written among them.
const DAYS_KEPT: i64 = 30;

/// How long after a surface's update its next one may be written, in milliseconds.
const UPDATE_EVERY: i64 = 60_000;

type Named = Box<dyn Fn(&str) -> Option<TerminalName> + Send>;

/// A line as the file has it.
#[derive(Serialize)]
struct Line<'a> {
    time: String,
    #[serde(flatten)]
    event: &'a Event,
    terminal_id: &'a str,
    terminal: Option<&'a str>,
    cli: Option<&'a str>,
    tool: &'a str,
    surface_id: Option<&'a str>,
    title: Option<&'a str>,
    place: Option<Place>,
}

pub(super) struct Writer {
    files: DayFiles,
    named: Named,
    /// What each terminal that has not closed was last called.
    names: HashMap<String, TerminalName>,
    /// When each surface's last update was written, by its terminal and id. Those that hold none back any
    /// more go as the next update is written.
    updated: HashMap<(String, Option<String>), i64>,
    lost: Arc<AtomicU64>,
}

impl Writer {
    pub(super) fn new(folder: PathBuf, named: Named, lost: Arc<AtomicU64>) -> Self {
        let files = DayFiles::new(folder, "surfaces", DAYS_KEPT, "surface record");
        Self { files, named, names: HashMap::new(), updated: HashMap::new(), lost }
    }

    /// Writes what comes until nothing more can. `now` is when it starts, in milliseconds since the epoch.
    pub(super) fn run(mut self, messages: &Receiver<Message>, now: i64) {
        self.files.sort_out(dates::utc_day(now));
        while let Ok(message) = messages.recv() {
            match message {
                Message::Entry(entry) => self.write(&entry),
                Message::Closed(terminal_id) => drop(self.names.remove(&terminal_id)),
                // One that waits no longer is not told
                Message::Finish(written) => drop(written.send(())),
            }
            let lost = self.lost.swap(0, Ordering::Relaxed);
            if lost > 0 {
                tracing::error!("{lost} lines of the surface record were lost: too many waited to be written");
            }
        }
    }

    fn write(&mut self, entry: &Entry) {
        let Entry { at, about, event } = entry;
        let is_update = matches!(event, Event::Updated);
        let of = (about.terminal_id.clone(), about.surface_id.clone());
        // A clock that was set back holds none back
        let holds_back = |last: i64| (0..UPDATE_EVERY).contains(&(at - last));
        if is_update && self.updated.get(&of).is_some_and(|last| holds_back(*last)) {
            return;
        }
        self.files.sort_out(dates::utc_day(*at));
        match self.append(entry) {
            Ok(()) if is_update => {
                self.updated.retain(|_, last| holds_back(*last));
                self.updated.insert(of, *at);
            }
            Ok(()) => {}
            Err(e) => {
                tracing::error!("A line of the surface record could not be written in {}: {e}", self.files.folder().display());
            }
        }
    }

    fn append(&mut self, Entry { at, about, event }: &Entry) -> std::io::Result<()> {
        // One that has just closed is still named, by what it was called before
        if let Some(name) = (self.named)(&about.terminal_id) {
            self.names.insert(about.terminal_id.clone(), name);
        }
        let name = self.names.get(&about.terminal_id);
        let terminal = name.map(|name| plain_line(&name.name, MOST_NAMED));
        let line = Line {
            time: dates::format_timestamp(*at),
            event,
            terminal_id: &about.terminal_id,
            terminal: terminal.as_deref(),
            cli: name.map(|name| name.cli),
            tool: &about.tool,
            surface_id: about.surface_id.as_deref(),
            title: about.title.as_deref(),
            place: about.place,
        };
        let mut line = serde_json::to_string(&line)?;
        line.push('\n');
        std::fs::create_dir_all(self.files.folder())?;
        let path = self.files.path(dates::utc_day(*at));
        std::fs::OpenOptions::new().create(true).append(true).open(path)?.write_all(line.as_bytes())
    }
}
