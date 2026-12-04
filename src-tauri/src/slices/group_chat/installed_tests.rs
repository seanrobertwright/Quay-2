//! Which seat CLIs the New Group chat dialog can offer: a CLI is installed when its program is on the
//! `PATH` a seat run would search.

use super::*;
use crate::test_support::TempDir;

#[test]
fn a_cli_is_installed_when_its_program_is_in_a_folder_on_the_path() {
    let empty = TempDir::new("gc-path-empty");
    let bin = TempDir::new("gc-path-bin");
    std::fs::write(bin.join(program_file("codex")), b"").unwrap();
    std::fs::create_dir(bin.join(program_file("claude"))).unwrap();
    let path = std::env::join_paths([empty.path(), bin.path()]).unwrap();

    let found: Vec<(&str, bool)> = seat_clis_on(Some(&path)).into_iter().map(|c| (c.id, c.installed)).collect();
    // A folder named like the program is not the program
    assert_eq!(found, [("claude", false), ("codex", true), ("pig", false), ("opencode", false), ("antigravity", false)]);
    assert!(seat_clis_on(None).iter().all(|c| !c.installed));
}

#[test]
fn antigravity_is_off_in_a_project_with_workspace_hooks_or_custom_agents_and_says_why() {
    let off_in = |project: &std::path::Path| -> Vec<(&str, Option<String>)> {
        seat_clis_in(None, Some(project)).into_iter().map(|c| (c.id, c.off_reason)).collect()
    };
    let none = |antigravity: Option<&str>| {
        vec![("claude", None), ("codex", None), ("pig", None), ("opencode", None), ("antigravity", antigravity.map(str::to_string))]
    };

    let bare = TempDir::new("gc-project");
    std::fs::create_dir_all(bare.join(".agents").join("agents")).unwrap();
    assert_eq!(off_in(&bare), none(None), "an empty custom agents folder holds no agent");

    let hooked = TempDir::new("gc-project");
    std::fs::create_dir(hooked.join(".agents")).unwrap();
    std::fs::write(hooked.join(".agents").join("hooks.json"), b"{}").unwrap();
    assert_eq!(off_in(&hooked), none(Some("Project has workspace hooks")));

    let agents = TempDir::new("gc-project");
    std::fs::create_dir_all(agents.join(".agents").join("agents")).unwrap();
    std::fs::write(agents.join(".agents").join("agents").join("reviewer.md"), b"# Reviewer").unwrap();
    assert_eq!(off_in(&agents), none(Some("Project has custom agents")));

    std::fs::write(agents.join(".agents").join("hooks.json"), b"{}").unwrap();
    assert_eq!(off_in(&agents), none(Some("Project has workspace hooks and custom agents")));

    // Antigravity reads the singular `.agent` folder the same way, so it counts too
    let singular = TempDir::new("gc-project");
    std::fs::create_dir_all(singular.join(".agent").join("agents")).unwrap();
    std::fs::write(singular.join(".agent").join("hooks.json"), b"{}").unwrap();
    assert_eq!(off_in(&singular), none(Some("Project has workspace hooks")));
    std::fs::write(singular.join(".agent").join("agents").join("reviewer.md"), b"# Reviewer").unwrap();
    assert_eq!(off_in(&singular), none(Some("Project has workspace hooks and custom agents")));

    // Without a folder nothing is off
    assert!(seat_clis_in(None, None).iter().all(|c| c.off_reason.is_none()));
}

#[test]
fn extra_path_sources_and_home_fallbacks_find_clis_missing_from_process_path() {
    let stale = TempDir::new("gc-path-stale");
    let user_bin = TempDir::new("gc-path-user");
    let home = TempDir::new("gc-home");

    std::fs::write(user_bin.join(program_file("codex")), b"").unwrap();
    let bun_bin = home.join(".bun").join("bin");
    std::fs::create_dir_all(&bun_bin).unwrap();
    std::fs::write(bun_bin.join(program_file("opencode")), b"").unwrap();

    let stale_path = std::env::join_paths([stale.path()]).unwrap();
    let user_path = std::env::join_paths([user_bin.path()]).unwrap();
    let dirs = merge_path_dirs([Some(stale_path.as_os_str()), Some(user_path.as_os_str())]);

    assert_eq!(resolve_program_in(Cli::Codex, &dirs, Some(home.path())), Some(user_bin.join(program_file("codex"))));
    assert_eq!(resolve_program_in(Cli::OpenCode, &dirs, Some(home.path())), Some(bun_bin.join(program_file("opencode"))));
    assert_eq!(resolve_program_in(Cli::Claude, &dirs, Some(home.path())), None);

    // An entry on PATH wins over a home fallback
    std::fs::write(user_bin.join(program_file("opencode")), b"").unwrap();
    assert_eq!(resolve_program_in(Cli::OpenCode, &dirs, Some(home.path())), Some(user_bin.join(program_file("opencode"))));
}

#[cfg(windows)]
#[test]
fn windows_shims_and_npm_pig_binary_are_found_with_exe_preferred_over_cmd() {
    let npm = TempDir::new("gc-npm-shims");
    std::fs::write(npm.join("codex.cmd"), b"@echo off\r\n").unwrap();
    std::fs::write(npm.join("claude.cmd"), b"@echo off\r\n").unwrap();
    std::fs::write(npm.join("claude.exe"), b"").unwrap();

    // PiG's npm shim with its real binary behind it resolves to the real binary
    std::fs::write(npm.join("pig.cmd"), b"@echo off\r\n").unwrap();
    let pig_bin_dir = PIG_NPM_BINARY_DIR.iter().fold(npm.path().to_path_buf(), |d, part| d.join(part));
    std::fs::create_dir_all(&pig_bin_dir).unwrap();
    let pig_real = pig_bin_dir.join("pig.exe");
    std::fs::write(&pig_real, b"").unwrap();

    let dirs = vec![npm.path().to_path_buf()];
    assert_eq!(resolve_program_in(Cli::Codex, &dirs, None), Some(npm.join("codex.cmd")));
    assert_eq!(resolve_program_in(Cli::Claude, &dirs, None), Some(npm.join("claude.exe")));
    assert_eq!(resolve_program_in(Cli::Pig, &dirs, None), Some(pig_real));
}

#[test]
fn merge_path_dirs_skips_empty_entries_and_deduplicates() {
    let a = TempDir::new("gc-dedup-a");
    let b = TempDir::new("gc-dedup-b");
    let first = std::env::join_paths([a.path(), b.path()]).unwrap();
    let second = std::env::join_paths([b.path(), a.path()]).unwrap();

    let dirs = merge_path_dirs([Some(first.as_os_str()), Some(second.as_os_str()), None]);
    assert_eq!(dirs, vec![a.path().to_path_buf(), b.path().to_path_buf()]);
}
