//! Whether a project has a GitHub remote, read from git and `gh`'s own config without asking
//! GitHub. `gh` refuses a project that has none with the same exit code and empty stdout as when it
//! is offline, so the shared poll asks here first instead of reading `gh`'s words.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::spawn::{hidden_command, output_within, RunError};

/// How long one local `git` or `ssh` call may take before it is killed.
const LOCAL_TIMEOUT: Duration = Duration::from_secs(5);

const GITHUB: &str = "github.com";

/// Whether `gh` would find a GitHub repository for the folder at `folder`: one that `GH_REPO` names,
/// or a git repository with a remote on a GitHub host `gh` knows. Also true when git or ssh couldn't
/// tell, so that trouble with them alone doesn't stop polling.
pub(super) fn has_github_remote(folder: &str) -> bool {
    has_remote_given(folder, |name| std::env::var(name).ok())
}

/// `has_github_remote` in the environment `var` reads.
fn has_remote_given(folder: &str, var: impl Fn(&str) -> Option<String>) -> bool {
    var("GH_REPO").is_some_and(|repo| !repo.is_empty()) || has_remote_on(folder, &known_hosts(var), ssh_host_name)
}

/// Whether the folder at `folder` has a remote on one of `hosts`, where `resolve` gives the host that
/// an SSH host name stands for. It is asked only when no remote names one of `hosts` itself.
pub(super) fn has_remote_on(folder: &str, hosts: &[String], resolve: impl Fn(&str) -> SshHost) -> bool {
    let mut cmd = hidden_command("git");
    cmd.current_dir(folder).args(["remote", "-v"]);
    let Ok(out) = output_within(&mut cmd, LOCAL_TIMEOUT, None) else { return true };
    if !out.status.success() {
        // git exits with one code outside a repository and in one it refuses to read.
        return Path::new(folder).ancestors().any(|dir| dir.join(".git").exists());
    }
    let known = |host: &str| hosts.iter().any(|h| *h == normalized(host));
    let remotes = remote_hosts(&String::from_utf8_lossy(&out.stdout));
    remotes.iter().any(|r| known(&r.host))
        || remotes.iter().any(|r| {
            r.ssh
                && match resolve(&r.host) {
                    SshHost::Named(host) => known(&host),
                    SshHost::TimedOut => true,
                    SshHost::Unknown => false,
                }
        })
}

/// The host of each remote that `git remote -v` listed, by the URL it fetches from, or by the one it
/// pushes to when the first names no host, as `gh` picks them.
fn remote_hosts(listed: &str) -> Vec<RemoteHost> {
    let urls: Vec<(&str, &str)> = listed.lines().filter_map(|line| line.split_once('\t')).collect();
    let host_by = |name: &str, kind: &str| {
        let mut own = urls.iter().filter(|(n, _)| *n == name);
        own.find_map(|(_, url)| url.split_once(kind)).and_then(|(url, _)| remote_host(url))
    };
    let names: BTreeSet<&str> = urls.iter().map(|(name, _)| *name).collect();
    names.into_iter().filter_map(|name| host_by(name, " (fetch)").or_else(|| host_by(name, " (push)"))).collect()
}

/// The host a remote URL names, and whether SSH connects to it.
struct RemoteHost {
    host: String,
    ssh: bool,
}

/// The host in `url`, written `scheme://[user@]host[:port]/path` or, for SSH, `[user@]host:path`.
/// None for a path on this machine.
fn remote_host(url: &str) -> Option<RemoteHost> {
    let (authority, ssh) = match url.split_once("://") {
        Some((scheme, rest)) => {
            let authority = rest.split('/').next()?;
            let host = authority.rsplit('@').next()?;
            (host.split(':').next()?, scheme.to_ascii_lowercase().contains("ssh"))
        }
        None => {
            let (host, _) = url.split_once(':').filter(|(host, _)| !host.contains(['/', '\\']))?;
            (host.rsplit('@').next()?, true)
        }
    };
    // `C:` is a drive, not a host.
    (authority.len() > 1).then(|| RemoteHost { host: authority.to_string(), ssh })
}

