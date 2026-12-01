//! The parse of the one setting Quay reads from the operator's Codex configuration.

use std::path::PathBuf;

use super::{config_path_in, from_config, read_config, WindowsSandbox};
use crate::test_support::TempDir;

#[test]
fn only_the_modes_codex_documents_are_read_from_the_windows_table() {
    let cases: &[(&str, Option<WindowsSandbox>)] = &[
        ("[windows]\nsandbox = \"elevated\"\n", Some(WindowsSandbox::Elevated)),
        ("[windows]\nsandbox = \"unelevated\"\n", Some(WindowsSandbox::Unelevated)),
        ("[windows]\nsandbox = \"mxc\"\n", Some(WindowsSandbox::Mxc)),
        // The same key, written as a dotted key or an inline table
        ("windows.sandbox = \"elevated\"\n", Some(WindowsSandbox::Elevated)),
        ("windows = { sandbox = \"mxc\" }\n", Some(WindowsSandbox::Mxc)),
        // Among other settings, which are not read
        (
            "model = \"gpt-5\"\n[mcp_servers.docs]\ncommand = \"docs-mcp\"\n[windows]\nsandbox = \"unelevated\"\nother = 1\n",
            Some(WindowsSandbox::Unelevated),
        ),
        // No file text, no table, no key
        ("", None),
        ("model = \"gpt-5\"\n", None),
        ("[windows]\nother = \"elevated\"\n", None),
        // A value Codex doesn't document, in another spelling, or not a string
        ("[windows]\nsandbox = \"none\"\n", None),
        ("[windows]\nsandbox = \"Elevated\"\n", None),
        ("[windows]\nsandbox = \" elevated\"\n", None),
        ("[windows]\nsandbox = \"elevated \"\n", None),
        ("[windows]\nsandbox = 'elevated\" -c x=\"y'\n", None),
        ("[windows]\nsandbox = \"un elevated\"\n", None),
        ("[windows]\nsandbox = true\n", None),
        ("windows = \"elevated\"\n", None),
        // The key somewhere other than the top-level Windows table
        ("[profiles.fast.windows]\nsandbox = \"elevated\"\n", None),
        ("sandbox = \"elevated\"\n", None),
        // A file Codex couldn't read either
        ("[windows\nsandbox = \"elevated\"\n", None),
    ];
    for (text, mode) in cases {
        assert_eq!(from_config(text), *mode, "{text}");
    }
}

#[test]
fn a_missing_file_gives_no_mode_and_a_present_one_gives_its_mode() {
    let dir = TempDir::new("codex-config");
    let path = dir.join("config.toml");
    assert_eq!(read_config(&path), None);
    std::fs::write(&path, "[windows]\nsandbox = \"elevated\"\n").unwrap();
    assert_eq!(read_config(&path), Some(WindowsSandbox::Elevated));
}

#[test]
fn a_mode_is_saved_as_codex_spells_it() {
    for (mode, saved) in
        [(WindowsSandbox::Elevated, "elevated"), (WindowsSandbox::Unelevated, "unelevated"), (WindowsSandbox::Mxc, "mxc")]
    {
        assert_eq!(serde_json::to_value(mode).unwrap(), serde_json::Value::from(saved));
        assert_eq!(mode.as_str(), saved);
    }
}

#[test]
fn the_file_is_the_one_codex_reads_codex_home_first_then_the_home_folder() {
    let home = || Some(PathBuf::from("home"));
    let cases: [(Option<&str>, Option<PathBuf>, Option<PathBuf>); 5] = [
        (Some("codex-home"), home(), Some(PathBuf::from("codex-home").join("config.toml"))),
        (None, home(), Some(PathBuf::from("home").join(".codex").join("config.toml"))),
        (Some(""), home(), Some(PathBuf::from("home").join(".codex").join("config.toml"))),
        (None, None, None),
        (None, Some(PathBuf::new()), None),
    ];
    for (codex_home, home, path) in cases {
        assert_eq!(config_path_in(codex_home.map(PathBuf::from), home), path, "{codex_home:?}");
    }
}

#[test]
fn a_file_larger_than_quay_reads_gives_no_mode() {
    let dir = TempDir::new("codex-config-large");
    let path = dir.join("config.toml");
    let padding = format!("# {}\n", "x".repeat(2 << 20));
    std::fs::write(&path, format!("[windows]\nsandbox = \"elevated\"\n{padding}")).unwrap();
    assert_eq!(read_config(&path), None);
}
