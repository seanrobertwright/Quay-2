from pathlib import Path
import subprocess

root = Path('E:/Projects/Quay2/.wt/ticket-1196')
p = root / 'src-tauri/src/slices/machina/git.rs'
s = p.read_text()
base = subprocess.check_output(['git', 'show', 'c83b98f:src-tauri/src/slices/machina/git.rs'], cwd=root, text=True)
start = s.index('pub fn path_key(')
end = s.index('pub fn repo_root(', start)
base_start = base.index('pub fn path_key(')
base_end = base.index('pub fn repo_root(', base_start)
s = s[:start] + base[base_start:base_end] + s[end:]
start = s.index('/// Resolves a repository directory or linked git worktree')
end = s.index('/// Current branch name', start)
s = s[:start] + '''/// The canonical shared Git directory identifies a repository across all its worktrees,
/// including repositories with a separate Git directory or no primary checkout.
fn repository_directory(path: &Path) -> Result<PathBuf, String> {
    if !path.is_dir() {
        return Err("Repository path is not an accessible directory".to_string());
    }
    let timeout = std::time::Duration::from_secs(10);
    let mut cmd = git_cmd(path);
    cmd.args(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    let out = crate::spawn::output_within(&mut cmd, timeout, None).map_err(|e| match e {
        crate::spawn::RunError::Start(e) => format!("Cannot run Git repository lookup: {e}"),
        crate::spawn::RunError::TimedOut => "Git repository lookup timed out after 10 seconds".to_string(),
        crate::spawn::RunError::Wait(e) => format!("Cannot finish Git repository lookup: {e}"),
    })?;
    if !out.status.success() {
        return Err("Cannot verify Git repository".to_string());
    }
    // Canonical paths resolve aliases without conflating case-distinct directories.
    // Keep lookup errors free of paths: a refused read must not reveal another repository.
    native_path(&String::from_utf8_lossy(&out.stdout))
        .canonicalize()
        .map_err(|e| format!("Cannot resolve Git repository directory: {e}"))
}

pub fn same_repository(left: &Path, right: &Path) -> Result<bool, String> {
    Ok(repository_directory(left)? == repository_directory(right)?)
}

''' + s[end:]
p.write_text(s)

p = root / 'src-tauri/src/slices/machina/supervisor.rs'
s = p.read_text()
start = s.index('    /// Whether `wo` belongs to `caller_project_path`')
end = s.index('    #[cfg(test)]\n    pub fn set_test_author_terminal', start)
s = s[:start] + s[end:]
s = s.replace('''        if !Self::work_order_matches_caller(&wo, caller_project_path) {''', '''        if !git::same_repository(
            Path::new(caller_project_path.trim()),
            Path::new(&wo.repo_path),
        )? {''')
p.write_text(s)

p = root / 'src-tauri/src/slices/orchestrator/mcp.rs'
s = p.read_text()
start = s.index('                                let caller_repo = crate::slices::machina::git::main_repo_root(')
end = s.index('                                mgr.submit_work_order(req, Some(submitted_by))', start)
s = s[:start] + '''                                if !crate::slices::machina::git::same_repository(
                                    std::path::Path::new(&caller_project),
                                    std::path::Path::new(req.project_path.trim()),
                                )? {
                                    return Err("Refused: project_path must match this terminal's repository.".to_string());
                                }
''' + s[end:]
p.write_text(s)