/// `host` in lower case, with a subdomain of github.com, such as ssh.github.com, as github.com.
fn normalized(host: &str) -> String {
    let host = host.to_ascii_lowercase();
    if host.strip_suffix(GITHUB).is_some_and(|sub| sub.ends_with('.')) { GITHUB.to_string() } else { host }
}

/// The GitHub hosts `gh` knows, given the environment `var` reads: github.com, the one in
/// `GH_HOST`, and each one in its hosts.yml, where it keeps its sign-ins. A hosts.yml that can't be
/// read adds none.
fn known_hosts(var: impl Fn(&str) -> Option<String>) -> Vec<String> {
    let config = config_dir(&var).and_then(|dir| std::fs::read_to_string(dir.join("hosts.yml")).ok()).unwrap_or_default();
    let mut hosts = vec![GITHUB.to_string()];
    hosts.extend(var("GH_HOST").filter(|host| !host.is_empty()).map(|host| normalized(&host)));
    hosts.extend(config.lines().filter_map(top_level_key).map(normalized));
    hosts
}

/// The key in a line of YAML that starts a top-level entry. hosts.yml is a map from each host to its
/// sign-in, so these are its hosts, and no YAML parser is needed to find them.
fn top_level_key(line: &str) -> Option<&str> {
    if line.starts_with([' ', '\t', '#']) {
        return None;
    }
    let key = line.split_once(": ").map(|(key, _)| key).or_else(|| line.trim_end().strip_suffix(':'))?;
    Some(key.trim_matches(['"', '\'']))
}

/// The folder `gh` keeps its config in, looked for in `gh`'s own order.
fn config_dir(var: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    let set = |name: &str| var(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    set("GH_CONFIG_DIR")
        .or_else(|| set("XDG_CONFIG_HOME").map(|dir| dir.join("gh")))
        .or_else(|| set("AppData").filter(|_| cfg!(windows)).map(|dir| dir.join("GitHub CLI")))
        .or_else(|| set(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|dir| dir.join(".config").join("gh")))
}

/// What `ssh -G` said about a host name.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum SshHost {
    /// The host SSH connects to.
    Named(String),
    /// ssh didn't answer in time.
    TimedOut,
    /// ssh isn't installed or refused, or the name is no host name. `gh` can't resolve it either then.
    Unknown,
}

