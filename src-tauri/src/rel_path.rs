//! The text checks on a path relative to a folder that Quay reads or writes inside: git's
//! worktree reads and writes, and the Files section's listing of a project's folder. They check the
//! text only; the folders on the way are each caller's to check on disk.

use std::path::Path;

/// Why a relative path was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelPathError {
    /// Empty, absolute, holding a NUL or a drive colon, or with an empty, `.` or `..` component.
    NotRelative,
    /// Inside the `.git` folder, in any case.
    InGitFolder,
}

/// `path` without a trailing `/`, refused when it is empty, absolute, holds a NUL or a drive
/// colon, or has an empty, `.` or `..` component.
pub fn parse_rel_path(path: &str) -> Result<&str, RelPathError> {
    let trimmed = path.strip_suffix('/').unwrap_or(path);
    let bad = trimmed.is_empty()
        || trimmed.contains('\0')
        || trimmed.starts_with('/')
        || Path::new(trimmed).is_absolute()
        || trimmed.contains(':')
        || trimmed.split(['/', '\\']).any(|part| part == ".." || part == "." || part.is_empty());
    if bad {
        return Err(RelPathError::NotRelative);
    }
    Ok(trimmed)
}

/// As [`parse_rel_path`], also refusing a path whose first component is `.git` in any case.
pub fn parse_target_path(path: &str) -> Result<&str, RelPathError> {
    let path = parse_rel_path(path)?;
    if path.split(['/', '\\']).next().is_some_and(|first| first.eq_ignore_ascii_case(".git")) {
        return Err(RelPathError::InGitFolder);
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_relative_path_passes_without_its_trailing_slash() {
        assert_eq!(parse_target_path("src/lib/"), Ok("src/lib"));
        assert_eq!(parse_target_path(".github/workflows"), Ok(".github/workflows"));
    }

    #[test]
    fn a_path_that_leaves_the_folder_is_not_relative() {
        for bad in ["", "/etc", "C:src", "C:\\", "a/../b", "./a", "a//b", "a\0b"] {
            assert_eq!(parse_target_path(bad), Err(RelPathError::NotRelative), "{bad:?}");
        }
    }

    #[test]
    fn only_the_target_check_refuses_the_git_folder() {
        assert_eq!(parse_rel_path(".GIT/config"), Ok(".GIT/config"));
        assert_eq!(parse_target_path(".GIT/config"), Err(RelPathError::InGitFolder));
        assert_eq!(parse_target_path(".git"), Err(RelPathError::InGitFolder));
    }
}
