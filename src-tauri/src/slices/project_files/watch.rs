//! Live updates for the Files section's expanded folders (#1316). Each watched folder is watched
//! on its own, never recursively, through the same containment checks as a listing. Changes to its
//! entries are debounced into one "folder changed" event naming the folder root and the folder's
//! path relative to it, and the front end lists the folder again.
//!
//! - A folder git ignores, or one inside such a folder, is never watched, so expanding
//!   `node_modules` doesn't flood Quay with events.
//! - At most [`MAX_WATCHED_PER_ROOT`] folders are watched per folder root; past that a watch is
//!   reported as over the limit and the folder isn't watched.
//! - Only changes to which entries a folder holds count: an entry created, removed or renamed. A
//!   file's contents or metadata changing doesn't, since the listing shows neither.
//! - Events for a folder are sent [`DEBOUNCE`] after the last change, and at least once every
//!   [`CEILING`] while changes keep coming.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use notify::event::ModifyKind;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;

use super::ignore::ignored_by_git;
use super::listing::{check_known_root, folder_inside};
use crate::rel_path::parse_target_path;

/// The event the front end hears a watched folder change on; its payload is a [`FolderChanged`].
pub const FOLDER_CHANGED_EVENT: &str = "project-files-folder-changed";

/// The most folders watched under one folder root at once.
pub const MAX_WATCHED_PER_ROOT: usize = 64;

/// Quiet time after a folder's last change before its event is sent.
pub const DEBOUNCE: Duration = Duration::from_millis(300);

/// The longest a folder's event waits while changes keep coming.
pub const CEILING: Duration = Duration::from_secs(1);

/// The payload of a "folder changed" event: which folder's entries changed. Also the key a
/// folder's pending event is debounced under.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderChanged {
    /// The folder root, exactly as the watch was asked for it.
    pub root: String,
    /// The folder's path relative to `root`, `/` between parts; empty for the root itself.
    pub path: String,
}

/// What a watch call did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WatchOutcome {
    /// The folder is watched; it was already, or is now.
    Live,
    /// The folder root already has [`MAX_WATCHED_PER_ROOT`] folders watched, so this one isn't.
    OverLimit,
    /// Git ignores the folder or a folder it is in, so it isn't watched.
    Ignored,
}

type Sink = Arc<dyn Fn(FolderChanged) + Send + Sync>;
type Raw = (String, notify::Result<Event>);

/// The watched folders of one folder root, all on one watcher.
struct RootWatch {
    watcher: RecommendedWatcher,
    /// Each watched folder's path relative to the root, and its full path.
    folders: HashMap<String, PathBuf>,
}

#[derive(Default)]
struct Inner {
    roots: Mutex<HashMap<String, RootWatch>>,
    sink: Mutex<Option<Sink>>,
    /// Feeds the debounce thread, which starts with the first watch.
    tx: Mutex<Option<Sender<Raw>>>,
}

/// The Files section's folder watches, for every folder root. Clones share them. Dropping the
/// last clone stops every watch and the debounce thread.
#[derive(Clone, Default)]
pub struct FolderWatches {
    inner: Arc<Inner>,
}

impl FolderWatches {
    /// Sends each "folder changed" event to `sink`, replacing any earlier one.
    pub fn on_folder_changed(&self, sink: impl Fn(FolderChanged) + Send + Sync + 'static) {
        *self.inner.sink.lock().unwrap() = Some(Arc::new(sink));
    }

    /// Watches the folder at `path` inside `root`, not recursively. Refused, as a listing is (see
    /// [`super::listing::list_folder`]), when `root` isn't one of the `registered` project folders
    /// or a worktree git lists for one, when `path` isn't a relative path inside it, or when a
    /// folder on the way is a link. Watching a folder already watched is [`WatchOutcome::Live`] and
    /// changes nothing.
    pub fn watch(&self, registered: &[String], root: &str, path: &str) -> Result<WatchOutcome, String> {
        check_known_root(registered, root)?;
        let folder = folder_inside(Path::new(root), path)?;
        let key = folder_key(path);
        if ignored(Path::new(root), &key) {
            return Ok(WatchOutcome::Ignored);
        }
        let mut roots = self.inner.roots.lock().unwrap();
        if let Some(watched) = roots.get(root) {
            if watched.folders.contains_key(&key) {
                return Ok(WatchOutcome::Live);
            }
            if watched.folders.len() >= MAX_WATCHED_PER_ROOT {
                return Ok(WatchOutcome::OverLimit);
            }
        }
        let watched = match roots.entry(root.to_string()) {
            std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::hash_map::Entry::Vacant(e) => {
                let tx = self.sender()?;
                let root = root.to_string();
                let watcher = notify::recommended_watcher(move |event| {
                    let _ = tx.send((root.clone(), event));
                })
                .map_err(|e| format!("Couldn't start watching the folder: {e}"))?;
                e.insert(RootWatch { watcher, folders: HashMap::new() })
            }
        };
        if let Err(e) = watched.watcher.watch(&folder, RecursiveMode::NonRecursive) {
            if watched.folders.is_empty() {
                roots.remove(root);
            }
            return Err(format!("Couldn't watch {}: {e}", folder.display()));
        }
        watched.folders.insert(key, folder);
        Ok(WatchOutcome::Live)
    }