/// The host that SSH connects to for `host`, which may be an alias in the operator's SSH config, as
/// `gh` finds it: `ssh -G` prints the config and connects to nothing.
fn ssh_host_name(host: &str) -> SshHost {
    let plain = host.starts_with(|c: char| c.is_ascii_alphanumeric()) && host.chars().all(|c| c.is_ascii_alphanumeric() || "-._".contains(c));
    if !plain {
        return SshHost::Unknown;
    }
    let mut cmd = hidden_command("ssh");
    cmd.args(["-G", host]);
    match output_within(&mut cmd, LOCAL_TIMEOUT, None) {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout)
            .lines()
            .find_map(|line| line.strip_prefix("hostname "))
            .map_or(SshHost::Unknown, |name| SshHost::Named(name.trim().to_string())),
        Err(RunError::TimedOut) => SshHost::TimedOut,
        _ => SshHost::Unknown,
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::spawn::Tied;
    use crate::test_support::TempDir;

    fn git(folder: &TempDir, args: &[&str]) {
        let out = hidden_command("git").current_dir(folder.path()).args(args).output_tied().expect("git runs");
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// SSH's answer for a host that is no alias.
    pub(in crate::slices::github) fn no_alias(host: &str) -> SshHost {
        SshHost::Named(host.to_string())
    }

    /// A git repository with a remote for each of `urls`.
    pub(in crate::slices::github) fn repo_with_remotes(urls: &[&str]) -> TempDir {
        let repo = TempDir::new("github-remote");
        git(&repo, &["init", "-q"]);
        for (i, url) in urls.iter().enumerate() {
            git(&repo, &["remote", "add", &format!("r{i}"), url]);
        }
        repo
    }

    fn path(folder: &TempDir) -> &str {
        folder.path().to_str().unwrap()
    }

    fn hosts(names: &[&str]) -> Vec<String> {
        names.iter().map(|n| n.to_string()).collect()
    }

    fn on_github(urls: &[&str]) -> bool {
        has_remote_on(path(&repo_with_remotes(urls)), &hosts(&["github.com", "ghe.example.com"]), no_alias)
    }

    #[test]
    fn a_folder_with_no_repository_or_no_remote_has_no_github_remote() {
        // git looks for a repository in the folders above too, and the temp folder has none.
        let plain = TempDir::new("github-remote");
        assert!(!has_remote_on(path(&plain), &hosts(&["github.com"]), no_alias));
        assert!(!on_github(&[]));
    }

    #[test]
    fn a_remote_on_a_known_host_counts_however_its_url_is_written() {
        for url in [
            "https://github.com/o/r.git",
            "https://someone@GitHub.com/o/r",
            "git@github.com:o/r.git",
            "github.com:o/r.git",
            "ssh://git@github.com/o/r.git",
            "ssh://git@ssh.github.com:443/o/r.git",
            "https://GHE.example.com:8443/o/r",
            "git@ghe.example.com:o/r.git",
            "ssh://git@ghe.example.com:2222/o/r.git",
        ] {
            assert!(on_github(&[url]), "{url}");
        }
    }

    #[test]
    fn a_remote_anywhere_else_does_not_count() {
        for url in [
            "https://gitlab.com/o/r.git",
            "git@gitlab.com:o/r.git",
            "ssh://git@gitlab.com/o/r.git",
            "https://notgithub.com/o/r",
            "https://github.com.example.net/o/r",
            "https://gitlab.com/github.com/r",
            "https://github.com@gitlab.com/o/r",
            "C:/repos/github.com/r.git",
            "/srv/git/github.com:o/r.git",
            "file:///srv/github.com/r.git",
            "../github.com",
        ] {
            assert!(!on_github(&[url]), "{url}");
        }
    }

    #[test]
    fn one_github_remote_among_others_is_enough() {
        assert!(on_github(&["https://gitlab.com/o/r.git", "git@github.com:o/r.git"]));
    }

    #[test]
    fn a_remote_goes_by_the_url_it_fetches_from_as_it_does_for_gh() {
        let repo = repo_with_remotes(&["https://gitlab.com/o/r.git"]);
        git(&repo, &["remote", "set-url", "--push", "r0", "https://github.com/o/r.git"]);
        assert!(!has_remote_on(path(&repo), &hosts(&["github.com"]), no_alias));
        git(&repo, &["remote", "set-url", "r0", "/srv/mirror.git"]);
        assert!(has_remote_on(path(&repo), &hosts(&["github.com"]), no_alias), "a fetch from this machine leaves the push URL");
    }

    #[test]
    fn a_repository_git_refuses_to_read_counts_as_having_one() {
        let repo = repo_with_remotes(&["https://github.com/o/r.git"]);
        std::fs::write(repo.path().join(".git").join("config"), "[remote").unwrap();
        assert!(has_remote_on(path(&repo), &hosts(&["github.com"]), no_alias));
        let inside = repo.path().join("src");
        std::fs::create_dir(&inside).unwrap();
        assert!(has_remote_on(inside.to_str().unwrap(), &hosts(&["github.com"]), no_alias));
    }

    #[test]
    fn an_ssh_host_that_could_not_be_looked_up_in_time_counts_as_github() {
        let repo = repo_with_remotes(&["git@github-work:o/r.git"]);
        assert!(has_remote_on(path(&repo), &hosts(&["github.com"]), |_| SshHost::TimedOut));
    }

    #[test]
    fn gh_repo_names_a_repository_without_any_remote() {
        let repo = repo_with_remotes(&[]);
        let with = |value: &'static str| has_remote_given(path(&repo), |name| (name == "GH_REPO").then(|| value.to_string()));
        assert!(with("o/r"));
        assert!(!with(""));
    }

    #[test]
    fn a_url_git_rewrites_counts_as_what_it_is_rewritten_to() {
        let repo = repo_with_remotes(&["work:o/r"]);
        git(&repo, &["config", "url.https://github.com/.insteadOf", "work:"]);
        assert!(has_remote_on(path(&repo), &hosts(&["github.com"]), no_alias));
    }

    #[test]
    fn an_ssh_alias_counts_as_the_host_it_stands_for() {
        let resolve = |host: &str| SshHost::Named(if host == "github-work" { "GitHub.com" } else { host }.to_string());
        let has = |url: &str| has_remote_on(path(&repo_with_remotes(&[url])), &hosts(&["github.com"]), resolve);
        assert!(has("git@github-work:o/r.git"));
        assert!(has("ssh://git@github-work/o/r.git"));
        assert!(!has("git@gitlab-work:o/r.git"));
        assert!(!has("https://github-work/o/r.git"), "an alias is only SSH's");
    }

    #[test]
    fn ssh_is_asked_about_plain_host_names_only() {
        assert_eq!(ssh_host_name("-oProxyCommand=calc"), SshHost::Unknown);
        assert_eq!(ssh_host_name("a b"), SshHost::Unknown);
        assert_eq!(ssh_host_name(""), SshHost::Unknown);
    }

    #[test]
    fn a_folder_git_cannot_start_in_counts_as_having_one() {
        let gone = TempDir::new("github-remote").path().join("gone");
        assert!(has_remote_on(gone.to_str().unwrap(), &hosts(&["github.com"]), no_alias));
    }

    /// The hosts known with `config` as `gh`'s hosts.yml, or with none when it is None.
    fn hosts_with(config: Option<&[u8]>, gh_host: Option<&str>) -> Vec<String> {
        let dir = TempDir::new("gh-config");
        if let Some(config) = config {
            std::fs::write(dir.path().join("hosts.yml"), config).unwrap();
        }
        known_hosts(|name| match name {
            "GH_CONFIG_DIR" => Some(path(&dir).to_string()),
            "GH_HOST" => gh_host.map(str::to_string),
            _ => None,
        })
    }

    #[test]
    fn the_known_hosts_are_github_com_gh_host_and_those_gh_is_signed_in_to() {
        let config = b"# gh\ngithub.com:\n    users:\n        ann:\n    git_protocol: https\n\"GHE.example.com\": # work\n    user: ann\r\nother.example.com:\r\n    user: bob\r\n";
        assert_eq!(
            hosts_with(Some(config), Some("Env.example.com")),
            ["github.com", "env.example.com", "github.com", "ghe.example.com", "other.example.com"]
        );
    }

    #[test]
    fn a_hosts_file_that_cannot_be_read_leaves_github_com_and_gh_host() {
        assert_eq!(hosts_with(None, Some("ghe.example.com")), ["github.com", "ghe.example.com"]);
        assert_eq!(hosts_with(Some(b"\xff\xfe\x00"), None), ["github.com"]);
        assert_eq!(hosts_with(Some(b"{}\n"), Some("")), ["github.com"]);
    }

    #[test]
    fn gh_s_config_folder_is_looked_for_where_gh_does() {
        let dir = |vars: &[(&str, &str)]| config_dir(|name| vars.iter().find(|(n, _)| *n == name).map(|(_, v)| v.to_string()));
        assert_eq!(dir(&[("GH_CONFIG_DIR", "/a"), ("XDG_CONFIG_HOME", "/b")]), Some(PathBuf::from("/a")));
        assert_eq!(dir(&[("GH_CONFIG_DIR", ""), ("XDG_CONFIG_HOME", "/b"), ("HOME", "/h")]), Some(PathBuf::from("/b").join("gh")));
        assert_eq!(dir(&[]), None);
        if cfg!(windows) {
            assert_eq!(dir(&[("AppData", "C:/r"), ("HOME", "C:/h")]), Some(PathBuf::from("C:/r").join("GitHub CLI")));
        } else {
            assert_eq!(dir(&[("AppData", "/r"), ("HOME", "/h")]), Some(PathBuf::from("/h").join(".config").join("gh")));
        }
    }
}
