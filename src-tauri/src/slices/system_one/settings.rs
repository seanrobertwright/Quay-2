//! The Local Laya settings: "Run laya-serve when Quay starts", Command, Port and Models. They live
//! in Quay's settings file beside the other settings, read and written through
//! `workspace::settings`. Each field is parsed here, at the boundary, both when it is saved and
//! when it is read back.

use std::path::Path;

use serde::Deserialize;

use super::core::{Choice, Config};
use crate::slices::workspace::settings as app_settings;

/// The port the local Laya answers on until the operator picks another: `laya-serve`'s own default.
pub const DEFAULT_LAYA_PORT: u16 = 8000;

/// The Local Laya settings as stored. A missing key reads as its default.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Stored {
    run_local_laya: bool,
    /// A stored value outside 1 to 65535 reads as the default.
    #[serde(deserialize_with = "stored_laya_port")]
    laya_port: u16,
    /// A stored value the Command field would refuse reads as empty: `laya-serve` from PATH.
    #[serde(deserialize_with = "stored_laya_command")]
    laya_command: String,
    /// A stored value the Models field would refuse reads as empty: laya-serve's default set.
    #[serde(deserialize_with = "stored_laya_models")]
    laya_models: String,
    /// A stored value that isn't one of the three positions reads as local only.
    #[serde(deserialize_with = "stored_choice")]
    system_one_choice: Choice,
}

impl Default for Stored {
    /// `Config::default()`, so each default is stated once.
    fn default() -> Self {
        let Config { run_local_laya, port, command, models, choice } = Config::default();
        Stored { run_local_laya, laya_port: port, laya_command: command, laya_models: models, system_one_choice: choice }
    }
}

impl From<Stored> for Config {
    fn from(stored: Stored) -> Config {
        Config {
            run_local_laya: stored.run_local_laya,
            port: stored.laya_port,
            command: stored.laya_command,
            models: stored.laya_models,
            choice: stored.system_one_choice,
        }
    }
}

/// The program `laya-serve` is started as when the Command field is empty: found on PATH.
pub const DEFAULT_LAYA_PROGRAM: &str = "laya-serve";

/// The Command field as typed: a program path and its arguments, trimmed. Words are split on
/// whitespace, and a double-quoted stretch is one word, so a path with spaces can be quoted. A
/// quote that is never closed is refused. Empty means `laya-serve` from PATH.
pub fn parse_laya_command(text: &str) -> Result<String, String> {
    let text = text.trim();
    if text.chars().filter(|&c| c == '"').count() % 2 != 0 {
        return Err("Command has a quote that is never closed.".to_string());
    }
    Ok(text.to_string())
}

/// The program and arguments a Command value, as `parse_laya_command` accepted it, names:
/// `laya-serve` alone when it is empty. Double quotes group a word and are dropped; backslashes
/// are kept as typed, so Windows paths need no escaping.
pub fn command_argv(command: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut in_word = false;
    let mut quoted = false;
    for c in command.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                in_word = true;
            }
            c if c.is_whitespace() && !quoted => {
                if in_word {
                    words.push(std::mem::take(&mut word));
                    in_word = false;
                }
            }
            c => {
                word.push(c);
                in_word = true;
            }
        }
    }
    if in_word {
        words.push(word);
    }
    if words.is_empty() {
        words.push(DEFAULT_LAYA_PROGRAM.to_string());
    }
    words
}

/// The Models field as typed: a comma list of names, each of lowercase ASCII letters, digits and
/// hyphens, with no empty name. Spaces around a name are dropped, so the stored value is the
/// names joined by bare commas. Empty means laya-serve's default set.
pub fn parse_laya_models(text: &str) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(String::new());
    }
    let names: Vec<&str> = text.split(',').map(str::trim).collect();
    let valid = |name: &&str| !name.is_empty() && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !names.iter().all(valid) {
        return Err("Models must be names of lowercase letters, digits and hyphens, separated by commas, such as english.".to_string());
    }
    Ok(names.join(","))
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

/// The System One choice as the Settings radio group sends it: one of the three position names.
pub fn parse_choice(name: &str) -> Result<Choice, String> {
    Choice::from_name(name).ok_or_else(|| "System One choice must be local only, local first or hosted first.".to_string())
}

