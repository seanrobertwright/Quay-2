//! A record kept as one file a UTC day, `<prefix>.<YYYY-MM-DD>.jsonl`, in a folder of its own, of which
//! only the last days are kept. A thread of the record's own writes it, so no call waits for the disk. The
//! surface record and the card record are both kept this way.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::dates;

/// How many items may wait to be written. One past them is lost.
const MOST_QUEUED: usize = 1024;

/// How long a request to finish that finds no room waits until it is made again.
const ASK_AGAIN: Duration = Duration::from_millis(5);

/// The time now, in milliseconds since the epoch.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

/// The day files of one record.
pub struct DayFiles {
    folder: PathBuf,
    /// What each file's name starts with, before its day.
    prefix: &'static str,
    /// How many days are kept, the one being written among them.
    days_kept: i64,
    /// What the record is called in the error log.
    record: &'static str,
    /// The day the files were last sorted out on.
    sorted_out: Option<i64>,
}

impl DayFiles {
    /// The files `<prefix>.<YYYY-MM-DD>.jsonl` in `folder`, of which `days_kept` days are kept. The error log
    /// calls them `record`, as in "the surface record".
    pub fn new(folder: PathBuf, prefix: &'static str, days_kept: i64, record: &'static str) -> Self {
        Self { folder, prefix, days_kept, record, sorted_out: None }
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// The file of the UTC day `day`.
    pub fn path(&self, day: i64) -> PathBuf {
        self.folder.join(format!("{}.{}.jsonl", self.prefix, dates::day_to_string(day)))
    }

    /// Appends `line`, as one line of JSON, to the file of the UTC day `day`, making the folder when there is none.
    pub fn append(&self, day: i64, line: &impl Serialize) -> std::io::Result<()> {
        let mut text = serde_json::to_string(line)?;
        text.push('\n');
        std::fs::create_dir_all(&self.folder)?;
        std::fs::OpenOptions::new().create(true).append(true).open(self.path(day))?.write_all(text.as_bytes())
    }

    /// The UTC day whose file is named `name`, when it is one of these files.
    fn day_of(&self, name: &str) -> Option<i64> {
        let rest = name.strip_prefix(self.prefix)?.strip_prefix('.')?;
        dates::parse_day(rest.strip_suffix(".jsonl")?)
    }

    /// Deletes the files of the days that are not kept on the UTC day `day`, once that day. Which day a file is
    /// of is in its name, and one that is named otherwise stays.
    fn sort_out(&mut self, day: i64) {
        if self.sorted_out.replace(day) == Some(day) {
            return;
        }
        let files = match std::fs::read_dir(&self.folder) {
            Ok(files) => files,
            // Nothing was ever written
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
            Err(e) => {
                tracing::error!("The {}'s folder, {}, could not be read: {e}", self.record, self.folder.display());
                return;
            }
        };
        for file in files.flatten() {
            let is_old = file.file_name().to_str().and_then(|name| self.day_of(name)).is_some_and(|its| its <= day - self.days_kept);
            if !is_old {
                continue;
            }
            if let Err(e) = std::fs::remove_file(file.path()) {
                tracing::error!("An old {}, {}, could not be deleted: {e}", self.record, file.path().display());
            }
        }
    }
}

/// What a record's thread does with each item handed over.
pub trait DayWriter: Send + 'static {
    type Item: Send + 'static;

    /// Writes `item`, handed over at `at`, in milliseconds since the epoch, to `files`, whose old days are
    /// already deleted.
    fn write(&mut self, files: &DayFiles, at: i64, item: Self::Item);
}

enum Message<T> {
    /// An item, and when it was handed over, in milliseconds since the epoch.
    Item(i64, T),
    /// Its sender is told, as everything before this is written.
    Finish(SyncSender<()>),
}

struct Queue<T> {
    sender: SyncSender<Message<T>>,
    clock: Clock,
    /// How many lines were lost since the error log was last told.
    lost: Arc<AtomicU64>,
    /// What the record is called in the error log.
    record: &'static str,
}

impl<T> Queue<T> {
    /// Queues `item`, stamped with the time now, when there is room.
    fn offer(&self, item: T) -> bool {
        self.sender.try_send(Message::Item((self.clock)(), item)).is_ok()
    }
}

/// Where a record's items are handed over, to be written in order by its thread. They go nowhere until `keep`.
pub struct DayRecord<T>(Arc<OnceLock<Queue<T>>>);

impl<T> Clone for DayRecord<T> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<T> Default for DayRecord<T> {
    fn default() -> Self {
        Self(Arc::default())
    }
}

impl<T: Send + 'static> DayRecord<T> {
    /// Keeps the record in `files` from here on, once, with `writer` on a thread of its own and each item's time
    /// from `clock`.
    pub fn keep<W: DayWriter<Item = T>>(&self, files: DayFiles, clock: Clock, writer: W) {
        let record = files.record;
        let (sender, messages) = sync_channel(MOST_QUEUED);
        let lost = Arc::new(AtomicU64::new(0));
        let now = clock();
        if self.0.set(Queue { sender, clock, lost: lost.clone(), record }).is_err() {
            tracing::error!("The {record} was started twice; the first stays");
            return;
        }
        // What the thread logs goes where this one's does
        let log = tracing::dispatcher::get_default(Clone::clone);
        let run = move || tracing::dispatcher::with_default(&log, || run(files, writer, &messages, &lost, now));
        if let Err(e) = std::thread::Builder::new().name(record.replace(' ', "-")).spawn(run) {
            tracing::error!("The {record} could not be started: {e}");
        }
    }

    /// Queues `item`, stamped with the time now. Never waits. When too many wait, it is lost, which the error
    /// log is told as a lost line.
    pub fn send(&self, item: T) {
        if let Some(queue) = self.0.get()
            && !queue.offer(item)
        {
            queue.lost.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Queues `item`, stamped with the time now, unless too many wait, when it goes unsaid. Never waits.
    pub fn send_unless_full(&self, item: T) {
        if let Some(queue) = self.0.get() {
            queue.offer(item);
        }
    }

    /// Waits until what has been handed over so far is written, but for what was lost, for `limit` at the most.
    /// The error log is told when that was too short.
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
            tracing::error!("The {} could not be finished: its last lines may be lost", queue.record);
        }
    }
}

/// Writes what comes until nothing more can. `now` is when it starts, in milliseconds since the epoch.
fn run<W: DayWriter>(mut files: DayFiles, mut writer: W, messages: &Receiver<Message<W::Item>>, lost: &AtomicU64, now: i64) {
    files.sort_out(dates::utc_day(now));
    while let Ok(message) = messages.recv() {
        match message {
            Message::Item(at, item) => {
                files.sort_out(dates::utc_day(at));
                writer.write(&files, at, item);
            }
            // One that waits no longer is not told
            Message::Finish(written) => drop(written.send(())),
        }
        let lost = lost.swap(0, Ordering::Relaxed);
        if lost > 0 {
            tracing::error!("{lost} lines of the {} were lost: too many waited to be written", files.record);
        }
    }
}
