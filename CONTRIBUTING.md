# Contributing to Quay 2

Thank you for your interest in contributing to **Quay 2**! We are building the premier native Windows workspace and orchestrator for autonomous multi-agent AI engineering.

Whether you are fixing a ConPTY terminal edge case, extending the Agent-to-Agent (A2A) MCP orchestration protocol, improving Archon SDD workflow visualization, or polishing the user interface, your contributions are welcome.

---

## Code of Conduct

We are committed to providing a welcoming, inclusive, and harassment-free experience for everyone. Please treat fellow contributors and maintainers with kindness, respect, and constructive professionalism.

---

## Architectural Philosophy: Vertical Slice Architecture (VSA)

Quay 2 is strictly organized around **Vertical Slice Architecture (VSA)** rather than layered technical tiers. Every domain capability lives end-to-end within its own dedicated slice.

### Backend Slices (`src-tauri/src/slices/`)
- **`pty`**: Native Windows ConPTY process lifecycle management via `portable-pty`. Handles command spawning, IO streams over background threads, resize events, and process exit status.
- **`bridge`**: Embedded loopback HTTP server (`127.0.0.1:<port>`) implementing the `claude-mod-events` v1 wire protocol. Ingests telemetry, serves long-polls, and evaluates tool permissions.
- **`orchestrator`**: In-process Agent-to-Agent (A2A) router and loopback MCP server (`quay_list_agents`, `quay_send_message`, `quay_broadcast`, `quay_get_agent_status`).
- **`github`**: Native `gh` CLI subprocess integration, issue/PR triage, and GraphQL dependency resolution for blocked issues.
- **`archon`**: Archon & Spec-Driven Development (SDD) runtime bridge, DAG inspection, live event streaming, and ADR viewer.
- **`machina`**: Machina, Quay's local factory: the work order supervisor, per-work-order git worktrees, the project gate with hidden holdbacks, holds, squash-merge on Accept, and state in `machina\state.json`.
- **`sessions`**: Claude Code transcript scanner, token spend accounting, deduplication engine, and disk caching.
- **`audit`**: Pre-PR Audit Gate: scans changed file names and the git diff for secrets, key files and personal paths.
- **`workspace`**: Project directory registration, configuration persistence, and worktree discovery.
- **`project_files`**: Lists one folder of a registered project, or of a worktree git lists for one, for the Files section, folders first, never through a symbolic link or junction. Also watches the folders the Files section shows expanded, up to a limit per root, and sends a debounced `project-files-folder-changed` event when one's entries change.
- **`system_one`**: The System One connection: the System One choice and the local Laya's Run, Command, Port and Models settings, a pure core that turns events into effects, a driver that checks the port, adopts a `laya-serve` already on it or starts Quay's own through `spawn_tree_tied` when the port is free, probes `GET /health` and kills the server it started, the `laya-serve.log` writer in Quay's logs folder that records each start and stop, rolls over at a size cap, drops Quay's own health-probe lines and keeps the last stderr lines of a failed server for the snapshot (`server_log.rs`), the Jev key store over Windows Credential Manager (`key.rs`), the hosted Jev client that checks the key and asks Jev at `https://api.typesafe.ai` (`hosted.rs`), and the ask call later features use: `SystemOne::ask` sends `POST /v1/systemone` to the backend the core's routing rule picks, the keyless loopback Laya or Jev with the key, and returns answers or a typed outcome (`ask.rs` holds the request, the outcome and how each backend's reply reads), and the Local-only project mark: the lookup of the marker file `.claude/system-one-local-only` in the project folder or a folder above it, which the ask call reads to keep a marked project off Jev, and the setter that creates or deletes the project's own marker (`project_mark.rs`, behind the `system_one_project_mark` and `system_one_set_project_mark` commands). The key never leaves Rust. Each new snapshot reaches the webview as `system-one-changed`. Each mark set or cleared reaches it as `system-one-project-mark-changed`, with the project path.

