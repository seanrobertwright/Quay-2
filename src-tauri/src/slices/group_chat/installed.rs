//! Which seat CLIs are installed, for the New Group chat dialog and the seat runner: a CLI is
//! installed when its program is found on Quay's `PATH`, on the live Windows User/Machine `PATH`
//! from the registry (so a stale startup `PATH` does not hide installed CLIs), or in the CLI's
//! standard per-user install folder. Sign-in is not checked: a seat on a signed-out CLI fails its
//! turn. A CLI can also be off in the dialog's folder, with the reason the room manager would
//! refuse the room for.

use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::adapters::{antigravity, Cli, RunInput};

/// The npm package that holds PiG's Windows binary for this machine's architecture.
#[cfg(all(windows, target_arch = "aarch64"))]
const PIG_NPM_PLATFORM: &str = "pig-win32-arm64";
#[cfg(all(windows, not(target_arch = "aarch64")))]
const PIG_NPM_PLATFORM: &str = "pig-win32-x64";

/// The folder of PiG's npm package that holds the real binary, from the folder holding npm's shim.
#[cfg(windows)]
const PIG_NPM_BINARY_DIR: [&str; 6] =
    ["node_modules", "@pi-in-go", "pig", "node_modules", "@pi-in-go", PIG_NPM_PLATFORM];

/// One CLI a seat can run on, as the dialog lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatCliInfo {
    pub id: &'static str,
    pub installed: bool,
    /// Why a seat on it can't run in the dialog's folder, as the dialog shows it, or None.
    pub off_reason: Option<String>,
}

/// Every CLI a seat can run on, and whether its program is in a folder on `path`.
pub fn seat_clis_on(path: Option<&OsStr>) -> Vec<SeatCliInfo> {
    let dirs = merge_path_dirs([path]);
    seat_clis_in_dirs(&dirs, None, None)
}

/// `seat_clis_on`, with each CLI that can't run a seat in `folder` off and the reason. Only
/// Antigravity is ever off this way: in a project with workspace hooks or custom agents.
pub fn seat_clis_in(path: Option<&OsStr>, folder: Option<&Path>) -> Vec<SeatCliInfo> {
    let dirs = merge_path_dirs([path]);
    seat_clis_in_dirs(&dirs, None, folder)
}

/// Every CLI a seat can run on, resolved against `dirs` and `home`, with any folder-scoped
/// `off_reason` for `folder`.
fn seat_clis_in_dirs(dirs: &[PathBuf], home: Option<&Path>, folder: Option<&Path>) -> Vec<SeatCliInfo> {
    Cli::ALL
        .into_iter()
        .map(|cli| {
            let off_reason = match (cli, folder) {
                (Cli::Antigravity, Some(folder)) => antigravity::project_off_reason(folder),
                _ => None,
            };
            SeatCliInfo {
                id: cli.adapter().id,
                installed: resolve_program_in(cli, dirs, home).is_some(),
                off_reason,
            }
        })
        .collect()
}

/// Resolves the executable path for a run of `cli` using Quay's live search directories and user
/// home fallbacks. Shared by the dialog's installed check and the seat runner so both agree.
pub fn resolve_program(cli: Cli) -> Option<PathBuf> {
    let dirs = live_search_dirs();
    resolve_program_in(cli, &dirs, user_home().as_deref())
}

/// Resolves the executable path for `cli` in `dirs`, then in `cli`'s standard fallback folders
/// under `home` (when `home` is absolute). On Windows, `.exe` is preferred over `.cmd`/`.bat` in
/// the same directory, and PiG's real npm binary behind `pig.cmd` is preferred over the shim.
pub(crate) fn resolve_program_in(cli: Cli, dirs: &[PathBuf], home: Option<&Path>) -> Option<PathBuf> {
    let program = program_of(cli);
    if let Some(found) = dirs.iter().find_map(|dir| find_in_dir(cli, program, dir)) {
        return Some(found);
    }
    let home = home.filter(|h| h.is_absolute())?;
    fallback_dirs(cli, home)
        .into_iter()
        .find_map(|dir| find_in_dir(cli, program, &dir))
}

/// Looks for `program` inside a single directory `dir`.
fn find_in_dir(cli: Cli, program: &str, dir: &Path) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let exe = dir.join(format!("{program}.exe"));
        if exe.is_file() {
            return Some(exe);
        }
        if cli == Cli::Pig && dir.join("pig.cmd").is_file() {
            let real = PIG_NPM_BINARY_DIR.iter().fold(dir.to_path_buf(), |d, part| d.join(part)).join("pig.exe");
            if real.is_file() {
                return Some(real);
            }
        }
        for ext in ["cmd", "bat"] {
            let shim = dir.join(format!("{program}.{ext}"));
            if shim.is_file() {
                return Some(shim);
            }
        }
        None
    }
    #[cfg(not(windows))]
    {
        let _ = cli;
        let candidate = dir.join(program);
        candidate.is_file().then_some(candidate)
    }
}

