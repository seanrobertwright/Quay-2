//! The Local Laya settings: "Run laya-serve when Quay starts" and Port. They live in Quay's
//! settings file beside the other settings, read and written through `workspace::settings`.

use std::path::Path;

use serde::Deserialize;

use super::core::Config;
use crate::slices::workspace::settings as app_settings;

/// The port the local Laya answers on until the operator picks another: `laya-serve`'s own default.
pub const DEFAULT_LAYA_PORT: u16 = 8000;

/// The Local Laya settings as stored. A missing key reads as its default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Stored {
    run_local_laya: bool,
    /// A stored value outside 1 to 65535 reads as the default.
    #[serde(deserialize_with = "stored_laya_port")]
    laya_port: u16,
}

impl Default for Stored {
    fn default() -> Self {
        Stored { run_local_laya: false, laya_port: DEFAULT_LAYA_PORT }
    }
}

impl From<Stored> for Config {
    fn from(stored: Stored) -> Config {
        Config { run_local_laya: stored.run_local_laya, port: stored.laya_port }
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

/// The Local Laya settings saved in Quay's storage folder.
pub fn load() -> Config {
    app_settings::load_section::<Stored>().into()
}

/// Saves the Local Laya settings in Quay's storage folder, keeping every other setting.
pub fn save(config: Config) -> std::io::Result<()> {
    save_to(&app_settings::settings_path(), config)
}

fn read_from(path: &Path) -> Config {
    app_settings::read_from::<Stored>(path).into()
}

/// Saves the Local Laya settings into `path`, keeping every other setting in it.
fn save_to(path: &Path, config: Config) -> std::io::Result<()> {
    let mut entries = serde_json::Map::new();
    entries.insert("runLocalLaya".into(), config.run_local_laya.into());
    entries.insert("layaPort".into(), config.port.into());
    app_settings::merge_into(path, entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A `settings.json` path holding `body`, if given, in a folder that goes when the
    /// returned `TempDir` drops.
    fn settings_file(body: Option<&str>) -> (crate::test_support::TempDir, std::path::PathBuf) {
        let dir = crate::test_support::TempDir::new("system-one-settings");
        let path = dir.join("settings.json");
        if let Some(body) = body {
            std::fs::write(&path, body).unwrap();
        }
        (dir, path)
    }

    #[test]
    fn system_one_settings_read_as_off_on_port_8000_when_missing() {
        let config = read_from(&settings_file(Some(r#"{"agentCommitStamping": false}"#)).1);
        assert_eq!(config, Config { run_local_laya: false, port: 8000 });
    }

    #[test]
    fn saved_system_one_settings_are_read_back() {
        let (_dir, path) = settings_file(Some(r#"{"runLocalLaya": true, "layaPort": 8765}"#));
        assert_eq!(read_from(&path), Config { run_local_laya: true, port: 8765 });
    }

    #[test]
    fn a_stored_port_out_of_range_reads_as_8000_and_keeps_the_other_settings() {
        let (_dir, path) = settings_file(Some(r#"{"agentCommitStamping": false, "runLocalLaya": true, "layaPort": 70000}"#));
        assert_eq!(read_from(&path), Config { run_local_laya: true, port: 8000 });
        assert!(!app_settings::read_from::<app_settings::AppSettings>(&path).agent_commit_stamping);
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
        save_to(&path, Config { run_local_laya: true, port: 8765 }).unwrap();
        assert_eq!(read_from(&path), Config { run_local_laya: true, port: 8765 });
        assert!(!app_settings::read_from::<app_settings::AppSettings>(&path).agent_commit_stamping);
        let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(raw["somethingElse"], 1);
    }

    #[test]
    fn saving_system_one_settings_with_no_settings_file_makes_one() {
        let (_dir, path) = settings_file(None);
        save_to(&path, Config { run_local_laya: false, port: 9000 }).unwrap();
        assert_eq!(read_from(&path).port, 9000);
    }
}