/// A stored `systemOneChoice`: anything but one of the three position names reads as local only,
/// so a corrupt setting fails safe without resetting the others.
fn stored_choice<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Choice, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value.as_str().and_then(Choice::from_name).unwrap_or_else(|| {
        tracing::error!("The stored System One choice {} is not a known position; reading it as local only", value);
        Choice::LocalOnly
    }))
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

/// A stored `layaCommand`: anything the Command field would refuse reads as empty.
fn stored_laya_command<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value.as_str().and_then(|text| parse_laya_command(text).ok()).unwrap_or_else(|| {
        tracing::error!("The stored System One command is not one the Command field takes; using laya-serve from PATH");
        String::new()
    }))
}

/// A stored `layaModels`: anything the Models field would refuse reads as empty.
fn stored_laya_models<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value.as_str().and_then(|text| parse_laya_models(text).ok()).unwrap_or_else(|| {
        tracing::error!("The stored System One models {} are not a list the Models field takes; using laya-serve's default set", value);
        String::new()
    }))
}

/// The Local Laya settings saved in Quay's storage folder.
pub fn load() -> Config {
    read_from(&app_settings::settings_path())
}

/// Saves the Local Laya settings in Quay's storage folder, keeping every other setting.
pub fn save(config: &Config) -> std::io::Result<()> {
    save_to(&app_settings::settings_path(), config)
}

fn read_from(path: &Path) -> Config {
    app_settings::read_from::<Stored>(path).into()
}

