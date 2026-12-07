//! What a click on a file link does: which file the file manager shows, when the diff view opens instead, and
//! what the operator is told when neither does.

use std::path::{Path, PathBuf};

use parking_lot::Mutex;

use super::show_file::{show_file, Shown};
use crate::slices::pty::manager::PtyManager;
use crate::slices::pty::models::{test_terminal, ClaudeStatus, RunKind};
use crate::test_support::TempDir;

/// A folder spelled as a terminal's is, without the system's prefix.
fn plain(path: &Path) -> PathBuf {
    let path = path.to_str().unwrap();
    PathBuf::from(path.strip_prefix(r"\\?\").unwrap_or(path))
}

struct Quay {
    terminals: PtyManager,
    revealed: Mutex<Vec<PathBuf>>,
    dir: TempDir,
}

impl Quay {
    /// Two terminals, each in a folder of its own.
    fn new() -> Self {
        let dir = TempDir::canonical("surface-show");
        let terminals = PtyManager::new();
        for id in ["one", "two"] {
            std::fs::create_dir(dir.join(id)).unwrap();
            let info = test_terminal(id, RunKind::Claude, ClaudeStatus::Working);
            let project_path = plain(&dir.join(id)).to_str().unwrap().to_string();
            terminals.insert_test_terminal(crate::slices::pty::models::TerminalInfo { project_path, ..info });
        }
        Self { terminals, revealed: Mutex::default(), dir }
    }

    fn file(&self, path: &str) -> PathBuf {
        path.split('/').fold(plain(&self.dir), |dir, name| dir.join(name))
    }

    fn write(&self, path: &str, content: &str) {
        let file = self.file(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, content).unwrap();
    }

    fn git(&self, dir: &str, args: &[&str]) {
        let mut git = crate::slices::git::op_runner::headless_git();
        git.current_dir(self.file(dir)).args(["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false"]);
        let out = git.args(args).output().unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// The folder `dir` as a repository whose `src/a.rs` and `src/b.rs` are committed.
    fn repository_in(&self, dir: &str) {
        self.write(&format!("{dir}/src/a.rs"), "a\n");
        self.write(&format!("{dir}/src/b.rs"), "b\n");
        self.write(&format!("{dir}/.gitignore"), "*.log\n");
        self.git(dir, &["init", "-q", "-b", "main"]);
        self.git(dir, &["add", "."]);
        self.git(dir, &["commit", "-q", "-m", "first"]);
    }

    /// Terminal `one`'s folder as that repository.
    fn repository(&self) {
        self.repository_in("one");
    }

    /// Moves `terminal` to the folder `dir`.
    fn run_in(&self, terminal: &str, dir: &str) {
        let info = self.terminals.get_info(terminal).unwrap();
        let project_path = self.file(dir).to_str().unwrap().to_string();
        self.terminals.insert_test_terminal(crate::slices::pty::models::TerminalInfo { project_path, ..info });
    }

    /// The answer that has the diff view open on `path` in the worktree that is the folder `dir`.
    fn diff_in(&self, dir: &str, path: &str, side: &str, line: Option<u32>) -> Result<Shown, String> {
        let worktree = self.file(dir).to_str().unwrap().to_string();
        let diff = serde_json::json!({ "kind": "diff", "worktree": worktree, "path": path, "side": side, "line": line });
        Ok(serde_json::from_value(diff).unwrap())
    }

    /// The same in terminal `one`'s folder.
    fn diff(&self, path: &str, side: &str, line: Option<u32>) -> Result<Shown, String> {
        self.diff_in("one", path, side, line)
    }

    fn show_line(&self, terminal: &str, path: &str, line: Option<u32>) -> Result<Shown, String> {
        show_file(&self.terminals, terminal, path, line, |path| {
            self.revealed.lock().push(plain(path));
            Ok(())
        })
    }

    fn show(&self, terminal: &str, path: &str) -> Result<Shown, String> {
        self.show_line(terminal, path, None)
    }

    fn revealed(&self) -> Vec<PathBuf> {
        std::mem::take(&mut self.revealed.lock())
    }
}

/// The answer that the file manager shows the file written as `path`, which the link named `line` of.
fn revealed(path: &str, line: Option<u32>) -> Result<Shown, String> {
    Ok(Shown::Revealed { path: path.to_string(), line })
}

#[test]
fn a_file_is_revealed_in_its_own_terminals_folder_and_never_in_anothers() {
    let quay = Quay::new();
    quay.write("one/src/a.rs", "one");
    quay.write("two/src/a.rs", "two");
    quay.write("two/only.rs", "two");

    assert_eq!(quay.show("one", "src/a.rs"), revealed("src/a.rs", None));
    assert_eq!(quay.revealed(), [quay.file("one/src/a.rs")]);
    assert_eq!(quay.show("two", "src/a.rs:12"), revealed("src/a.rs", Some(12)));
    assert_eq!(quay.revealed(), [quay.file("two/src/a.rs")]);

    assert_eq!(quay.show("one", "only.rs"), Err("Not opened: there is no only.rs.".to_string()));
    assert_eq!(quay.show("three", "only.rs"), Err("Not opened: Quay no longer has this terminal.".to_string()));
    assert!(quay.revealed().is_empty());
    // Absolute paths and .. traversal outside the project are refused
    let outside = quay.file("two/only.rs");
    let outside_str = outside.to_str().unwrap();
    assert_eq!(
        quay.show("one", outside_str),
        Err(format!("Not opened: {outside_str} is outside this terminal's project folder."))
    );
    assert_eq!(
        quay.show("one", "../two/only.rs"),
        Err("Not opened: ../two/only.rs is outside this terminal's project folder.".to_string())
    );
    let inside_abs = quay.file("one/src/a.rs");
    let inside_abs_str = inside_abs.to_str().unwrap();
    assert_eq!(
        quay.show("one", inside_abs_str),
        Err(format!("Not opened: {inside_abs_str} is outside this terminal's project folder."))
    );
    assert!(quay.revealed().is_empty());
    assert_eq!(quay.show("one", "src"), revealed("src", None));
    assert_eq!(quay.revealed(), [quay.file("one/src")]);
}

#[test]
fn a_file_with_uncommitted_changes_opens_the_diff_view_at_its_line() {
    let quay = Quay::new();
    quay.repository();

    assert_eq!(quay.show("one", "src/a.rs"), revealed("src/a.rs", None), "nothing has changed");
    quay.write("one/src/a.rs", "changed\n");
    quay.write("one/src/b.rs", "staged\n");
    quay.git("one", &["add", "src/b.rs"]);
    quay.write("one/new/c.rs", "new\n");
    quay.write("one/x.log", "ignored\n");
    quay.revealed();

    assert_eq!(quay.show("one", "src/a.rs"), quay.diff("src/a.rs", "unstaged", None));
    assert_eq!(quay.show("one", "src/a.rs:12"), quay.diff("src/a.rs", "unstaged", Some(12)));
    assert_eq!(quay.show_line("one", "src/a.rs:12", Some(7)), quay.diff("src/a.rs", "unstaged", Some(7)));
    assert_eq!(quay.show("one", "./src/../src/b.rs"), quay.diff("src/b.rs", "staged", None));
    assert_eq!(quay.show("one", "new/c.rs"), quay.diff("new/c.rs", "unstaged", None));
    assert!(quay.revealed().is_empty());

    assert_eq!(quay.show("one", "x.log"), revealed("x.log", None), "git ignores it");
    assert_eq!(quay.show("one", "src"), revealed("src", None), "a folder has no diff");
    let elsewhere = quay.file("one/src/a.rs");
    let elsewhere = elsewhere.to_str().unwrap();
    assert_eq!(
        quay.show("two", elsewhere),
        Err(format!("Not opened: {elsewhere} is outside this terminal's project folder.")),
        "another terminal's worktree is refused"
    );
    assert_eq!(quay.revealed().len(), 2);

    std::fs::remove_file(quay.file("one/src/a.rs")).unwrap();
    assert_eq!(quay.show("one", "src/a.rs"), Err("Not opened: there is no src/a.rs.".to_string()));
}

#[test]
fn diff_lookup_does_not_leave_the_project_even_within_the_same_git_worktree() {
    use crate::slices::git::file_change::file_change;

    let quay = Quay::new();
    quay.repository();
    quay.write("one/top.rs", "new\n");
    let project = quay.file("one/src").canonicalize().unwrap();
    let outside = quay.file("one/top.rs").canonicalize().unwrap();
    assert_eq!(file_change(&project, &outside), None);
}

#[test]
fn a_conflicted_file_is_one_with_uncommitted_changes() {
    let quay = Quay::new();
    quay.repository();
    quay.git("one", &["checkout", "-q", "-b", "other"]);
    quay.write("one/src/a.rs", "theirs\n");
    quay.git("one", &["commit", "-q", "-am", "theirs"]);
    quay.git("one", &["checkout", "-q", "main"]);
    quay.write("one/src/a.rs", "ours\n");
    quay.git("one", &["commit", "-q", "-am", "ours"]);
    let mut merge = crate::slices::git::op_runner::headless_git();
    merge.current_dir(quay.file("one")).args(["-c", "user.name=t", "-c", "user.email=t@t.invalid", "merge", "-q", "other"]);
    assert!(!merge.output().unwrap().status.success(), "the merge conflicts");

    assert_eq!(quay.show("one", "src/a.rs:3"), quay.diff("src/a.rs", "conflicted", Some(3)));
    assert!(quay.revealed().is_empty());
}

#[test]
fn a_changed_file_opens_the_diff_view_under_a_terminal_in_a_subfolder() {
    let quay = Quay::new();
    quay.repository();
    quay.write("one/src/b.rs", "changed\n");
    quay.write("one/top.rs", "new\n");
    quay.run_in("two", "one/src");

    assert_eq!(quay.show("two", "b.rs"), quay.diff("src/b.rs", "unstaged", None));
    assert_eq!(
        quay.show("two", "../top.rs"),
        Err("Not opened: ../top.rs is outside this terminal's project folder.".to_string())
    );
    assert!(quay.revealed().is_empty());
}

#[test]
fn a_path_escaping_to_another_worktree_or_repository_is_refused_without_running_git() {
    let quay = Quay::new();
    quay.repository();
    quay.git("one", &["worktree", "add", "-q", "../linked", "-b", "linked"]);
    quay.write("linked/src/a.rs", "changed\n");
    quay.repository_in("other");
    quay.write("other/src/a.rs", "changed\n");
    // A program git runs where it looks for changes, as any repository can name one
    quay.git("other", &["config", "core.fsmonitor", "echo ran > ran.log; false"]);

    assert_eq!(
        quay.show("one", "../linked/src/a.rs"),
        Err("Not opened: ../linked/src/a.rs is outside this terminal's project folder.".to_string())
    );
    assert_eq!(
        quay.show("one", "../other/src/a.rs"),
        Err("Not opened: ../other/src/a.rs is outside this terminal's project folder.".to_string())
    );
    assert!(quay.revealed().is_empty());
    assert!(!quay.file("other/ran.log").exists(), "git must never run in another repository");
}

#[test]
fn a_path_that_is_not_opened_says_so_and_nothing_is_revealed() {
    let quay = Quay::new();
    for (path, said) in [
        ("//host/share/x", "Not opened: //host/share/x is not a file on this computer, or Quay cannot tell that it is."),
        ("file://host/x", "Not opened: file://host/x is not a file on this computer, or Quay cannot tell that it is."),
        ("", "Not opened: the link names no file."),
        ("a\0b", "Not opened: a b is not a path Quay can open."),
    ] {
        assert_eq!(quay.show("one", path), Err(said.to_string()), "{path:?}");
    }
    let long = "x".repeat(5000);
    let said = quay.show("one", &long).unwrap_err();
    assert!(said.starts_with("Not opened: xxx") && said.chars().count() < 400, "{said}");
    assert!(quay.revealed().is_empty());
}

#[test]
fn what_the_file_manager_would_not_show_is_said() {
    let quay = Quay::new();
    quay.write("one/a", "a");
    let said = show_file(&quay.terminals, "one", "a", None, |_| Err("no window".to_string()));
    assert_eq!(said, Err("Not opened: the file manager could not show a (no window).".to_string()));
}

#[test]
fn a_revealed_file_is_named_as_written_in_plain_text_with_the_line_the_file_manager_cannot_go_to() {
    let quay = Quay::new();
    quay.write("one/a.txt", "a\nb\n");

    assert_eq!(quay.show_line("one", "a.txt", Some(2)), revealed("a.txt", Some(2)));
    assert_eq!(quay.show_line("one", "a.txt:3", Some(2)), revealed("a.txt", Some(2)), "the line given wins");
    assert_eq!(quay.show("one", "./a.txt:2:5"), revealed("./a.txt", Some(2)));

    quay.write("one/a\u{202e}txt.md", "turned");
    assert_eq!(quay.show("one", "a\u{202e}txt.md"), revealed("a txt.md", None), "no character turns the text around it");

    let long = format!("{}a.txt", "./".repeat(150));
    let Ok(Shown::Revealed { path, line: None }) = quay.show("one", &long) else { panic!("not revealed") };
    assert_eq!(path, format!("{}…", "./".repeat(100)), "cut as a refusal cuts it");
    assert_eq!(quay.revealed().len(), 5);
}
