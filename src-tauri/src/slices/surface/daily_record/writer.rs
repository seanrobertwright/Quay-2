//! How the surface record's thread writes each event.

use std::collections::HashMap;

use serde::Serialize;

use super::super::place::Place;
use super::super::plain_line::plain_line;
use super::super::typing::TerminalName;
use super::{About, Event, Item, MOST_NAMED};
use crate::dates;
use crate::day_record::{DayFiles, DayWriter};

/// How many days are kept, the one being written among them.
pub(super) const DAYS_KEPT: i64 = 30;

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
    named: Named,
    /// What each terminal that has not closed was last called.
    names: HashMap<String, TerminalName>,
    /// When each surface's last update was written, by its terminal and id. Those that hold none back any
    /// more go as the next update is written.
    updated: HashMap<(String, Option<String>), i64>,
}

impl Writer {
    pub(super) fn new(named: Named) -> Self {
        Self { named, names: HashMap::new(), updated: HashMap::new() }
    }

    fn happened(&mut self, files: &DayFiles, at: i64, about: &About, event: &Event) {
        let is_update = matches!(event, Event::Updated);
        let of = (about.terminal_id.clone(), about.surface_id.clone());
        // A clock that was set back holds none back
        let holds_back = |last: i64| (0..UPDATE_EVERY).contains(&(at - last));
        if is_update && self.updated.get(&of).is_some_and(|last| holds_back(*last)) {
            return;
        }
        match self.append(files, at, about, event) {
            Ok(()) if is_update => {
                self.updated.retain(|_, last| holds_back(*last));
                self.updated.insert(of, at);
            }
            Ok(()) => {}
            Err(e) => {
                tracing::error!("A line of the surface record could not be written in {}: {e}", files.folder().display());
            }
        }
    }

    fn append(&mut self, files: &DayFiles, at: i64, about: &About, event: &Event) -> std::io::Result<()> {
        // One that has just closed is still named, by what it was called before
        if let Some(name) = (self.named)(&about.terminal_id) {
            self.names.insert(about.terminal_id.clone(), name);
        }
        let name = self.names.get(&about.terminal_id);
        let terminal = name.map(|name| plain_line(&name.name, MOST_NAMED));
        let line = Line {
            time: dates::format_timestamp(at),
            event,
            terminal_id: &about.terminal_id,
            terminal: terminal.as_deref(),
            cli: name.map(|name| name.cli),
            tool: &about.tool,
            surface_id: about.surface_id.as_deref(),
            title: about.title.as_deref(),
            place: about.place,
        };
        files.append(dates::utc_day(at), &line)
    }
}

impl DayWriter for Writer {
    type Item = Item;

    fn write(&mut self, files: &DayFiles, at: i64, item: Item) {
        match item {
            Item::Happened(about, event) => self.happened(files, at, &about, &event),
            Item::Closed(terminal_id) => drop(self.names.remove(&terminal_id)),
        }
    }
}