/// Saves the Local Laya settings into `path`, keeping every other setting in it.
fn save_to(path: &Path, config: &Config) -> std::io::Result<()> {
    let mut entries = serde_json::Map::new();
    entries.insert("runLocalLaya".into(), config.run_local_laya.into());
    entries.insert("layaPort".into(), config.port.into());
    entries.insert("layaCommand".into(), config.command.clone().into());
    entries.insert("layaModels".into(), config.models.clone().into());
    entries.insert("systemOneChoice".into(), serde_json::to_value(config.choice).map_err(std::io::Error::other)?);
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
        assert_eq!(config, Config { run_local_laya: false, port: 8000, ..Config::default() });
    }

    #[test]
    fn saved_system_one_settings_are_read_back() {
        let (_dir, path) = settings_file(Some(r#"{"runLocalLaya": true, "layaPort": 8765}"#));
        assert_eq!(read_from(&path), Config { run_local_laya: true, port: 8765, ..Config::default() });
    }

    #[test]
    fn a_stored_port_out_of_range_reads_as_8000_and_keeps_the_other_settings() {
        let (_dir, path) = settings_file(Some(r#"{"agentCommitStamping": false, "runLocalLaya": true, "layaPort": 70000}"#));
        assert_eq!(read_from(&path), Config { run_local_laya: true, port: 8000, ..Config::default() });
        assert!(!app_settings::read_from::<app_settings::AppSettings>(&path).agent_commit_stamping);
    }

    #[test]
    fn the_system_one_choice_reads_its_three_positions() {
        assert_eq!(Choice::from_name("local-only"), Some(Choice::LocalOnly));
        assert_eq!(Choice::from_name("local-first"), Some(Choice::LocalFirst));
        assert_eq!(Choice::from_name("hosted-first"), Some(Choice::HostedFirst));
    }

    #[test]
    fn an_unknown_system_one_choice_is_no_position() {
        for name in ["", "hosted", "Local-First", "local_first", " local-first", "jev"] {
            assert_eq!(Choice::from_name(name), None, "{name:?}");
        }
    }

    #[test]
    fn a_stored_choice_is_read_back_and_an_unknown_one_reads_as_local_only() {
        let (_dir, path) = settings_file(Some(r#"{"systemOneChoice": "hosted-first"}"#));
        assert_eq!(read_from(&path).choice, Choice::HostedFirst);
        let (_dir, path) = settings_file(Some(r#"{"systemOneChoice": "local-first"}"#));
        assert_eq!(read_from(&path).choice, Choice::LocalFirst);
        for stored in [r#""cloud""#, "7", "null", "true", r#"["hosted-first"]"#] {
            let (_dir, path) = settings_file(Some(&format!(r#"{{"systemOneChoice": {stored}, "runLocalLaya": true}}"#)));
            let config = read_from(&path);
            assert_eq!(config.choice, Choice::LocalOnly, "{stored}");
            assert!(config.run_local_laya, "the other settings are kept for {stored}");
        }
        assert_eq!(read_from(&settings_file(None).1).choice, Choice::LocalOnly, "missing reads as local only");
    }

    #[test]
    fn the_choice_field_refuses_an_unknown_position_with_a_message() {
        assert_eq!(parse_choice("hosted-first"), Ok(Choice::HostedFirst));
        assert_eq!(parse_choice("cloud"), Err("System One choice must be local only, local first or hosted first.".to_string()));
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
    fn the_command_field_is_trimmed_and_empty_means_laya_serve_from_path() {
        assert_eq!(parse_laya_command("   "), Ok(String::new()));
        assert_eq!(parse_laya_command("  laya-serve  "), Ok("laya-serve".to_string()));
        assert_eq!(
            parse_laya_command(r#" "C:\Program Files\laya\laya-serve.exe" --x "#),
            Ok(r#""C:\Program Files\laya\laya-serve.exe" --x"#.to_string())
        );
        assert_eq!(command_argv(""), vec!["laya-serve".to_string()]);
        assert_eq!(command_argv("uvx  laya-serve"), vec!["uvx".to_string(), "laya-serve".to_string()]);
        assert_eq!(
            command_argv(r#""C:\Program Files\laya\laya-serve.exe" "a b" c"#),
            vec![r"C:\Program Files\laya\laya-serve.exe".to_string(), "a b".to_string(), "c".to_string()]
        );
    }

    #[test]
    fn the_command_field_refuses_an_unclosed_quote() {
        let refused = parse_laya_command(r#""C:\Program Files\laya-serve.exe"#).unwrap_err();
        assert_eq!(refused, "Command has a quote that is never closed.");
    }

    #[test]
    fn the_models_field_takes_a_comma_list_of_lowercase_names() {
        assert_eq!(parse_laya_models(""), Ok(String::new()));
        assert_eq!(parse_laya_models("  "), Ok(String::new()));
        assert_eq!(parse_laya_models("english"), Ok("english".to_string()));
        assert_eq!(parse_laya_models(" english , code-2 "), Ok("english,code-2".to_string()));
    }

    #[test]
    fn the_models_field_refuses_empty_names_and_other_characters() {
        for text in ["english,", ",english", "english,,code", "English", "en glish", "eng_lish", "français", "a;b"] {
            let refused = parse_laya_models(text).expect_err(text);
            assert_eq!(
                refused, "Models must be names of lowercase letters, digits and hyphens, separated by commas, such as english.",
                "{text:?}"
            );
        }
    }

    #[test]
    fn saved_command_and_models_are_read_back_and_bad_stored_values_read_as_empty() {
        let (_dir, path) = settings_file(Some(r#"{"runLocalLaya": true, "layaCommand": "uvx laya-serve", "layaModels": "english"}"#));
        let config = read_from(&path);
        assert_eq!((config.command.as_str(), config.models.as_str()), ("uvx laya-serve", "english"));

        let (_dir, path) = settings_file(Some(r#"{"runLocalLaya": true, "layaCommand": "\"open", "layaModels": "Bad,"}"#));
        let config = read_from(&path);
        assert_eq!((config.command.as_str(), config.models.as_str()), ("", ""));
        assert!(config.run_local_laya);
    }

    #[test]
    fn saving_system_one_settings_keeps_the_other_settings() {
        let (_dir, path) = settings_file(Some(r#"{"agentCommitStamping": false, "somethingElse": 1}"#));
        let config = Config { run_local_laya: true, port: 8765, command: "uvx laya-serve".into(), models: "english".into(), choice: Choice::LocalFirst };
        save_to(&path, &config).unwrap();
        assert_eq!(read_from(&path), config);
        assert!(!app_settings::read_from::<app_settings::AppSettings>(&path).agent_commit_stamping);
        let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(raw["somethingElse"], 1);
    }

    #[test]
    fn saving_system_one_settings_with_no_settings_file_makes_one() {
        let (_dir, path) = settings_file(None);
        save_to(&path, &Config { run_local_laya: false, port: 9000, ..Config::default() }).unwrap();
        assert_eq!(read_from(&path).port, 9000);
    }
}
