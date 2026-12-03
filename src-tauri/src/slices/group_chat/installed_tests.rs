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
