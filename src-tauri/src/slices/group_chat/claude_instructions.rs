//! The project instructions a Claude seat is given. A seat runs with `--setting-sources user`, so
//! Claude Code loads nothing from the project folder: no hooks, permission rules, agents, commands,
//! plugins or MCP servers, and no `CLAUDE.md` either. Quay gathers the project's instruction files
//! itself, as Claude Code would for a normal session, into one text the run reads through
//! `--append-system-prompt-file`.
//!
//! The text holds the project root's `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md`, each
//! one that exists, with its `@path` imports expanded after it. Parent folders and the operator's
//! own `CLAUDE.md` are never read here: the user setting source still loads the latter.
//!
//! An import is `@` at the start of a line or after whitespace, then the path up to the next
//! whitespace (`\ ` keeps a space in it). It resolves relative to the file that holds it, and it is
//! followed only when it stays inside the project folder: an absolute path, one starting with `~`,
//! one that climbs out through `..` and, through `ProjectFiles`, one that leaves through a link are
//! skipped. Imports inside code spans and fenced code blocks are text, as Claude Code leaves them.
//! An import that is skipped or missing is left as a one-line note naming it. Nesting stops after
//! `MAX_IMPORT_DEPTH` levels, each file is read once, so a cycle stops, and the whole text stops
//! with a note at `MAX_INSTRUCTIONS_BYTES`.

use std::path::{Component, Path, PathBuf};

/// The most text the instructions hold, in bytes, before they stop with a note.
pub const MAX_INSTRUCTIONS_BYTES: usize = 256 * 1024;

/// The most levels of imports followed below a root file, as Claude Code follows.
pub const MAX_IMPORT_DEPTH: usize = 5;

/// The project's instruction files, in the order Claude Code loads them.
const ROOT_FILES: [&str; 3] = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"];

/// Why an import that leaves the project folder isn't followed.
const OUTSIDE: &str = "it points outside the project folder";

/// Why a project file wasn't read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unread {
    /// No file is there, or it couldn't be read as text.
    Missing,
    /// The path leaves the project folder, such as through a link.
    Outside,
}

/// The files of a project folder, by their path relative to it: forward slashes, no `.` or `..`.
pub trait ProjectFiles {
    fn read(&self, path: &str) -> Result<String, Unread>;
}

/// The instructions a Claude seat gets from the project, or `None` when the project has no
/// instruction file at all, since `--append-system-prompt-file` fails a run whose file is missing.
pub fn project_instructions(files: &impl ProjectFiles) -> Option<String> {
    let mut gather = Gather { files, text: String::new(), read: Vec::new(), full: false, any: false };
    for root in ROOT_FILES {
        if gather.full {
            break;
        }
        if let Ok(body) = files.read(root) {
            gather.any = true;
            gather.read.push(root.to_string());
            gather.add_file(root, None, &body, 0);
        }
    }
    gather.any.then_some(gather.text)
}

struct Gather<'a, F: ProjectFiles> {
    files: &'a F,
    text: String,
    /// Each file already read, so none is read twice.
    read: Vec<String>,
    /// Whether the size cap has been reached and its note written.
    full: bool,
    /// Whether any of the root instruction files was read.
    any: bool,
}

impl<F: ProjectFiles> Gather<'_, F> {
    /// Adds `body`, the file at `path`, then a note for each import it skips and each import it
    /// follows, depth first.
    fn add_file(&mut self, path: &str, imported_by: Option<&str>, body: &str, depth: usize) {
        let heading = match imported_by {
            None => format!("Contents of {path}, the project's instructions:\n\n"),
            Some(parent) => format!("Contents of {path}, imported by {parent}:\n\n"),
        };
        if !self.push(&heading) || !self.push(body.trim_end()) || !self.push("\n\n") {
            return;
        }
        for import in imports(body) {
            if self.full {
                return;
            }
            match self.follow(path, &import, depth) {
                Ok((target, body)) => self.add_file(&target, Some(path), &body, depth + 1),
                Err(reason) => {
                    let note = format!("(Quay left out the import @{import} in {path}: {reason}.)\n\n");
                    if !self.push(&note) {
                        return;
                    }
                }
            }
        }
    }

    /// The project path `import`, found in the file at `from`, names, and what it holds; or why it
    /// isn't followed.
    fn follow(&mut self, from: &str, import: &str, depth: usize) -> Result<(String, String), String> {
        if depth >= MAX_IMPORT_DEPTH {
            return Err(format!("imports nest at most {MAX_IMPORT_DEPTH} levels deep"));
        }
        let target = resolve(from, import).ok_or(OUTSIDE)?;
        if self.read.contains(&target) {
            return Err("that file is already included".to_string());
        }
        self.read.push(target.clone());
        match self.files.read(&target) {
            Ok(body) => Ok((target, body)),
            Err(Unread::Missing) => Err("no such file in the project folder".to_string()),
            Err(Unread::Outside) => Err(OUTSIDE.to_string()),
        }
    }

    /// Adds `piece` to the text, or as much of it as fits under the cap followed by the cap's note.
    /// False once the cap is reached.
    fn push(&mut self, piece: &str) -> bool {
        if self.full {
            return false;
        }
        let room = MAX_INSTRUCTIONS_BYTES.saturating_sub(self.text.len());
        if piece.len() <= room {
            self.text.push_str(piece);
            return true;
        }
        let mut cut = room;
        while !piece.is_char_boundary(cut) {
            cut -= 1;
        }
        self.text.push_str(&piece[..cut]);
        let kib = MAX_INSTRUCTIONS_BYTES / 1024;
        self.text.push_str(&format!("\n\n(Quay stopped the project's instructions here: they reached {kib} KiB.)\n"));
        self.full = true;
        false
    }
}

