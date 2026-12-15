//! Quay's global settings, kept in `settings.json` in Quay's storage folder. A missing
//! file, key or unreadable file leaves every setting at its default.
//!
//! Other slices keep their own sections of the file: they read them with [`load_section`] and
//! write them with [`merge_into`], which keeps every other setting.

use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::Deserialize;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    /// Whether agent terminals stamp their commits with a `Quay-Agent` trailer. Read
    /// when a terminal launches, so a change reaches new terminals only.
    pub agent_commit_stamping: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        AppSettings { agent_commit_stamping: true }
    }
}

/// The settings file in Quay's storage folder.
pub fn settings_path() -> PathBuf {
    super::manager::storage_dir().join("settings.json")
}

/// The settings saved in Quay's storage folder.
pub fn load() -> AppSettings {
    read_from(&settings_path())
}

/// One slice's settings, read from the settings file in Quay's storage folder.
pub fn load_section<T: DeserializeOwned + Default>() -> T {
    read_from(&settings_path())
}

/// Reads settings from `path`. A missing or unreadable file gives the defaults.
pub fn read_from<T: DeserializeOwned + Default>(path: &Path) -> T {
    let content = match std::fs::read(path) {
        Ok(content) => content,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return T::default(),
        Err(e) => {
            tracing::error!("Could not read settings from {}: {}; using defaults", path.display(), e);
            return T::default();
        }
    };
    serde_json::from_slice(&content).unwrap_or_else(|e| {
        tracing::error!("Settings in {} are unreadable ({}); using defaults", path.display(), e);
        T::default()
    })
}

/// Writes `entries` into the settings file at `path`, keeping every other setting in it. A
/// missing file is made; a file that isn't a JSON object is refused rather than overwritten.
pub fn merge_into(path: &Path, entries: serde_json::Map<String, serde_json::Value>) -> std::io::Result<()> {
    let mut settings = match std::fs::read(path) {
        Ok(content) => match serde_json::from_slice::<serde_json::Value>(&content) {
            Ok(serde_json::Value::Object(map)) => map,
            _ => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("{} is not a JSON object, so it was left alone", path.display()),
                ))
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::Map::new(),
        Err(e) => return Err(e),
    };
    settings.extend(entries);
    let body = serde_json::to_vec_pretty(&serde_json::Value::Object(settings)).map_err(std::io::Error::other)?;
    crate::atomic_file::write_atomic(path, &body)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A `settings.json` path holding `body`, if given, in a folder that goes when the
    /// returned `TempDir` drops.
    fn settings_file(body: Option<&str>) -> (crate::test_support::TempDir, std::path::PathBuf) {
        let dir = crate::test_support::TempDir::new("settings");
        let path = dir.join("settings.json");
        if let Some(body) = body {
            std::fs::write(&path, body).unwrap();
        }
        (dir, path)
    }

    #[test]
    fn stamping_is_on_with_no_settings_file() {
        assert!(read_from::<AppSettings>(&settings_file(None).1).agent_commit_stamping);
    }

    #[test]
    fn stamping_is_on_when_the_file_does_not_mention_it() {
        assert!(read_from::<AppSettings>(&settings_file(Some(r#"{"somethingElse": 1}"#)).1).agent_commit_stamping);
    }

    #[test]
    fn the_setting_turns_stamping_off() {
        let (_dir, path) = settings_file(Some(r#"{"agentCommitStamping": false}"#));
        assert!(!read_from::<AppSettings>(&path).agent_commit_stamping);
    }

    #[test]
    fn an_unreadable_file_leaves_stamping_on() {
        assert!(read_from::<AppSettings>(&settings_file(Some("{not json")).1).agent_commit_stamping);
    }

    #[test]
    fn merging_keeps_the_other_settings() {
        let (_dir, path) = settings_file(Some(r#"{"agentCommitStamping": false, "somethingElse": 1}"#));
        let mut entries = serde_json::Map::new();
        entries.insert("newSetting".into(), true.into());
        merge_into(&path, entries).unwrap();
        let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(raw, serde_json::json!({"agentCommitStamping": false, "somethingElse": 1, "newSetting": true}));
    }

    #[test]
    fn merging_with_no_settings_file_makes_one() {
        let (_dir, path) = settings_file(None);
        let mut entries = serde_json::Map::new();
        entries.insert("agentCommitStamping".into(), false.into());
        merge_into(&path, entries).unwrap();
        assert!(!read_from::<AppSettings>(&path).agent_commit_stamping);
    }

    #[test]
    fn merging_refuses_a_file_that_is_not_a_json_object() {
        let (_dir, path) = settings_file(Some("[1, 2]"));
        assert!(merge_into(&path, serde_json::Map::new()).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "[1, 2]");
    }
}
