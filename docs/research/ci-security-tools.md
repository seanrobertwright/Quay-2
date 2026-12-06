# CI security tools: action pins and dependency CVEs

Research for issue #1149, a child of map #1145 (security hardening from the
2026-12-06 audit). Question: which tools keep GitHub Actions SHA pins and
dependency CVEs in check for a pnpm 12 + Cargo + GitHub Actions repo, and
what each costs to run.

Checked on 2026-12-06 against primary sources only: GitHub Docs and the
GitHub Changelog, pnpm docs and release notes, and each tool's own repository
and docs. Release versions and dates come from the GitHub releases API on the
same day. Section "Not confirmed" lists what the sources did not settle.

## Repo facts this rests on

Read from `origin/master` on 2026-12-06:

- Every `uses:` in `.github/workflows/` names a tag or branch (`@v4`, `@v1`,
  `@v0`, `@stable`). None is pinned to a SHA.
- There is no `.github/dependabot.yml`.
- CI installs pnpm 12 through `pnpm/action-setup` with `version: 12`.
  `package.json` has no `packageManager` or `devEngines` field, and
  `pnpm-lock.yaml` is a single YAML document.
- `pnpm-workspace.yaml` sets `allowBuilds` (esbuild only) and
  `minimumReleaseAgeExclude` for the `@a2ui/*` packages. It relies on the
  built-in `minimumReleaseAge` default rather than setting it.
- There is no root `Cargo.toml`. `src-tauri`, each sidecar under
  `src-tauri/sidecars/`, and `tools/record-replay` each carry their own
  `Cargo.lock`.

## Cost baseline

Standard GitHub-hosted runners are free in public repositories and for
Dependabot; larger runners are billed even for public repositories
([Actions billing][gh-billing]). Every tool below is free to run on this
public repo. The only licence condition found is on `gitleaks-action` (see
its section), and it does not bite a personal account.

## Dependabot

### github-actions ecosystem and SHA pins

- Dependabot updates actions referenced by tag or by commit, and "updates the
  version documentation of GitHub Actions when the comment is on the same
  line", for example `actions/checkout@<commit> # v6.0.0`
  ([supported ecosystems][gh-ecosystems]).
- A commit that is not associated with any tag is updated to the latest
  commit. Local actions and local reusable workflows are ignored.
- Set `directory: "/"` to cover `.github/workflows`
  ([keeping actions up to date][gh-actions-dependabot]).
- Since workflow lockfiles went GA on 2026-10-28, Dependabot also regenerates
  the matching `.github/workflows/actions.lock` entry in the same PR for a
  workflow onboarded to a lockfile ([lockfiles GA][gh-lockfile-ga]).

### npm ecosystem with a pnpm lockfile

- pnpm uses `package-ecosystem: "npm"`. Supported pnpm majors are v7 to v12
  for both version and security updates ([supported ecosystems][gh-ecosystems]).
- Caveat from the same page: when pnpm writes `pnpm-lock.yaml` as two YAML
  documents, which "is the default format for pnpm 12 projects that pin a
  pnpm version", the dependency graph does not see the dependencies.
  Version updates still work, but Dependabot alerts and security updates are
  not created for them, and existing alerts may close.
- This repo does not pin pnpm in `package.json`, so its lockfile is one
  document today. Adding a `packageManager` or `devEngines.packageManager`
  pin would trigger the caveat. The tracking issue
  dependabot/dependabot-core#15904 is closed (last updated 2026-11-27), but
  the GitHub Docs page still states the limitation; see "Not confirmed".

### cargo ecosystem

- `package-ecosystem: "cargo"`, Cargo v1, version and security updates
  ([supported ecosystems][gh-ecosystems]).
- The `directories` key takes several paths and globs, which fits this repo's
  separate `Cargo.lock` files ([options reference][gh-options]).

### Grouping

- `groups` takes `patterns`, `exclude-patterns`, `dependency-type`,
  `update-types` and `group-by: dependency-name`.
- `applies-to: security-updates` groups security PRs; undefined means
  version updates only ([options reference][gh-options]).
- `multi-ecosystem-groups` puts several ecosystems on one schedule and PR.
- `open-pull-requests-limit` defaults to 5 for version updates. Security
  updates have a separate fixed limit of 10.

### Cooldown

- Since 2026-07-14 Dependabot waits until a release is at least three days
  old before opening a version update, with no config needed. Security
  updates are not delayed ([default cooldown][gh-cooldown]).
- The `cooldown` key overrides it: `default-days`, `semver-major-days`,
  `semver-minor-days`, `semver-patch-days`, `include`, `exclude` (up to 150
  entries each, `*` wildcards) ([options reference][gh-options]).
