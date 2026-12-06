//! A record kept as one file a UTC day, `<prefix>.<YYYY-MM-DD>.jsonl`, in a folder of its own, of which
//! only the last days are kept. The surface record and the card record both keep theirs this way.

use std::path::{Path, PathBuf};

use crate::dates;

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

    /// The UTC day whose file is named `name`, when it is one of these files.
    fn day_of(&self, name: &str) -> Option<i64> {
        let rest = name.strip_prefix(self.prefix)?.strip_prefix('.')?;
        dates::parse_day(rest.strip_suffix(".jsonl")?)
    }

    /// Deletes the files of the days that are not kept on the UTC day `day`, once that day. Which day a file is
    /// of is in its name, and one that is named otherwise stays.
    pub fn sort_out(&mut self, day: i64) {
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
