//! `laya-serve.log`: what the server Quay starts writes to stdout and stderr, kept in Quay's
//! logs folder. Each start adds a header line (the time, the command and the port), and each
//! stop a line saying whether Quay stopped it or it exited on its own, since a hard kill leaves
//! no shutdown lines of the server's own. The access lines of Quay's own `GET /health` probes
//! are left out, so the real requests stay readable.
//!
//! The file is capped at `LOG_CAP_BYTES`: a line that would take it past the cap first moves it
//! to `laya-serve.1.log`, replacing the old file there, so the two hold `2 * LOG_CAP_BYTES` at
//! most. Quay's daily cleanup removes only `quay.*.log` files, so it leaves both alone.

use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use super::core::Launch;

/// The log of the server Quay starts.
pub const LOG_FILE: &str = "laya-serve.log";
/// Where a full log moves; the one before it is dropped.
pub const OLD_LOG_FILE: &str = "laya-serve.1.log";
/// How large `LOG_FILE` may grow before it moves to `OLD_LOG_FILE`.
pub const LOG_CAP_BYTES: u64 = 5 * 1024 * 1024;
/// How many of the server's last error lines Settings shows after a failure.
pub const LAST_ERRORS_KEPT: usize = 20;

/// The capped writer for `laya-serve.log`. A write that fails is reported once in Quay's own log
/// and dropped: the server's output must keep draining whatever the disk does.
pub struct ServerLog {
    dir: PathBuf,
    /// The open `LOG_FILE`, or `None` until it opens.
    file: Option<File>,
    /// How many bytes `LOG_FILE` holds.
    size: u64,
    /// Whether the last write failed, so the next failure isn't reported again.
    failing: bool,
}

impl ServerLog {
    /// The log in `dir`, appending to the `LOG_FILE` left there before, if any. Nothing is
    /// created until the first line is written.
    pub fn open(dir: &Path) -> ServerLog {
        let size = std::fs::metadata(dir.join(LOG_FILE)).map(|m| m.len()).unwrap_or(0);
        ServerLog { dir: dir.to_path_buf(), file: None, size, failing: false }
    }

    /// Writes the header of a start at `at_ms` (epoch milliseconds) of `launch`, with its port.
    pub fn started(&mut self, at_ms: i64, launch: &Launch) {
        let command = std::iter::once(&launch.program).chain(&launch.args).map(String::as_str).map(quoted).collect::<Vec<_>>().join(" ");
        self.write_line(&format!("=== {} laya-serve started on port {}: {} ===", crate::dates::format_timestamp(at_ms), launch.port, command));
    }

    /// Writes that Quay stopped the server at `at_ms`.
    pub fn stopped_by_quay(&mut self, at_ms: i64) {
        self.write_line(&format!("=== {} stopped by Quay ===", crate::dates::format_timestamp(at_ms)));
    }

    /// Writes that the server exited on its own at `at_ms`, with `code` when it has one.
    pub fn exited(&mut self, at_ms: i64, code: Option<i32>) {
        let how = code.map_or_else(|| "with no exit code".to_string(), |code| format!("with code {code}"));
        self.write_line(&format!("=== {} laya-serve exited {} ===", crate::dates::format_timestamp(at_ms), how));
    }

    /// Writes a line of the server's output, unless it is the access line of one of Quay's
    /// `GET /health` probes. Returns whether the line was kept.
    pub fn output(&mut self, line: &str) -> bool {
        if is_probe_access_line(line) {
            return false;
        }
        self.write_line(line);
        true
    }

    /// Writes `line` and a newline, moving a full log aside first.
    fn write_line(&mut self, line: &str) {
        let bytes = format!("{line}\n");
        let len = bytes.len() as u64;
        if self.size > 0 && self.size + len > LOG_CAP_BYTES {
            self.roll_over();
        }
        let result = self.file().and_then(|file| file.write_all(bytes.as_bytes()));
        match result {
            Ok(()) => {
                self.size += len;
                self.failing = false;
            }
            Err(e) => {
                self.file = None;
                if !self.failing {
                    tracing::warn!("Could not write to {}: {}", self.dir.join(LOG_FILE).display(), e);
                }
                self.failing = true;
            }
        }
    }

    /// The open `LOG_FILE`, opening it for appending if needed.
    fn file(&mut self) -> std::io::Result<&mut File> {
        if self.file.is_none() {
            std::fs::create_dir_all(&self.dir)?;
            let file = OpenOptions::new().create(true).append(true).open(self.dir.join(LOG_FILE))?;
            self.size = file.metadata()?.len();
            self.file = Some(file);
        }
        Ok(self.file.as_mut().expect("opened above"))
    }

    /// Moves `LOG_FILE` to `OLD_LOG_FILE`, replacing it. When the move fails (another program
    /// holds the file open), the log is emptied instead, so the cap still holds.
    fn roll_over(&mut self) {
        self.file = None;
        let (current, old) = (self.dir.join(LOG_FILE), self.dir.join(OLD_LOG_FILE));
        if let Err(e) = std::fs::rename(&current, &old) {
            tracing::warn!("Could not move {} to {}, so it was emptied: {}", current.display(), old.display(), e);
            let _ = OpenOptions::new().write(true).truncate(true).open(&current);
        }
        self.size = 0;
    }
}

/// `arg` as it would be typed: in double quotes when it holds a space.
fn quoted(arg: &str) -> String {
    if arg.contains(char::is_whitespace) || arg.is_empty() {
        format!("\"{arg}\"")
    } else {
        arg.to_string()
    }
}

/// Whether `line` is the access line uvicorn writes for a `GET /health` from loopback, as
/// `INFO:     127.0.0.1:52811 - "GET /health HTTP/1.1" 200 OK`. Quay is what probes it; any
/// other request's line, and a line that only mentions `/health`, are kept.
fn is_probe_access_line(line: &str) -> bool {
    line.contains("\"GET /health HTTP/") && line.contains("127.0.0.1:")
}

/// The last `LAST_ERRORS_KEPT` lines a server wrote to stderr, for Settings after a failure.
#[derive(Debug, Default)]
pub struct LastLines(VecDeque<String>);

impl LastLines {
    /// Keeps `line`, dropping the oldest once `LAST_ERRORS_KEPT` are held.
    pub fn push(&mut self, line: &str) {
        if self.0.len() == LAST_ERRORS_KEPT {
            self.0.pop_front();
        }
        self.0.push_back(line.to_string());
    }

    /// The lines kept, oldest first.
    pub fn lines(&self) -> Vec<String> {
        self.0.iter().cloned().collect()
    }
}

#[cfg(test)]
#[path = "server_log_tests.rs"]
mod tests;