/// Standard per-user install folders checked when `cli` is not on `PATH`.
fn fallback_dirs(cli: Cli, home: &Path) -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        match cli {
            Cli::Claude => vec![home.join(".local").join("bin")],
            Cli::Codex => vec![home.join("AppData").join("Local").join("Programs").join("OpenAI").join("Codex").join("bin")],
            Cli::Pig => vec![
                home.join("AppData").join("Local").join("Programs").join("pig"),
                home.join("go").join("bin"),
            ],
            Cli::OpenCode => vec![home.join(".bun").join("bin")],
            Cli::Antigravity => vec![home.join("AppData").join("Local").join("agy").join("bin")],
        }
    }
    #[cfg(not(windows))]
    {
        match cli {
            Cli::Claude => vec![home.join(".local").join("bin")],
            Cli::Codex => vec![],
            Cli::Pig => vec![home.join("go").join("bin")],
            Cli::OpenCode => vec![home.join(".bun").join("bin")],
            Cli::Antigravity => vec![home.join(".local").join("bin")],
        }
    }
}

/// Merges one or more `PATH`-formatted values into a deduplicated list of non-empty directories,
/// preserving first-seen order.
pub(crate) fn merge_path_dirs<'a>(sources: impl IntoIterator<Item = Option<&'a OsStr>>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut seen = HashSet::new();
    for path in sources.into_iter().flatten() {
        for dir in std::env::split_paths(path) {
            if dir.as_os_str().is_empty() {
                continue;
            }
            let key = dedup_key(&dir);
            if seen.insert(key) {
                dirs.push(dir);
            }
        }
    }
    dirs
}

fn dedup_key(dir: &Path) -> String {
    let raw = dir.to_string_lossy();
    let trimmed = raw.trim_end_matches(['\\', '/']);
    if cfg!(windows) {
        trimmed.to_ascii_lowercase()
    } else {
        trimmed.to_string()
    }
}

/// The search directories for live CLI lookup: Quay's process `PATH`, followed on Windows by the
/// live User and Machine `Path` values from the registry so a stale startup `PATH` cannot hide
/// installed CLIs.
fn live_search_dirs() -> Vec<PathBuf> {
    let process = std::env::var_os("PATH");
    #[cfg(windows)]
    {
        let user = read_windows_registry_path(windows_sys::Win32::System::Registry::HKEY_CURRENT_USER, "Environment");
        let machine = read_windows_registry_path(
            windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE,
            r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
        );
        merge_path_dirs([process.as_deref(), user.as_deref(), machine.as_deref()])
    }
    #[cfg(not(windows))]
    {
        merge_path_dirs([process.as_deref()])
    }
}

/// Reads and expands the `Path` string value from a Windows registry key, returning `None` if
/// absent or unreadable.
#[cfg(windows)]
fn read_windows_registry_path(root: windows_sys::Win32::System::Registry::HKEY, subkey: &str) -> Option<OsString> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{RegGetValueW, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ};

    let subkey_wide: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
    let value_wide: Vec<u16> = "Path".encode_utf16().chain(std::iter::once(0)).collect();
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;
    let mut byte_len: u32 = 0;

    // SAFETY: subkey_wide and value_wide are NUL-terminated UTF-16 strings; passing null data
    // queries the required buffer size in bytes.
    let status = unsafe {
        RegGetValueW(root, subkey_wide.as_ptr(), value_wide.as_ptr(), flags, std::ptr::null_mut(), std::ptr::null_mut(), &mut byte_len)
    };
    if status != ERROR_SUCCESS || byte_len < 2 {
        return None;
    }

    let mut buf = vec![0u16; (byte_len as usize).div_ceil(2)];
    // SAFETY: buf is sized to hold byte_len bytes of UTF-16 data written by RegGetValueW.
    let status = unsafe {
        RegGetValueW(
            root,
            subkey_wide.as_ptr(),
            value_wide.as_ptr(),
            flags,
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast(),
            &mut byte_len,
        )
    };
    if status != ERROR_SUCCESS {
        return None;
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Some(OsString::from_wide(&buf[..len]))
}

fn user_home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

/// The program a run of `cli` starts, by its bare name.
fn program_of(cli: Cli) -> &'static str {
    let input = RunInput { prompt: "", resume: None, windows_sandbox: None, launch_dir: std::path::Path::new(""), launch_files: &[] };
    (cli.adapter().command)(&input).program
}

/// The file name a program started by its bare name has on this system.
#[cfg(test)]
fn program_file(program: &str) -> String {
    if cfg!(windows) {
        format!("{program}.exe")
    } else {
        program.to_string()
    }
}

/// Every CLI a seat can run on, whether it is installed, and why it is off in `folder`, the
/// dialog's folder, in the order the dialog lists them. An empty folder is no folder.
#[tauri::command]
pub fn group_chat_seat_clis(folder: Option<String>) -> Vec<SeatCliInfo> {
    let folder = folder.filter(|folder| !folder.trim().is_empty());
    seat_clis_in_dirs(&live_search_dirs(), user_home().as_deref(), folder.as_deref().map(Path::new))
}

#[cfg(test)]
#[path = "installed_tests.rs"]
mod tests;
