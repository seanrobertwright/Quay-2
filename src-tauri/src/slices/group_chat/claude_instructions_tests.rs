//! The project instructions a Claude seat is given, built from an in-memory project folder.

use std::collections::HashMap;

use super::{project_instructions, ProjectFiles, Unread, MAX_INSTRUCTIONS_BYTES};

/// A project folder held in memory: each project-relative path and what it holds. A path listed
/// under `outside` reads as one that leaves the folder through a link.
#[derive(Default)]
struct Folder {
    files: HashMap<&'static str, String>,
    outside: Vec<&'static str>,
}

impl Folder {
    fn with(files: &[(&'static str, &str)]) -> Self {
        Folder { files: files.iter().map(|(p, t)| (*p, t.to_string())).collect(), outside: Vec::new() }
    }
}

impl ProjectFiles for Folder {
    fn read(&self, path: &str) -> Result<String, Unread> {
        if self.outside.contains(&path) {
            return Err(Unread::Outside);
        }
        self.files.get(path).cloned().ok_or(Unread::Missing)
    }
}

#[test]
fn a_project_without_any_claude_md_has_no_instructions() {
    assert_eq!(project_instructions(&Folder::with(&[("AGENTS.md", "fact")])), None);
}

#[test]
fn one_import_is_expanded_after_the_file_that_imports_it() {
    let folder = Folder::with(&[("CLAUDE.md", "Read this.\n@AGENTS.md\n"), ("AGENTS.md", "The fact is 42.\n")]);
    let text = project_instructions(&folder).unwrap();
    let root = text.find("Read this.").unwrap();
    let imported = text.find("The fact is 42.").unwrap();
    assert!(root < imported, "{text}");
    assert!(text.contains("AGENTS.md, imported by CLAUDE.md"), "{text}");
}

#[test]
fn nested_imports_resolve_relative_to_the_file_that_holds_them() {
    let folder = Folder::with(&[
        ("CLAUDE.md", "@docs/a.md"),
        ("docs/a.md", "A here. @b.md and @../top.md"),
        ("docs/b.md", "B here."),
        ("top.md", "Top here."),
    ]);
    let text = project_instructions(&folder).unwrap();
    for expected in ["A here.", "B here.", "Top here.", "docs/b.md, imported by docs/a.md", "top.md, imported by docs/a.md"] {
        assert!(text.contains(expected), "missing {expected:?} in {text}");
    }
}

#[test]
fn a_cycle_stops_with_each_file_read_once() {
    let folder = Folder::with(&[("CLAUDE.md", "Root. @a.md"), ("a.md", "Alpha. @b.md"), ("b.md", "Beta. @a.md @CLAUDE.md")]);
    let text = project_instructions(&folder).unwrap();
    assert_eq!(text.matches("Alpha.").count(), 1, "{text}");
    assert_eq!(text.matches("Root.").count(), 1, "{text}");
    assert!(text.contains("(Quay left out the import @a.md in b.md: that file is already included.)"), "{text}");
}

#[test]
fn an_import_outside_the_project_is_left_as_a_note() {
    let mut folder = Folder::with(&[("CLAUDE.md", "@../secret.md @/etc/passwd @~/notes.md @C:/x.md @linked.md")]);
    folder.outside.push("linked.md");
    let text = project_instructions(&folder).unwrap();
    for import in ["../secret.md", "/etc/passwd", "~/notes.md", "C:/x.md", "linked.md"] {
        let note = format!("(Quay left out the import @{import} in CLAUDE.md: it points outside the project folder.)");
        assert!(text.contains(&note), "missing {note:?} in {text}");
    }
}

#[test]
fn an_import_in_a_code_span_or_fenced_block_is_text() {
    let folder = Folder::with(&[
        ("CLAUDE.md", "Use `@span.md` here.\n```\n@fenced.md\n```\n~~~sh\n@tilde.md\n~~~\nmail me@host.md\n@real.md"),
        ("span.md", "SPAN"),
        ("fenced.md", "FENCED"),
        ("tilde.md", "TILDE"),
        ("host.md", "HOST"),
        ("real.md", "REAL"),
    ]);
    let text = project_instructions(&folder).unwrap();
    assert!(text.contains("REAL"), "{text}");
    for unexpected in ["SPAN", "FENCED", "TILDE", "HOST"] {
        assert!(!text.contains(unexpected), "{unexpected} expanded in {text}");
    }
}

#[test]
fn a_missing_import_is_left_as_a_note() {
    let folder = Folder::with(&[("CLAUDE.md", "See @gone.md please.")]);
    let text = project_instructions(&folder).unwrap();
    assert!(text.contains("See @gone.md please."), "{text}");
    assert!(text.contains("(Quay left out the import @gone.md in CLAUDE.md: no such file in the project folder.)"), "{text}");
}

#[test]
fn nesting_stops_after_five_levels() {
    let folder = Folder::with(&[
        ("CLAUDE.md", "@1.md"),
        ("1.md", "L1 @2.md"),
        ("2.md", "L2 @3.md"),
        ("3.md", "L3 @4.md"),
        ("4.md", "L4 @5.md"),
        ("5.md", "L5 @6.md"),
        ("6.md", "L6"),
    ]);
    let text = project_instructions(&folder).unwrap();
    assert!(text.contains("L5"), "{text}");
    assert!(!text.contains("L6"), "{text}");
    assert!(text.contains("(Quay left out the import @6.md in 5.md: imports nest at most 5 levels deep.)"), "{text}");
}

#[test]
fn the_text_stops_with_a_note_at_the_size_cap() {
    let big = "x".repeat(200 * 1024);
    let folder = Folder::with(&[("CLAUDE.md", "@a.md @b.md @c.md"), ("a.md", &big), ("b.md", &big), ("c.md", "NEVER")]);
    let text = project_instructions(&folder).unwrap();
    assert!(text.len() <= MAX_INSTRUCTIONS_BYTES + 200, "{}", text.len());
    assert!(text.ends_with("(Quay stopped the project's instructions here: they reached 256 KiB.)\n"));
    assert!(!text.contains("NEVER"));
}

#[test]
fn the_local_and_dot_claude_files_follow_the_root_one() {
    let folder =
        Folder::with(&[("CLAUDE.md", "ROOT"), (".claude/CLAUDE.md", "DOT @x.md"), (".claude/x.md", "DOTX"), ("CLAUDE.local.md", "LOCAL")]);
    let text = project_instructions(&folder).unwrap();
    let at = |s: &str| text.find(s).unwrap_or_else(|| panic!("missing {s} in {text}"));
    assert!(at("ROOT") < at("DOT") && at("DOT") < at("DOTX") && at("DOTX") < at("LOCAL"), "{text}");
    assert_eq!(project_instructions(&Folder::with(&[("CLAUDE.local.md", "LOCAL")])).unwrap().contains("LOCAL"), true);
}
