//! One long-lived `git cat-file --batch` per repo (#350), so object reads don't pay a process spawn
//! each. A graph session owns its repo's reader and starts it on the first read.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use crate::spawn::{Tied, TiedChild};
use std::process::{ChildStdin, ChildStdout, Stdio};

use super::super::error::GitError;

/// An object as `cat-file --batch` returned it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitObject {
    /// `commit`, `tree`, `blob` or `tag`.
    pub kind: String,
    pub bytes: Vec<u8>,
}

/// A running `git cat-file --batch` for one repo. Dropping it ends the process.
pub struct CatFileBatch {
    child: TiedChild,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

fn other(stderr: impl Into<String>) -> GitError {
    GitError::Other { stderr: stderr.into() }
}

impl CatFileBatch {
    pub fn start(repo: &Path) -> Result<Self, GitError> {
        let mut child = super::super::op_runner::headless_git()
            .arg("-C")
            .arg(repo)
            .args(["--no-optional-locks", "cat-file", "--batch"])
            // Requests go in on stdin, so this one git has a pipe rather than a null stdin.
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn_tied()
            .map_err(|e| other(format!("could not run git cat-file: {e}")))?;
        let stdin = child.stdin.take().ok_or_else(|| other("git cat-file has no stdin"))?;
        let stdout = BufReader::new(child.stdout.take().ok_or_else(|| other("git cat-file has no stdout"))?);
        Ok(Self { child, stdin, stdout })
    }

    /// The object `name` names (an oid or any revision git resolves), or `None` when there is none.
    pub fn read(&mut self, name: &str) -> Result<Option<GitObject>, GitError> {
        // cat-file reads one name per line, so a line break would smuggle in a second request.
        if name.is_empty() || name.contains(['\n', '\r', '\0']) {
            return Err(other(format!("{name:?} is not an object name")));
        }
        writeln!(self.stdin, "{name}")
            .and_then(|()| self.stdin.flush())
            .map_err(|e| other(format!("git cat-file stopped accepting requests: {e}")))?;
        let mut header = String::new();
        if self.stdout.read_line(&mut header).map_err(|e| other(format!("git cat-file: {e}")))? == 0 {
            return Err(other("git cat-file exited"));
        }
        let header = header.trim_end_matches('\n');
        if header.ends_with(" missing") || header.ends_with(" ambiguous") {
            return Ok(None);
        }
        // "<oid> <type> <size>"
        let mut parts = header.rsplitn(3, ' ');
        let size = parts.next().and_then(|s| s.parse::<usize>().ok());
        let kind = parts.next();
        let (Some(size), Some(kind)) = (size, kind) else {
            return Err(other(format!("git cat-file printed {header:?}")));
        };
        let mut bytes = vec![0u8; size];
        let mut newline = [0u8; 1];
        self.stdout
            .read_exact(&mut bytes)
            .and_then(|()| self.stdout.read_exact(&mut newline))
            .map_err(|e| other(format!("git cat-file ended mid-object: {e}")))?;
        Ok(Some(GitObject { kind: kind.to_string(), bytes }))
    }
}

impl Drop for CatFileBatch {
    fn drop(&mut self) {
        self.child.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempDir;

    fn init_repo() -> TempDir {
        let dir = TempDir::new("cat-file");
        let run = |args: &[&str]| {
            let out = crate::spawn::hidden_command("git")
                .arg("-C")
                .arg(&dir)
                .args(args)
                .output()
                .expect("git runs");
            assert!(out.status.success(), "git {args:?} failed: {}", String::from_utf8_lossy(&out.stderr));
        };
        run(&["init", "-q", "-b", "main"]);
        for (k, v) in [
            ("user.name", "Quay Test"),
            ("user.email", "quay@example.invalid"),
            ("core.hooksPath", ".git/no-hooks"),
            ("commit.gpgSign", "false"),
        ] {
            run(&["config", k, v]);
        }
        std::fs::write(dir.join("README.md"), "hello\n").unwrap();
        run(&["add", "-A"]);
        run(&["commit", "-q", "-m", "init"]);
        dir
    }

    #[test]
    fn cat_file_rejects_newline_and_nul_smuggling_without_desyncing() {
        let repo = init_repo();
        let mut batch = CatFileBatch::start(&repo).unwrap();

        for bad in ["", "HEAD\nHEAD", "HEAD\rHEAD", "HEAD\r\nHEAD", "HEAD\0HEAD"] {
            assert!(batch.read(bad).is_err(), "cat-file should reject {bad:?}");
        }

        // Batch stdin/stdout must remain synchronized after rejected inputs.
        let obj = batch.read("HEAD").unwrap().expect("HEAD commit exists");
        assert_eq!(obj.kind, "commit");
        assert!(String::from_utf8_lossy(&obj.bytes).contains("init"));
    }
}
