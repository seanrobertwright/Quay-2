//! The project folder path the frontend sends: parsed before a workspace command saves it.

use std::path::Path;

/// How many characters of a refused path a message quotes: as many as a Windows path usually
/// has (MAX_PATH), so a real path shows whole and only a runaway value is cut.
const SHOWN_CHARS: usize = 260;

/// Reads a project folder path as the frontend sends it, and returns it unchanged when it is the
/// full path of a folder that exists. Refuses an empty or whitespace-only path, a relative path, a
/// path to nothing, a path to something that is not a folder and a path it cannot read, each with
/// a message that quotes the path, cut to its first `SHOWN_CHARS` characters.
pub fn parse_project_folder(path: &str) -> Result<&str, String> {
    if path.trim().is_empty() {
        return Err(format!("The project folder path is empty: {}.", shown(path)));
    }
    if !Path::new(path).is_absolute() {
        return Err(format!(
            "The project folder path is relative: {}. Give the full path, from the drive.",
            shown(path)
        ));
    }
    match std::fs::metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(format!("There is no folder at {}.", shown(path)))
        }
        Err(e) => Err(format!("Couldn't read the project folder {}: {}", shown(path), e)),
        Ok(found) if !found.is_dir() => Err(format!("{} is not a folder.", shown(path))),
        Ok(_) => Ok(path),
    }
}

/// `path` in quotes, cut to its first characters when it is long.
fn shown(path: &str) -> String {
    let mut chars = path.chars();
    let head: String = chars.by_ref().take(SHOWN_CHARS).collect();
    if chars.next().is_some() {
        format!("\"{head}...\"")
    } else {
        format!("\"{head}\"")
    }
}