- The semver-specific keys work for npm and Cargo. For `github-actions` only
  `default-days` applies.
- "The `cooldown` option is only available for version updates, not
  security updates."

## GitHub's SHA-pinning policy

- Announced 2025-08-15: the allowed-actions policy gained a checkbox to
  require SHA pinning, and "any workflow that attempts to use an action that
  isn't pinned will fail". The same change added `!` entries to block an
  action or version; the blocklist is evaluated last
  ([changelog][gh-pin-policy]).
- Where: repository Settings, Actions, General, under "Actions permissions",
  as "Require actions to be pinned to a full-length commit SHA". The checkbox
  sits under each allowed-actions choice unless Actions is disabled. The
  same policy exists at organization and enterprise level
  ([repo Actions settings][gh-repo-actions]).
- What it blocks: actions referenced by tag or branch. Reusable workflows can
  still be referenced by tag. A workflow onboarded to
  `.github/workflows/actions.lock` satisfies the policy without SHAs in the
  workflow file ([workflow execution][gh-execution]).
- Related (2026-10-28 GA): a separate "Require lockfile" policy blocks
  targeted workflows not onboarded to the lockfile. Lockfiles cover only
  step-level `uses:`, not job-level reusable workflow calls
  ([workflow execution][gh-execution]). They are generated with the
  `gh actions-lock` CLI extension and are on Free plans
  ([lockfiles GA][gh-lockfile-ga]).

## Pinning helpers and workflow linters

### pinact (v5.0.2, 2026-10-25, MIT)

- Rewrites `uses:` for actions and reusable workflows to a full SHA with the
  version as a trailing comment. `--update` moves to newer versions, honours
  a minimum release age, and `--verify-comment` checks a comment names the
  version its SHA really is ([pinact][pinact]).
- `pinact run --check` (or `--fix=false`) fails CI without editing files.
- Offline: `--no-api` with `--fix=false` does only the 40-character SHA
  check, and reports a bare SHA with no version comment as an error
  ([pinact check docs][pinact-check]). Pinning, updating and comment checks
  call the GitHub API and want a token for rate limits.
- When `.github/workflows/actions.lock` exists, pinact leaves locked actions
  to the lockfile, pins the rest (including reusable workflows), and reports
  actions missing from the lockfile.
- A CI wrapper exists: `suzuki-shunsuke/pinact-action` (v3.1.0, 2026-11-02).

### zizmor (v1.33.1, 2026-11-22, MIT)

- Static analyser for workflows and Dependabot config, with dozens of audits
  ([zizmor audits][zizmor-audits]). Pin-related ones:
  - `unpinned-uses` (offline): by default every `uses:` must be hash-pinned,
    `actions/*` included since v1.20.0. Per-pattern `hash-pin` or `ref-pin`
    policies go in `zizmor.yml`.
  - `ref-version-mismatch` (offline): the version comment on a hash pin does
    not match the commit.
  - `impostor-commit`, `ref-confusion`, `known-vulnerable-actions` and
    `stale-action-refs` (pedantic) need the network.
  - `dependabot-cooldown` (offline) flags a missing or short `cooldown`.
    zizmor recommends seven days.
- It also covers `template-injection`, `excessive-permissions`,
  `artipacked` (persisted checkout credentials), `dangerous-triggers`,
  `cache-poisoning` and `secrets-inherit`, all offline.
- Offline by default: with no `GH_TOKEN`/`GITHUB_TOKEN` it runs offline;
  with a token it adds online audits; `--offline` forces offline
  ([zizmor usage][zizmor-usage]).
- Exit codes 11 to 14 mean findings by severity. `--format=sarif` feeds code
  scanning. Ignores go inline as `# zizmor: ignore[rule]` or in
  `zizmor.yml`.
- CI wrapper: `zizmorcore/zizmor-action` (v0.9.2, 2026-11-24; v0.10.0-rc1 is
  a pre-release).

### ratchet (v0.12.0, 2026-07-18, Apache-2.0)

- `pin`, `unpin`, `update`, `upgrade` and `lint` for workflow refs and
  container images. The original constraint lives in a comment such as
  `# ratchet:actions/checkout@v7`; `# ratchet:exclude` skips a line
  ([ratchet][ratchet]).
- `ratchet lint` exits non-zero on unpinned refs and, per its help text,
  "does not communicate with upstream APIs or services", so it runs offline.
- It ships as a container for CI use. Releases are sparse: v0.12.0 came about
  a year after v0.11.4 (2025-06-27).

