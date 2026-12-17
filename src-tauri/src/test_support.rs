//! Helpers shared by the crate's unit tests.

mod captured_log;
pub mod loopback;
pub mod relay;

pub use captured_log::{keep_errors_logged, CapturedLog};

use std::ffi::OsStr;
use std::ops::Deref;
use std::path::{Path, PathBuf};

/// A variable a Quay terminal adds to its processes' env: the bus wiring every terminal gets and
/// the commit-stamping env an agent terminal gets. Test switches such as `QUAY_UPDATE_FIXTURES`
/// and git's own `GIT_CONFIG_GLOBAL` are not among them.
fn is_quay_terminal_env(name: &str) -> bool {
    use crate::slices::pty::{commit_stamp::KIND_VAR, session::QUAY_ENV_KEYS};
    let numbered = |prefix: &str| {
        name.strip_prefix(prefix).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    };
    name == KIND_VAR
        || QUAY_ENV_KEYS.contains(&name)
        || name == "GIT_CONFIG_COUNT"
        || numbered("GIT_CONFIG_KEY_")
        || numbered("GIT_CONFIG_VALUE_")
}

ctor::declarative::ctor! {
    /// Removes the Quay terminal env from the test binary's process before `main`, while it has
    /// one thread, so every test, and every git it runs, starts clean wherever `cargo test` was
    /// started. From an agent terminal, or an Archon run launched from one, the inherited
    /// stamping env stamped the test repos' commits and the git tests failed.
    ///
    /// # Safety
    ///
    /// `remove_var` is unsound only while another thread reads the env; none exists yet.
    #[ctor(unsafe)]
    fn remove_quay_terminal_env() {
        let names: Vec<_> = std::env::vars_os()
            .map(|(name, _)| name)
            .filter(|name| name.to_str().is_some_and(is_quay_terminal_env))
            .collect();
        for name in names {
            unsafe { std::env::remove_var(name) };
        }
    }
}

/// A fresh folder of its own under the OS temp dir, named `quay-test-<tag>-<uuid>`. Dropping
/// it removes the folder and everything in it, so a test that panics cleans up too. Hold it for
/// as long as the test uses the folder: a `let _ = TempDir::new(..)` drops it at once.
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("quay-test-{tag}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    /// A fresh folder, as `new`, whose path is canonical: what code that canonicalizes the paths
    /// it's given compares against.
    pub fn canonical(tag: &str) -> Self {
        let mut dir = Self::new(tag);
        dir.0 = dir.0.canonicalize().unwrap();
        dir
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Deref for TempDir {
    type Target = Path;

    fn deref(&self) -> &Path {
        &self.0
    }
}

impl AsRef<Path> for TempDir {
    fn as_ref(&self) -> &Path {
        &self.0
    }
}

impl AsRef<OsStr> for TempDir {
    fn as_ref(&self) -> &OsStr {
        self.0.as_os_str()
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dropping_removes_the_folder_and_what_is_in_it() {
        let dir = TempDir::new("drop");
        std::fs::create_dir_all(dir.join("a").join("b")).unwrap();
        std::fs::write(dir.join("a").join("b").join("c.txt"), "c").unwrap();
        let path = dir.to_path_buf();
        assert!(path.is_dir());
        drop(dir);
        assert!(!path.exists());
    }

    #[test]
    fn a_test_that_panics_still_removes_its_folder() {
        let mut path = None;
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let dir = TempDir::new("panic");
            std::fs::write(dir.join("x.txt"), "x").unwrap();
            path = Some(dir.to_path_buf());
            panic!("a failing assert");
        }));
        assert!(result.is_err());
        let path = path.unwrap();
        assert!(!path.exists(), "{} was left behind", path.display());
    }

    #[test]
    fn each_folder_is_new_and_named_for_its_tag() {
        let (a, b) = (TempDir::new("tag"), TempDir::new("tag"));
        assert_ne!(a.path(), b.path());
        assert!(a.starts_with(std::env::temp_dir()));
        assert!(a.file_name().unwrap().to_string_lossy().starts_with("quay-test-tag-"));
    }

    #[test]
    fn the_tests_run_without_the_env_a_quay_terminal_gives_its_processes() {
        let inherited: Vec<String> = std::env::vars_os()
            .filter_map(|(name, _)| name.into_string().ok())
            .filter(|name| is_quay_terminal_env(name))
            .collect();
        assert_eq!(inherited, Vec::<String>::new());
    }

    #[test]
    fn the_quay_terminal_env_is_the_stamping_and_bus_variables_only() {
        for name in ["QUAY_AGENT_KIND", "QUAY_TERMINAL_ID", "QUAY_A2A_TOKEN", "QUAY_MCP_URL", "QUAY_EVENTS_URL"] {
            assert!(is_quay_terminal_env(name), "{name}");
        }
        for name in ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_12"] {
            assert!(is_quay_terminal_env(name), "{name}");
        }
        for name in ["QUAY_UPDATE_FIXTURES", "QUAY_GH_TEST_REPO", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "PATH"] {
            assert!(!is_quay_terminal_env(name), "{name}");
        }
    }

    #[test]
    fn a_canonical_folder_has_its_canonical_path() {
        let dir = TempDir::canonical("canon");
        assert_eq!(dir.path(), dir.canonicalize().unwrap());
    }
}