### Frontend Slices (`src/slices/`)
- **`terminal/`**: Terminal lifecycle powered by `@xterm/xterm`, fit addon, emoji width provider, and modal launcher.
- **`rail/`**: Left navigation sidebar, collapsible project tree, collapsible worktrees, status indicators, and condensed tool row.
- **`stage/`**: Main viewport area supporting side-by-side splits, vertical splits, 2x2 grid, zoom mode, the stage tab bar, and the shell-wide warning banner.
- **`agents/`**: The Agents panel: Waiting on you, agents in the project, saved swarms and session history.
- **`orchestrator/`**: The A2A message trail, the Broadcast to all agents dialog, the swarm builder and its saved presets, and the live dispatch toasts.
- **`github/`**: The Source control panel: the repository's pull requests and issues with state, search and label filters and capped paging, plus the Topos, Diffs and Pre-PR Audit tools.
- **`cards/`**: Quay's own decision cards, on one shell that carries the Quay mark: the accent edge and glow and the QUAY badge. The permission request and the Run view's decisions are on it.
- **`parts/`**: Quay's plain controls, fields, lists and boxes, with the readers of the steps and amounts they draw, for Quay's cards, the components of agent surfaces and the strip's own lines. Lint holds the boundary between the two: only `src/slices/surface/a2ui/`, the A2UI module's folder, may import `@a2ui/*`; `cards/` may not import that folder, that folder may not import `cards/`, and `parts/` imports neither.
- **`archon/`**: Visual DAG execution canvas, live node status inspector, streaming execution logs, and spec task trackers.
- **`machina/`**: Machina, Quay's local factory: the work order detail, the work order composer and the project gate config.
- **`workflows/`**: The Workflows panel (engine strip, Needs you, Running, Start, Recent) over Archon, the Machina Factory and Praxis, the companion's Run view with each run's decision, the run lens, and the Factory's New work order and Factory config stage tabs.
- **`project-files/`**: The Files section's tree: a project's folder, or the folder of the worktree its card has selected, listed one folder at a time, walkable by keyboard as a WAI-ARIA tree.
- **`sessions/`**: Types for the Claude Code sessions and token spend the backend reports, which Session history and the token spend meter show.
- **`system-one/`**: The System One section of Settings › Connections (the System One choice, the Local Laya group, with its last error lines after a failure and a Log link to the logs folder, and the Hosted Jev group) and the per-state words and colours, for the local Laya and the Jev key, that the status bar's System One item shares with it, and the Local-only checkbox in a project's settings (`LocalOnlyCheckbox`), which reads and sets the project's mark through `useProjectMark`; the status bar item shows a marked project's local-only state.

> [!IMPORTANT]
> **VSA Rule**: When adding or updating a feature, keep backend logic within `src-tauri/src/slices/<feature>/` and frontend UI within `src/slices/<feature>/`. Do not introduce circular dependencies between unrelated slices.

---

## Development Setup

### Prerequisites
1. **Operating System**: Windows 10 (1903+) or Windows 11 with native ConPTY support.
2. **Rust**: Rust toolchain 1.85+ (`stable-x86_64-pc-windows-msvc`).
   ```powershell
   rustup default stable
   rustup update
   ```
3. **C++ Build Tools**: Visual Studio 2022 with the "Desktop development with C++" workload installed.
4. **Node.js**: Node.js 20+ or 24+ LTS.
5. **Package Manager**: `pnpm` (v10 or v12).
   ```powershell
   npm install -g pnpm
   ```
6. **Git & GitHub CLI**:
   - `git` installed and configured on your PATH.
   - `gh` CLI (`winget install GitHub.cli`) authenticated via `gh auth login`.

---

### Getting the Code & Running Locally

1. **Clone the Repository**:
   ```powershell
   git clone https://github.com/seanrobertwright/Quay-2.git
   cd Quay-2
   ```

2. **Install Frontend Dependencies**:
   ```powershell
   pnpm install
   ```

3. **Run in Development Mode**:
   ```powershell
   pnpm tauri dev
   ```
   This starts the Vite development server (`http://localhost:1420`) and compiles the Rust ConPTY backend with hot-reload watching enabled.

4. **Run Documentation Locally**:
   ```powershell
   pnpm docs:dev
   ```
   Launches the VitePress documentation server locally at `http://localhost:5173`.

---

## Quality Checks & Testing

Before submitting any Pull Request, ensure all verification steps pass cleanly:

### 1. Frontend Typecheck
```powershell
pnpm tsc --noEmit
```

### 2. Frontend Production Build
```powershell
pnpm build
```

`build` first runs `pnpm surface:guide`, which rewrites `src-tauri/src/slices/surface/surface_guide.md`, the text `quay_surface_guide` returns, when what it generates has changed. After changing the surface catalog or `src/slices/surface/a2ui/guide/`, run either one and commit the file: `pnpm test` fails while it is stale.