## cargo audit vs cargo deny

### cargo audit (cargo-audit v0.23.0, 2026-11-10)

- Checks `Cargo.lock` against the RustSec advisory database
  ([cargo-audit][cargo-audit]). `cargo audit bin` checks built binaries
  (fully accurate only with `cargo auditable`). `cargo audit fix` is
  experimental and behind a feature flag.
- Config: `.cargo/audit.toml` in the project or `~/.cargo/audit.toml`, with
  `[advisories] ignore`, `informational_warnings`, `severity_threshold`, and
  `[output] deny = ["unmaintained"]` to make warnings fatal
  ([audit.toml example][cargo-audit-toml]).
- CI: `rustsec/audit-check` fails the check on advisories (informational
  ones do not count). On a `schedule` trigger it opens issues
  ([audit-check][audit-check]). Its last release is v2.0.0 (2024-09-23).

### cargo deny (cargo-deny 0.22.3, 2026-12-03)

- Four checks: `advisories` (vulnerabilities, unmaintained, yanked),
  `bans` (banned or duplicate crates), `licenses` and `sources`
  ([cargo-deny checks][deny-checks]).
- Config in `deny.toml`. In `[advisories]`, vulnerabilities always error;
  `unmaintained` and `unsound` default to `workspace` (direct deps only);
  `yanked` defaults to `warn`; `ignore` entries take an `id` or `crate`, a
  `reason` and an `expiry` ([advisories config][deny-advisories]).
- Offline: `--offline` or `check --disable-fetch` skips the database fetch,
  and `maximum-db-staleness` (default 90 days) then guards against a stale
  copy.
- CI: `EmbarkStudios/cargo-deny-action` (v2.1.5) is a Docker action, so it
  runs on Linux runners. Its README runs `advisories` in a separate matrix
  leg with `continue-on-error` so a new advisory does not break unrelated
  PRs ([cargo-deny-action][deny-action]).

### Which one

Both read the same RustSec database. cargo deny adds licence, source and
duplicate checks and expiring ignores in one config. cargo audit is the
lighter tool and adds binary auditing. Either needs one run per `Cargo.lock`
here, because there is no root workspace; cargo-deny-action takes a
`manifest-path` input for that.

## pnpm 12: audit and supply-chain settings

Latest release on 2026-12-06 is pnpm v12.26.0 (2026-12-02).

### pnpm audit

- Since v11.0.0 (2026-04-28) it calls the registry's
  `/-/npm/v1/security/advisories/bulk` endpoint; filtering is by GHSA, not
  CVE ([pnpm v11.0.0 notes][pnpm-v11]).
- `--audit-level` (default `low`), `--prod`/`--dev`, `--json`,
  `--ignore-registry-errors`, `--fix` (adds overrides) or `--fix=update`
  (updates the lockfile), `--ignore <GHSA>`, `--ignore-unfixable`
  ([pnpm audit][pnpm-audit]).
- Exits 1 when an advisory at or above the level remains after ignores.
- Config: `audit.level`, `audit.ignore` (GHSA list), `audit.ignorePrune`
  (added v12.0.0). `auditConfig.ignoreGhsas` and `auditLevel` are deprecated
  but read; `auditConfig.ignoreCves` is no longer recognised.

### Supply-chain settings

From [dependency resolution][pnpm-resolution] and [build][pnpm-build]
settings, with versions from the release notes:

- `minimumReleaseAge`: minutes a version must be published before pnpm
  installs it. Default `1440` (one day) since v11.0.0. The built-in default
  is non-strict (`minimumReleaseAgeStrict` is true only when the setting is
  set explicitly). `minimumReleaseAgeExclude` exempts packages by name.
- `trustPolicy`: `off` (default) or `no-downgrade`, which fails install when
  a package's trust evidence dropped versus earlier releases (for example,
  trusted publisher before, no provenance now). Added in v10.21.0
  (2025-11-09). `trustPolicyExclude` and `trustPolicyIgnoreAfter` tune it.
- `allowBuilds`: a map of package matchers to `true`/`false` for lifecycle
  scripts. It replaced `onlyBuiltDependencies`, `neverBuiltDependencies`,
  `ignoredBuiltDependencies` and related settings in v11.0.0. Unlisted
  packages do not build, and with `strictDepBuilds` (default `true` since
  v11) install fails with `ERR_PNPM_IGNORED_BUILDS`.
- `blockExoticSubdeps`: default `true` since v11; only direct dependencies
  may use exotic sources such as git or tarball URLs.
