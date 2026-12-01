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