### 3. Rust Backend Checks & Tests
```powershell
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

### 4. Documentation Build Test
```powershell
pnpm docs:typecheck
pnpm docs:test
pnpm docs:build
```

`docs:build` first rewrites the built-in preset lists in `README.md` and `docs/features/swarm-presets.md` from `BUILTIN_SWARM_PRESETS`, then packs each `starter/` and `check/` folder under `examples/` into `docs/public/starters/`, which git ignores. It fails on a tutorial page that breaks the step-card rules; on a tutorial folder whose images and clips don't match its step cards: a missing screenshot, an image no step card names, a clip with no still of the same name, or more than one clip; and when the tutorial tables in `docs/tutorials/index.md` and `README.md` don't list exactly the tutorials whose pages exist. After adding a tutorial page, run `pnpm docs:tutorials` to rewrite both tables; the tutorial's title and one-line summary come from the list in `docs/.vitepress/tutorials.ts`, and the page's title must match it. `docs:test` runs the packing script's tests, the step-card tests in `scripts/step-cards/`, the preset-list tests in `scripts/swarm-presets/`, the tutorial-table tests in `scripts/tutorials/` and the test-run record tests in `scripts/test-runs/`, and `docs:typecheck` type-checks the step-card plugin, the preset-list script, the tutorials list, the test-run record script and their tests.

A tutorial is written, walked through once and published:

1. Write the starter and the page. The page carries the placeholder screenshot under each still's name, and builds as a draft with `QUAY_TUTORIAL_DRAFT=<slug>`.
2. Run a fresh-eyes read of the page (below) and fix what it finds.
3. Do the tutorial yourself in Quay, following the page, and take a screenshot for each step with Snipping Tool. Save each one under its still's name, such as `03-watcher-red.png`, in a folder of your choice, then run `pnpm docs:shots <slug> <folder>` to put them beside the page as WebP. `scripts/capture/README.md` says how to take them.
4. Fix anything the walk-through showed the page gets wrong, point the Next up card of the nearest published tutorial before it at the new page, and open the pull request. While the page still holds a placeholder screenshot it is a draft, and the docs build keeps that card on its old link; once the real screenshots are in, the build asks for the new one.

`docs:build` refuses a tutorial page that still holds a placeholder screenshot, unless `QUAY_TUTORIAL_DRAFT` names it. A recorded test run is optional: `pnpm docs:test-run <slug>` adds one to `examples/tutorials/<slug>/test-runs.md`, and its time and tokens fill the page's Time and Tokens tiles, which say "not measured yet" until a run is recorded. `scripts/test-runs/README.md` covers it.

### 5. Fresh-eyes read of a tutorial page

Before a tutorial is first published, and on any pull request that changes a tutorial page's wording, run a fresh-eyes read of the page:

```powershell
pnpm docs:fresh-eyes docs/tutorials/<series>/<slug>/index.md
```

It builds the site and hands only the built page's text, screenshots and alt text to a new `claude -p` reader. The reader's system prompt is the fixed brief in `scripts/fresh-eyes/brief.md`. It has no tools, no settings, no MCP servers and no `CLAUDE.md`, and it runs in a new folder outside the repo that holds only what it is given. It prints findings tied to a step and a quoted line. Put them in the pull request description, each marked fixed or dismissed with a reason, or in a recorded test run's section if you record one. The `fresh-eyes-read` project skill in `.claude/skills/` runs it the same way. It needs Claude Code signed in, so it runs locally and never in CI.

---

## Contribution Workflow

1. **Branch Naming**:
   Create a descriptive branch off `master`:
   - `feat/feature-name` for new capabilities.
   - `fix/bug-description` for bug fixes.
   - `docs/topic-name` for documentation additions.
   - `refactor/subsystem-name` for code refactoring.

2. **Commit Conventions**:
   We follow the [Conventional Commits](https://www.conventionalcommits.org/) specification:
   - `feat(archon): add live DAG streaming node animation`
   - `fix(pty): prevent ConPTY buffer overflow during high-throughput stdout`
   - `docs(a2a): document custom prompt handoff parameters`

3. **Submitting Pull Requests**:
   - Open a PR against the `master` branch.
   - Provide a clear summary of the changes, motivation, and any UI screenshots or test output.
   - Link any relevant GitHub issues (`Fixes #123`).
   - On a UI pull request, say whether it changes what a tutorial screenshot shows. The PR template has a checklist line for it. It tells the next release which tutorials to walk through and which screenshots to retake (see `RELEASING.md`), and is not a gate.

---

## Security & Anti-CSRF Considerations

Quay 2 integrates a loopback HTTP bridge for telemetry and agent control. Any changes to networking code must adhere to these security mandates:
- **Loopback Only**: All sockets must explicitly bind to `127.0.0.1`, never `0.0.0.0`.
- **Constant-Time Verification**: Bearer authorization tokens must be verified using constant-time comparison to prevent timing side-channels.
- **Port Allocation**: Ports must be assigned dynamically (ephemeral port `0`) or scoped safely to avoid port collision.
- **Credential Protection**: Never log authorization tokens, API keys, or raw environment variables to stdout or disk.

---

## License & Intellectual Property

By contributing to Quay 2, you agree that your contributions will be licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** as outlined in the [`LICENSE`](LICENSE) file.