- pnpm v12.0.0 (2026-08-26) rejects unrecognised keys in
  `pnpm-workspace.yaml` when the project pins a pnpm version, so a misspelt
  `minimumReleaseAge` no longer fails silently ([pnpm v12.0.0][pnpm-v12]).

## gitleaks

### gitleaks-action (v3.0.0, 2026-05-30)

- Since v2.0.0 the action is under a proprietary "Gitleaks-Action End-User
  License Agreement", not MIT; versions before v2 stay MIT
  ([gitleaks-action][gitleaks-action], [EULA][gitleaks-eula]).
- A licence key (`GITLEAKS_LICENSE`) is "required for organizations, not
  required for user accounts". A personal public repo needs no key. The EULA
  bars using it as part of a product or service with similar function.
- It uses `GITHUB_TOKEN` to comment on PRs; comments, SARIF artifact upload
  and job summary are on by default.

### Plain CLI

- gitleaks itself is MIT (v8.30.1, 2026-03-21). `gitleaks git` scans history
  through `git log -p` (narrow it with `--log-opts`), exits 1 on leaks
  (`--exit-code` changes that), supports `--redact`, SARIF output,
  `.gitleaksignore`, a `--baseline-path` report and `gitleaks:allow` inline
  comments ([gitleaks][gitleaks]).
- It ships as release binaries, Docker images and a pre-commit hook, so a
  workflow can download a pinned binary, check its hash and run it with no
  licence question.
- agentsec's `secret-scan` component does this: a version- and
  sha256-pinned gitleaks binary, shipped non-blocking (`--exit-code 0`)
  until the first clean run (`agentsec ci show secret-scan`, agentsec 0.24.0).

## agentsec in CI

Sources: the `agentsec-ci` and `agentsec-triage` skills of the agentsec
Claude Code plugin, `agentsec ci show self-audit` and `agentsec audit --help`
from agentsec 0.24.0, and `action.yml` in
[Zard-Lab/ai-agent-security][agentsec] (Apache-2.0; v0.24.0 released
2026-12-04).

- `agentsec ci add self-audit .` writes
  `.github/workflows/agentsec-audit.yml`, which calls agentsec's own action
  pinned to the commit SHA of the installed release, looked up with
  `git ls-remote`. It runs on `pull_request` with `contents: read`.
- What it gates on: one `agentsec audit` pass (the dependency-free static
  guards plus any installed static scanners; `scanners: deterministic` by
  default). The job fails when a finding meets `fail-on`, default `high`.
  `mode: advisory` reports without failing, but a scan that did not complete
  fails in both modes.
- Output: job summary (top findings, default 50), PR annotations (default
  10), a SARIF artifact, and optional code-scanning upload, which needs
  `security-events: write`.
- `allow-repo-code` defaults to `false`; `true` would run the PR author's
  eslint config in the job.
- Waivers: `agentsec triage ... --write-exception
  .security/agentsec-exceptions.json` records expiring waivers (each with a
  `review_by` date) per finding fingerprint. Verdicts go in
  `.security/agentsec-triage.json`. When a waiver lapses the finding returns.
- Catch: the CLI's default exception registry is `./agentsec-exceptions.json`
  at the repo root, and the action's `baseline` input is empty by default.
  A CI gate only honours waivers kept in `.security/` if the workflow sets
  `baseline: .security/agentsec-exceptions.json`.
- `--with-baseline` instead records a findings snapshot (`baseline-snapshot`
  input) so only new findings fail the gate.

## Environments with required reviewers

- On GitHub Free, environments can be configured only for public
  repositories; private repos need Pro (personal) or Team (org). A personal
  account's public repo qualifies ([managing environments][gh-envs]).
- Protection rules: required reviewers (up to 6 people or teams; one
  approval is enough), optional "prevent self-review", wait timer,
  deployment branch and tag patterns, and custom rules from GitHub Apps.
  Admins can bypass unless that is turned off.
- What they protect: environment secrets "are only available to workflow
  jobs that use the environment", and a job gets them only after the rules
  pass. A release job that uses the signing secrets through an environment
  pauses until a reviewer approves, and branch or tag rules stop other refs
  from reaching those secrets.
- If the repo ever goes private on Free, the rules and environment secrets
  are ignored until it is public again.
- For one operator: you are the only possible reviewer, so leave "prevent
  self-review" off, or you cannot approve your own release run. The approval
  then guards against a run started by something other than you (a stolen
  token, a compromised workflow), not against your own mistake.

## Fit for this repo

For a single-operator public repo, all free:

1. Dependabot with `github-actions`, `npm` and `cargo` entries, grouped
   version updates and an explicit `cooldown` (the three-day default already
   applies). Keep the lockfile single-document while the alert caveat stands.
