//! Quay's global settings, kept in `settings.json` in Quay's storage folder. A missing
//! file, key or unreadable file leaves every setting at its default.

use std::path::Path;

use serde::Deserialize;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    /// Whether agent terminals stamp their commits with a `Quay-Agent` trailer. Read
    /// when a terminal launches, so a change reaches new terminals only.
    pub agent_commit_stamping: bool,
    /// System One: "Run laya-serve when Quay starts".
    pub run_local_laya: bool,
    /// System One: the loopback port the local Laya answers on. A stored value outside 1 to
    /// 65535 reads as the default.
    #[serde(deserialize_with = "stored_laya_port")]
    pub laya_port: u16,
}

/// The port the local Laya answers on until the operator picks another: `laya-serve`'s own default.
pub const DEFAULT_LAYA_PORT: u16 = 8000;

impl Default for AppSettings {
    fn default() -> Self {
        AppSettings { agent_commit_stamping: true, run_local_laya: false, laya_port: DEFAULT_LAYA_PORT }
    }
}

/// The System One Port field as typed: a whole number from 1 to 65535, with no sign.
pub fn parse_laya_port(text: &str) -> Result<u16, String> {
    let text = text.trim();
    let refused = || "Port must be a whole number from 1 to 65535.".to_string();
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return Err(refused());
    }
    match text.parse::<u16>() {
        Ok(port) if port >= 1 => Ok(port),
        _ => Err(refused()),
    }
}

/// A stored `layaPort`: anything but a whole number from 1 to 65535 reads as the default, so one
/// bad value doesn't reset every other setting with it.
fn stored_laya_port<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u16, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    let port = value.as_u64().and_then(|n| u16::try_from(n).ok()).filter(|&n| n >= 1);
    Ok(port.unwrap_or_else(|| {
        tracing::error!("The stored System One port {} is not 1 to 65535; using {}", value, DEFAULT_LAYA_PORT);
        DEFAULT_LAYA_PORT
    }))
}

/// Saves the System One settings in Quay's storage folder, keeping every other setting.
pub fn save_system_one(run_local_laya: bool, laya_port: u16) -> std::io::Result<()> {
    save_system_one_to(&super::manager::storage_dir().join("settings.json"), run_local_laya, laya_port)
}

/// Saves the System One settings into `path`, keeping every other setting in it. A file that
/// isn't a JSON object is refused rather than overwritten.
pub fn save_system_one_to(path: &Path, run_local_laya: bool, laya_port: u16) -> std::io::Result<()> {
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
    settings.insert("runLocalLaya".into(), run_local_laya.into());
    settings.insert("layaPort".into(), laya_port.into());
    let body = serde_json::to_vec_pretty(&serde_json::Value::Object(settings)).map_err(std::io::Error::other)?;
    crate::atomic_file::write_atomic(path, &body)
}

/// The settings saved in Quay's storage folder.
pub fn load() -> AppSettings {
    read_from(&super::manager::storage_dir().join("settings.json"))
}

fn read_from(path: &Path) -> AppSettings {
    let content = match std::fs::read(path) {
        Ok(content) => content,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return AppSettings::default(),
        Err(e) => {
            tracing::error!("Could not read settings from {}: {}; using defaults", path.display(), e);
            return AppSettings::default();
        }
    };
    serde_json::from_slice(&content).unwrap_or_else(|e| {
        tracing::error!("Settings in {} are unreadable ({}); using defaults", path.display(), e);
        AppSettings::default()
    })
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
        assert!(read_from(&settings_file(None).1).agent_commit_stamping);
    }

    #[test]
    fn stamping_is_on_when_the_file_does_not_mention_it() {
        assert!(read_from(&settings_file(Some(r#"{"somethingElse": 1}"#)).1).agent_commit_stamping);
    }

    #[test]
    fn the_setting_turns_stamping_off() {
        let (_dir, path) = settings_file(Some(r#"{"agentCommitStamping": false}"#));
        assert!(!read_from(&path).agent_commit_stamping);
    }

    #[test]
    fn system_one_settings_read_as_off_on_port_8000_when_missing() {
        let settings = read_from(&settings_file(Some(r#"{"agentCommitStamping": false}"#)).1);
        assert!(!settings.run_local_laya);
        assert_eq!(settings.laya_port, 8000);
    }

    #[test]
    fn saved_system_one_settings_are_read_back() {
        let (_dir, path) = settings_file(Some(r#"{"runLocalLaya": true, "layaPort": 8765}"#));
        let settings = read_from(&path);
        assert!(settings.run_local_laya);
        assert_eq!(settings.laya_port, 8765);
    }

    #[test]
    fn a_stored_port_out_of_range_reads_as_8000_and_keeps_the_other_settings() {
        let (_dir, path) = settings_file(Some(r#"{"agentCommitStamping": false, "runLocalLaya": true, "layaPort": 70000}"#));
        let settings = read_from(&path);
        assert_eq!(settings.laya_port, 8000);
        assert!(settings.run_local_laya);
        assert!(!settings.agent_commit_stamping);
    }

    #[test]
    fn the_port_field_takes_a_whole_number_from_1_to_65535() {
        assert_eq!(parse_laya_port("1"), Ok(1));
        assert_eq!(parse_laya_port(" 8765 "), Ok(8765));
        assert_eq!(parse_laya_port("65535"), Ok(65535));
    }

    #[test]
    fn the_port_field_refuses_empty_non_numeric_and_out_of_range_entries() {
        for text in ["", "   ", "abc", "80a", "8.5", "-1", "0", "65536", "99999999999", "+80"] {
            let refused = parse_laya_port(text).expect_err(text);
            assert_eq!(refused, "Port must be a whole number from 1 to 65535.", "{text:?}");
        }
    }

    #[test]
    fn saving_system_one_settings_keeps_the_other_settings() {
        let (_dir, path) = settings_file(Some(r#"{"agentCommitStamping": false, "somethingElse": 1}"#));
        save_system_one_to(&path, true, 8765).unwrap();
        let settings = read_from(&path);
        assert!(settings.run_local_laya);
        assert_eq!(settings.laya_port, 8765);
        assert!(!settings.agent_commit_stamping);
        let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(raw["somethingElse"], 1);
    }

    #[test]
    fn saving_system_one_settings_with_no_settings_file_makes_one() {
        let (_dir, path) = settings_file(None);
        save_system_one_to(&path, false, 9000).unwrap();
        assert_eq!(read_from(&path).laya_port, 9000);
    }

    #[test]
    fn an_unreadable_file_leaves_stamping_on() {
        assert!(read_from(&settings_file(Some("{not json")).1).agent_commit_stamping);
    }
}