/// The project path `import` names, relative to the folder of the file at `from`; `None` when it is
/// absolute, starts with `~` or climbs out of the project folder.
fn resolve(from: &str, import: &str) -> Option<String> {
    let path = Path::new(import);
    let drive = import.as_bytes().get(1) == Some(&b':');
    if import.starts_with('~') || import.starts_with('/') || import.starts_with('\\') || drive || path.has_root() {
        return None;
    }
    let mut parts: Vec<String> = Path::new(from)
        .parent()
        .map(|p| p.components().filter_map(normal_part).collect())
        .unwrap_or_default();
    for component in Path::new(&import.replace('\\', "/")).components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop()?;
            }
            Component::Normal(part) => parts.push(part.to_string_lossy().into_owned()),
            Component::Prefix(_) | Component::RootDir => return None,
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// The text of `component` when it is a plain folder or file name, not a root, `.` or `..`.
fn normal_part(component: Component) -> Option<String> {
    match component {
        Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
        _ => None,
    }
}

/// The import paths in `body`, in order, leaving out those inside fenced code blocks and code spans.
fn imports(body: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut fence: Option<&str> = None;
    for line in body.lines() {
        let trimmed = line.trim_start();
        let opens = ["```", "~~~"].into_iter().find(|mark| trimmed.starts_with(mark));
        match (fence, opens) {
            (None, Some(mark)) => {
                fence = Some(mark);
                continue;
            }
            (Some(open), Some(mark)) if open == mark => {
                fence = None;
                continue;
            }
            (Some(_), _) => continue,
            (None, None) => {}
        }
        // Text between backticks is a code span: the odd pieces of a split at backticks
        for (i, piece) in line.split('`').enumerate() {
            if i % 2 == 0 {
                imports_in_text(piece, &mut found);
            }
        }
    }
    found
}

/// The imports in `text`, which holds no code: `@` at the start or after whitespace, then a path.
fn imports_in_text(text: &str, found: &mut Vec<String>) {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '@' && (i == 0 || chars[i - 1].is_whitespace()) {
            let mut path = String::new();
            let mut j = i + 1;
            while j < chars.len() {
                match chars[j] {
                    '\\' if chars.get(j + 1) == Some(&' ') => {
                        path.push(' ');
                        j += 2;
                    }
                    c if c.is_whitespace() => break,
                    c => {
                        path.push(c);
                        j += 1;
                    }
                }
            }
            if !path.is_empty() {
                found.push(path);
            }
            i = j;
        } else {
            i += 1;
        }
    }
}

/// A project folder on disk. A path that resolves, through a link, outside the folder is `Outside`.
pub struct ProjectFolder {
    root: PathBuf,
}

impl ProjectFolder {
    pub fn new(root: &Path) -> Self {
        ProjectFolder { root: root.canonicalize().unwrap_or_else(|_| root.to_path_buf()) }
    }
}

impl ProjectFiles for ProjectFolder {
    fn read(&self, path: &str) -> Result<String, Unread> {
        let real = self.root.join(path).canonicalize().map_err(|_| Unread::Missing)?;
        if !real.starts_with(&self.root) {
            return Err(Unread::Outside);
        }
        if !real.is_file() {
            return Err(Unread::Missing);
        }
        std::fs::read_to_string(&real).map_err(|_| Unread::Missing)
    }
}

#[cfg(test)]
#[path = "claude_instructions_tests.rs"]
mod tests;
