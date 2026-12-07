//! Retained, read-only conversations. Capture never participates in message delivery or approval.
pub mod capture;
pub mod commands;
pub mod store;

use parking_lot::Mutex;
use std::sync::{
    Arc,
    atomic::{AtomicU64, AtomicUsize, Ordering},
    mpsc::{SyncSender, sync_channel},
};
use store::{Conversation, Entry, Store};

struct Capture {
    conversation: Option<Conversation>,
    entries: Vec<Entry>,
    bytes: usize,
}
struct Inner {
    admission: Mutex<()>,
    store: Mutex<Result<Store, String>>,
    error: Mutex<Option<String>>,
    arrivals: AtomicU64,
    pending: AtomicUsize,
    queued_bytes: AtomicUsize,
    preview_arrival: AtomicU64,
}

#[derive(Clone)]
pub struct History {
    inner: Arc<Inner>,
    sender: SyncSender<Capture>,
}

impl History {
    pub fn start() -> Self {
        let path =
            crate::slices::workspace::manager::storage_dir().join("conversation-history.sqlite");
        Self::open(&path)
    }

    pub fn open(path: &std::path::Path) -> Self {
        let store = Store::open(path, crate::dates::now_ms());
        let (sender, receiver) = sync_channel::<Capture>(64);
        let prior_error = store
            .as_ref()
            .ok()
            .and_then(|s| s.failure().ok())
            .filter(|e| !e.is_empty());
        let inner = Arc::new(Inner {
            admission: Mutex::new(()),
            store: Mutex::new(store),
            error: Mutex::new(prior_error),
            arrivals: AtomicU64::new(0),
            pending: AtomicUsize::new(0),
            queued_bytes: AtomicUsize::new(0),
            preview_arrival: AtomicU64::new(0),
        });
        let worker = inner.clone();
        std::thread::spawn(move || {
            loop {
                match receiver.recv_timeout(std::time::Duration::from_secs(3600)) {
                    Ok(capture) => {
                        let result = worker
                            .store
                            .lock()
                            .as_mut()
                            .map_err(|e| e.clone())
                            .and_then(|store| {
                                let Some(mut conversation) = capture.conversation else {
                                    return Ok(());
                                };
                                if conversation.source == "a2a" {
                                    if let Some(original) =
                                        store.conversation_for_entry(&capture.entries[0].key)?
                                    {
                                        conversation = original;
                                    } else if conversation.folder.is_empty() {
                                        return Err(
                                            "A2A history unavailable: missing project identity"
                                                .into(),
                                        );
                                    }
                                }
                                for entry in capture.entries {
                                    store.record(&conversation, &entry, crate::dates::now_ms())?;
                                }
                                Ok(())
                            });
                        if let Err(error) = result {
                            *worker.error.lock() = Some(error);
                        }
                        let failure = worker.error.lock().clone();
                        if let Some(failure) = failure {
                            if let Ok(store) = worker.store.lock().as_mut() {
                                if let Err(error) = store.note_failure(&failure) {
                                    tracing::warn!("{error}");
                                }
                            }
                        }
                        worker.pending.fetch_sub(1, Ordering::SeqCst);
                        worker
                            .queued_bytes
                            .fetch_sub(capture.bytes, Ordering::SeqCst);
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                        if let Ok(store) = worker.store.lock().as_mut() {
                            if let Err(error) = store.cleanup(crate::dates::now_ms()) {
                                *worker.error.lock() = Some(error);
                            }
                        }
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        });
        Self { inner, sender }
    }

    pub fn capture(&self, conversation: Conversation, entries: Vec<Entry>) {
        let Some(_admission) = self.inner.admission.try_lock() else {
            self.unavailable("Partial history: a retention change was committing and an event could not be saved. Delivery and approvals continued.");
            return;
        };
        self.inner.arrivals.fetch_add(1, Ordering::SeqCst);
        // Bound queue bytes as well as event count; fail visibly without touching delivery.
        let bytes = entries.iter().map(|e| e.content.len()).sum::<usize>();
        if bytes > store::MAX_ENTRY_BYTES {
            self.unavailable("Partial history: an event exceeded the 16 MiB capture limit.");
            return;
        }
        if self
            .inner
            .queued_bytes
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |used| {
                (used + bytes <= 32 * 1024 * 1024).then_some(used + bytes)
            })
            .is_err()
        {
            self.unavailable(
                "Partial history: the 32 MiB capture queue filled; an event was not saved.",
            );
            return;
        }
        self.inner.pending.fetch_add(1, Ordering::SeqCst);
        if self
            .sender
            .try_send(Capture {
                conversation: Some(conversation),
                entries,
                bytes,
            })
            .is_err()
        {
            self.inner.queued_bytes.fetch_sub(bytes, Ordering::SeqCst);
            self.inner.pending.fetch_sub(1, Ordering::SeqCst);
            self.unavailable("Partial history: capture was busy and an event could not be saved. Delivery and approvals continued.");
        }
    }

    pub fn read<T>(&self, read: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
        read(self.inner.store.lock().as_mut().map_err(|e| e.clone())?)
    }
    pub fn error(&self) -> Option<String> {
        self.inner.error.lock().clone()
    }

    pub fn unavailable(&self, reason: &str) {
        *self.inner.error.lock() = Some(reason.to_string());
        self.inner.arrivals.fetch_add(1, Ordering::SeqCst);
        // Persist health asynchronously without inventing a transcript or acquiring admission.
        // A full queue already has a worker wakeup which will persist the latest error.
        self.inner.pending.fetch_add(1, Ordering::SeqCst);
        if self
            .sender
            .try_send(Capture {
                conversation: None,
                entries: vec![],
                bytes: 0,
            })
            .is_err()
        {
            self.inner.pending.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

#[cfg(test)]
mod tests;
