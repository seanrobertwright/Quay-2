//! What a test captures of the error log.

use std::sync::{Arc, OnceLock};

use parking_lot::Mutex;

/// What a test captures of the error log, on the thread it runs on.
#[derive(Clone, Default)]
pub struct CapturedLog(Arc<Mutex<Vec<u8>>>);

/// Keeps every error worth logging to some subscriber for as long as the tests run. The level of a
/// log statement is cached by what subscribers there are when it is first reached, and a test without a
/// capture that reaches one first, as another starts its capture, would leave it off for that capture.
pub fn keep_errors_logged() {
    static KEPT: OnceLock<tracing::Dispatch> = OnceLock::new();
    KEPT.get_or_init(|| {
        let nowhere = tracing_subscriber::fmt().with_max_level(tracing::Level::ERROR).with_writer(std::io::sink);
        tracing::Dispatch::new(nowhere.finish())
    });
}

impl CapturedLog {
    /// Captures what is logged as an error on this thread until the guard goes.
    pub fn start() -> (Self, tracing::subscriber::DefaultGuard) {
        keep_errors_logged();
        let log = Self::default();
        let writer = log.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_ansi(false)
            .with_max_level(tracing::Level::ERROR)
            .with_writer(move || writer.clone())
            .finish();
        (log, tracing::subscriber::set_default(subscriber))
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock()).into_owned()
    }
}

impl std::io::Write for CapturedLog {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