2. Pin every action to a SHA with a version comment (pinact, once), then
   turn on the repo's SHA-pinning policy so an unpinned `uses:` fails. Either
   adopt `actions.lock` or keep SHA pins; both satisfy the policy.
3. zizmor offline in CI as the workflow linter. It covers pin checks,
   comment mismatch, cooldown and the injection and permission audits, so
   pinact or ratchet need not also run in CI.
4. `cargo deny check` per `Cargo.lock`, with the advisories leg
   non-blocking or scheduled; or `cargo audit` if licence and source checks
   are not wanted.
5. `pnpm audit --prod --audit-level high` in CI. Consider
   `trustPolicy: no-downgrade` and an explicit `minimumReleaseAge`.
6. gitleaks as the plain pinned CLI (or agentsec's `secret-scan`), not the
   EULA action.
7. agentsec `self-audit`, with `baseline` pointed at
   `.security/agentsec-exceptions.json`.
8. A `release` environment with yourself as required reviewer and a tag
   pattern, holding the updater signing secrets.

## Not confirmed

- Whether Dependabot alerts now read pnpm 12's two-document lockfile.
  dependabot/dependabot-core#15904 is closed, but GitHub's supported
  ecosystems page still says alerts are not created for it.
- Whether the July 2026 default cooldown applies to the `github-actions`
  ecosystem. The changelog says "all supported ecosystems" without naming it.
- Whether the SHA-pinning policy checks actions nested inside composite
  actions. No GitHub page found says either way.
- Whether Dependabot rewrites ratchet's `# ratchet:owner/repo@vX` comment
  format; its docs only describe same-line version comments.
- cargo-deny's advisories config page lists `unsound` both as a removed field
  and as a live option defaulting to `workspace`; the default config on the
  same page uses it, so this note treats it as live.

[gh-billing]: https://docs.github.com/en/billing/concepts/product-billing/github-actions
[gh-ecosystems]: https://docs.github.com/en/code-security/dependabot/ecosystems-supported-by-dependabot/supported-ecosystems-and-repositories
[gh-actions-dependabot]: https://docs.github.com/en/code-security/dependabot/working-with-dependabot/keeping-your-actions-up-to-date-with-dependabot
[gh-options]: https://docs.github.com/en/code-security/dependabot/working-with-dependabot/dependabot-options-reference
[gh-cooldown]: https://blog.github.com/changelog/2026-07-14-dependabot-version-updates-introduce-default-package-cooldown/
[gh-lockfile-ga]: https://blog.github.com/changelog/2026-10-28-github-actions-workflow-lockfiles-are-generally-available/
[gh-pin-policy]: https://blog.github.com/changelog/2025-08-15-github-actions-policy-now-supports-blocking-and-sha-pinning-actions/
[gh-repo-actions]: https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository
[gh-execution]: https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution
[gh-envs]: https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments
[pinact]: https://github.com/suzuki-shunsuke/pinact
[pinact-check]: https://github.com/suzuki-shunsuke/pinact/blob/main/docs/check.md
[zizmor-audits]: https://docs.zizmor.sh/audits/
[zizmor-usage]: https://docs.zizmor.sh/usage/
[ratchet]: https://github.com/sethvargo/ratchet
[cargo-audit]: https://github.com/rustsec/rustsec/tree/main/cargo-audit
[cargo-audit-toml]: https://github.com/rustsec/rustsec/blob/main/cargo-audit/audit.toml.example
[audit-check]: https://github.com/rustsec/audit-check
[deny-checks]: https://embarkstudios.github.io/cargo-deny/checks/index.html
[deny-advisories]: https://embarkstudios.github.io/cargo-deny/checks/advisories/cfg.html
[deny-action]: https://github.com/EmbarkStudios/cargo-deny-action
[pnpm-audit]: https://pnpm.io/cli/audit
[pnpm-resolution]: https://pnpm.io/settings/dependency-resolution
[pnpm-build]: https://pnpm.io/settings/build
[pnpm-v11]: https://github.com/pnpm/pnpm/releases/tag/v11.0.0
[pnpm-v12]: https://github.com/pnpm/pnpm/releases/tag/v12.0.0
[gitleaks-action]: https://github.com/gitleaks/gitleaks-action
[gitleaks-eula]: https://github.com/gitleaks/gitleaks-action/blob/master/LICENSE.txt
[gitleaks]: https://github.com/gitleaks/gitleaks
[agentsec]: https://github.com/Zard-Lab/ai-agent-security