    /// Stops watching the folder at `path` inside `root`. Nothing happens when it isn't watched.
    /// The folder need not exist any more, so a deleted folder's watch can still be dropped; `path`
    /// is still refused when it isn't a relative path.
    pub fn unwatch(&self, root: &str, path: &str) -> Result<(), String> {
        if !path.is_empty() {
            parse_target_path(path).map_err(|_| format!("not a folder inside the project: {path:?}"))?;
        }
        let key = folder_key(path);
        let mut roots = self.inner.roots.lock().unwrap();
        if let Some(watched) = roots.get_mut(root) {
            if let Some(folder) = watched.folders.remove(&key) {
                let _ = watched.watcher.unwatch(&folder);
            }
            if watched.folders.is_empty() {
                roots.remove(root);
            }
        }
        Ok(())
    }

    /// The debounce thread's sender, starting the thread the first time.
    fn sender(&self) -> Result<Sender<Raw>, String> {
        let mut tx = self.inner.tx.lock().unwrap();
        if let Some(tx) = tx.as_ref() {
            return Ok(tx.clone());
        }
        let (sender, rx) = std::sync::mpsc::channel();
        let inner = Arc::downgrade(&self.inner);
        std::thread::Builder::new()
            .name("files-watch".into())
            .spawn(move || debounce(inner, rx))
            .map_err(|e| format!("Couldn't start watching the folder: {e}"))?;
        *tx = Some(sender.clone());
        Ok(sender)
    }
}

/// A folder's path relative to its root as events name it: `/` between parts, no trailing `/`.
fn folder_key(path: &str) -> String {
    path.trim_end_matches(['/', '\\']).replace('\\', "/")
}

/// Whether git ignores the folder at `key` inside `root`, or a folder on the way to it.
fn ignored(root: &Path, key: &str) -> bool {
    if key.is_empty() {
        return false;
    }
    let parts: Vec<&str> = key.split('/').collect();
    let prefixes: Vec<String> = (1..=parts.len()).map(|n| parts[..n].join("/")).collect();
    !ignored_by_git(root, &prefixes).is_empty()
}

/// Whether `kind` can change which entries a folder holds.
fn changes_entries(kind: &EventKind) -> bool {
    match kind {
        EventKind::Access(_) => false,
        EventKind::Modify(ModifyKind::Name(_)) => true,
        EventKind::Modify(_) => false,
        _ => true,
    }
}

impl Inner {
    /// The watched folders of `root` that `event` changes: each folder an event path is in, and a
    /// watched folder that is itself the event path; every watched folder when the watcher asks
    /// for a rescan or fails.
    fn changed_folders(&self, root: &str, event: &notify::Result<Event>) -> Vec<String> {
        let roots = self.roots.lock().unwrap();
        let Some(watched) = roots.get(root) else { return Vec::new() };
        let event = match event {
            Ok(event) if !event.need_rescan() => event,
            _ => return watched.folders.keys().cloned().collect(),
        };
        if !changes_entries(&event.kind) {
            return Vec::new();
        }
        watched
            .folders
            .iter()
            .filter(|(_, folder)| event.paths.iter().any(|p| p.parent() == Some(folder.as_path()) || p == *folder))
            .map(|(key, _)| key.clone())
            .collect()
    }

    /// Sends the "folder changed" event `changed` if its folder is still watched.
    fn emit(&self, changed: FolderChanged) {
        let still = self.roots.lock().unwrap().get(&changed.root).is_some_and(|w| w.folders.contains_key(&changed.path));
        let sink = self.sink.lock().unwrap().clone();
        if let (true, Some(sink)) = (still, sink) {
            sink(changed);
        }
    }
}

/// When a folder's pending event arrived first and last.
struct Pending {
    first: Instant,
    last: Instant,
}

impl Pending {
    fn due(&self) -> Instant {
        (self.last + DEBOUNCE).min(self.first + CEILING)
    }
}

/// Turns raw events into debounced "folder changed" events until the watches are dropped.
fn debounce(inner: Weak<Inner>, rx: Receiver<Raw>) {
    let mut pending: HashMap<FolderChanged, Pending> = HashMap::new();
    loop {
        let next = match pending.values().map(Pending::due).min() {
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some(due) => rx.recv_timeout(due.saturating_duration_since(Instant::now())),
        };
        let Some(inner) = inner.upgrade() else { return };
        match next {
            Ok((root, event)) => {
                let now = Instant::now();
                for key in inner.changed_folders(&root, &event) {
                    pending.entry(FolderChanged { root: root.clone(), path: key }).and_modify(|p| p.last = now).or_insert(Pending { first: now, last: now });
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                let now = Instant::now();
                let due: Vec<FolderChanged> = pending.iter().filter(|(_, p)| p.due() <= now).map(|(k, _)| k.clone()).collect();
                for changed in due {
                    pending.remove(&changed);
                    inner.emit(changed);
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}
