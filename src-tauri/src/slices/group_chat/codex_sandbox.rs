//! The Windows sandbox mode a room's Codex seats run under: the one the operator set up for Codex
//! itself, read from the `sandbox` key of the `[windows]` table in Codex's `config.toml` when the
//! room starts. Quay reads that one value from the file and nothing else; a seat still runs with
//! `--ignore-user-config`, so the rest of the operator's configuration stays out of it.

use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::slices::sessions::commands::get_home_dir;

/// A Windows sandbox mode Codex documents. Each is passed to Codex only as Quay spells it here,
/// never as the configuration file wrote it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowsSandbox {
    /// Commands run as separate sandbox users behind firewall rules; set up by an administrator.
    Elevated,
    /// Commands run under the operator's own account with writes blocked and network access only
    /// discouraged, through proxy variables.
    Unelevated,
    /// The sandbox newer Windows builds provide.
    Mxc,
}

impl WindowsSandbox {
    const ALL: [WindowsSandbox; 3] = [WindowsSandbox::Elevated, WindowsSandbox::Unelevated, WindowsSandbox::Mxc];

    /// The mode as Codex spells it.
    pub fn as_str(self) -> &'static str {
        match self {
            WindowsSandbox::Elevated => "elevated",
            WindowsSandbox::Unelevated => "unelevated",
            WindowsSandbox::Mxc => "mxc",
        }
    }

    /// The mode `text` names, spelled exactly as Codex spells it.
    fn parse(text: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|mode| mode.as_str() == text)
    }
}

/// The largest configuration file Quay reads, in bytes. A larger one gives no mode.
const MAX_CONFIG_BYTES: u64 = 1 << 20;

/// The part of Codex's configuration Quay reads. Every other setting is skipped by the parse and
/// never kept.
#[derive(Deserialize)]
struct Config {
    windows: Option<WindowsTable>,
}

#[derive(Deserialize)]
struct WindowsTable {
    sandbox: Option<toml::Value>,
}

/// The mode the text of a Codex `config.toml` sets: a documented mode, or none when the text sets
/// none, sets one Codex doesn't document, or isn't TOML.
pub fn from_config(text: &str) -> Option<WindowsSandbox> {
    let config: Config = toml::from_str(text).ok()?;
    WindowsSandbox::parse(config.windows?.sandbox?.as_str()?)
}

/// The mode the Codex configuration at `path` sets, or none when the file is missing, can't be
/// read, is larger than Quay reads, or sets none.
pub fn read_config(path: &Path) -> Option<WindowsSandbox> {
    let file = std::fs::File::open(path).ok()?;
    let mut text = String::new();
    file.take(MAX_CONFIG_BYTES + 1).read_to_string(&mut text).ok()?;
    if text.len() as u64 > MAX_CONFIG_BYTES {
        return None;
    }
    from_config(&text)
}

/// The configuration file Codex itself reads: `config.toml` in `CODEX_HOME` when that is set to a
/// folder, or in `.codex` in the operator's home folder.
pub fn codex_config_path() -> Option<PathBuf> {
    config_path_in(std::env::var_os("CODEX_HOME").map(PathBuf::from), get_home_dir().ok())
}

/// `config.toml` in `codex_home` when it is set and not empty, else in `.codex` under `home`.
fn config_path_in(codex_home: Option<PathBuf>, home: Option<PathBuf>) -> Option<PathBuf> {
    let folder = match codex_home.filter(|p| !p.as_os_str().is_empty()) {
        Some(folder) => folder,
        None => home.filter(|p| !p.as_os_str().is_empty())?.join(".codex"),
    };
    Some(folder.join("config.toml"))
}

#[cfg(test)]
#[path = "codex_sandbox_tests.rs"]
mod tests;
