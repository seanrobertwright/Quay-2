<!-- markdownlint-disable MD013 -- each bullet and table row here is one long line -->
<!-- markdownlint-configure-file { "MD024": { "siblings_only": true } } -->
# Quay 2 — Ideas & Feature Roadmap

This document captures the strategic features, architectural proposals, and future ideas identified for **Quay 2**.

---

## 1. Status Overview

### ✅ Implemented Capabilities

* **Expanded Multi-Agent Engine**: Unified terminal support for **10 first-class AI coding agents**: **Claude Code**, **Antigravity CLI**, **Codex CLI**, **Pi Coding Agent**, **Google Gemini CLI**, **xAI Grok CLI**, **Aider Pair Programmer**, **Kiro CLI**, **GitHub Copilot CLI**, and **OpenCode CLI** with authentic brand iconography, model presets, thinking level selectors, and auto-approval modes.
* **Archon & Spec-Driven Development (SDD) Graph Inspector**: Interactive task dependency DAG viewer connecting to local Archon service (`http://127.0.0.1:3090` / `3737`), parsing project specification files (`SPEC.md`, `CONTEXT.md`, `IDEAS.md`), visualizing Architecture Decision Records (`docs/adr/`), and providing 1-click **"Assign to Agent"** and **"Run Workflow"** execution.
* **Autonomous Agent-to-Agent (A2A) Bus**: Built-in loopback MCP server (`http://127.0.0.1:<port>/mcp`) exposing `quay_list_agents`, `quay_send_message`, `quay_broadcast`, and `quay_get_agent_status` for autonomous peer collaboration without human relays.
* **1-Click Multi-Agent Swarm Presets**: Dev & Watcher, TDD Swarm, Full-Stack Pair, Bug Hunter, Red/Blue Team, Tri-Agent Council, and Polyglot Agent Trio layouts.
* **Git Worktrees**: 1-click isolated worktree provisioning and Claude Code auto-launch.
* **Pre-PR Audit Gate**: Secret and API key leak detection before opening PRs (`Ctrl+Shift+B a`).
* **Session History & Auto-Resume**: Direct session inspection with `--resume <id>` relaunching (`Ctrl+Shift+B h`).
* **Live Spend Meter & Audio Chimes**: Token cost tracking, a daily spend chart for the last 30 days, and audible turn completion notifications. **Daily spend alert (P5)** was completed in [#1091](https://github.com/seanrobertwright/Quay-2/pull/1091): a limit in Settings → General, status bar warning colours, and one attention queue alert per UTC day when today's Claude spend reaches the limit.
* **GitHub Companion**: Source control panel for triage of open issues and PRs (`Ctrl+Shift+B i`).
* **Terminal Session State & Scrollback Persistence Across Restarts**: Persistent storage of session metadata in `%LOCALAPPDATA%\Quay2\sessions\sessions.json` and real-time streaming of ANSI/color scrollback logs to `<session_id>.log`. Reopening Quay 2 automatically restores dormant sessions with their complete historical scrollback, and features a 1-click **"Relaunch Agent"** button in both `TerminalView` and `Rail` to instantly resume work in the same project directory.
* **Terminal Engine Stabilization**: Fixed ConPTY UTF-8 character boundary panics, single-layout pane switching, duplicate CPR `CC` input injection, and automatic `Starting... -> Ready` status transitions.
* **Topos Git Graph**: GitKraken-style commit graph, staging inspector, and git operations inside Quay (v1 finished 2026-11-01). This covers notebook idea 4 below, and the dual-pane diff and conflict resolver: a Split diff view with hunk and line staging (#416, #419) and a three-pane conflict resolver (#424).
* **Error Logs & Panic Capture**: Quay writes daily `quay.*.log` files to the `logs` folder in its data folder, keeping the newest seven, and a panic hook records the panic to `crash.log` before the release build aborts. **Open logs folder** in the command palette opens them (#498). This covers notebook idea 6 below.
* **Attention Queue**: One list of every session waiting on the user, with a badge, a drawer, answer-in-place permission prompts, and **Next Waiting Terminal** (`Ctrl+Shift+B q`). Spec #527, tickets #529 to #533. This covers notebook idea 11 below.
* **Context Menus & Open-Project Double-Click**: One shared context menu for Rail project, worktree and terminal rows, pane headers and the terminal body, with no browser menu elsewhere (spec #506, tickets #507 to #511). In the Open Project dialog, double-clicking goes into a folder and only **Open** opens the project (#512). This covers notebook ideas 7 and 8 below.
* **Source Control Follows the Selected Repository**: Switching to a project in another repository clears the previous repository's lists, name and errors at once, shows "Loading ... for \<project\>" with a spinner until each list answers, and starts loading even while the module is closed. Every `gh` read behind the module runs under a time limit (#845). A loaded list with no rows says so, for example "No open pull requests in \<project\>" (#851). This covers enhancement 10 and priority P1 below.
* **Opens Maximized**: Quay's main window opens maximized on every launch and restores down to 1280 × 800 (#848). This covers enhancement 5 and priority P2 below.
* **Project Order**: Dragging a project's header row in the Projects panel moves its whole card, with a line marking where it lands; **Move up** and **Move down** in the project menu, and `Alt+Up` and `Alt+Down` on a focused row, do the same one place at a time. The order is saved through `reorder_projects` and kept between launches (#853). This covers the first step of notebook idea 10 and priority P6 below.
* **Wider Panel**: The panel beside the module bar is now 340 px wide (`PANEL_WIDTH` in `src/slices/shell/ModulePanel.tsx`), matching the companion's minimum so the Projects panel header fits its **Swarm**, **Term**, and **Add** buttons. This covers the first step of enhancement 8 and priority P3 below.
* **Refresh Button on Every GitHub View**: One shared `RefreshButton` (`src/slices/github/RefreshButton.tsx`) sits on the Source control panel (also refreshing the module bar's open pull request count), the companion's **Pull request** and **Ticket** views (reloading open cell details without losing typed drafts, plus **Retry** on initial load failure), the **Diff lens**, and each project's ticket pipeline in the **Projects** panel. This covers the refresh backup of enhancement 11 and priority P4 below.
* **Thinking Orbs**: All nine dotted 3D ThinkingOrbs designs (`working`, `searching`, `solving`, `listening`, `connecting`, `weaving`, `composing`, `breathing`, `shaping`) in `regular` (64 px) and `small` (20 px) presets ported to a shared-clock DPR-scaled canvas React component (`src/slices/thinking-orbs/`), keeping the MIT copyright notice, monochrome dark/light grayscale ink, offscreen and hidden-window pausing, and a static frame under reduced motion. Wired across Quay's loading and agent-working indicators (Source control, Companion views and Diff lens, pane headers, Projects panel, Action Log, Archon run monitor, Pre-PR Audit, Update modal, Open Project, Topos, and Praxis Builder), leaving refresh buttons and inside-button busy icons as Lucide icons. This covers enhancement 12 and priority P9 below.
* **The Companion Folds**: `Ctrl+Shift+B b`, the **Fold companion** command and a toggle at the right end of the stage tab bar fold the companion, so the stage and any lens run to the window's edge. It unfolds when you ask for something in it, not when an agent does; the toggle shows the amber waiting dot instead. The fold is kept between launches (#861). This covers enhancement 13 below.
* **Settings Dialog**: A dedicated two-column, instant-apply **Settings dialog** (`src/slices/shell/SettingsDialog.tsx`) opened from its own gear button on the module bar, `Ctrl+,`, or **Open Settings** in the command palette. Groups Quay's app-wide settings into **General** (companion default view, merge undo window, status bar toggle, sound chime toggle, chime volume and test chimes moved out of `TokenSpendModal`), **Pie menu** (live preview, palette, label outline, display delay), **Connections** (Antigravity `Connect` row), and **Quay** (Token spend, Logs folder, Check for updates), leaving the **Project** panel (`FolderCog` icon) scoped strictly to the selected project. This covers enhancement 7 and priority P10 below.
* **Status Bar**: A 26 px full-width bar along the bottom edge of Quay's window (`src/slices/shell/StatusBar.tsx`) showing the selected project and checked-out git branch on the left, and Archon server health (via a lightweight `archon_check_health` probe that hides itself when Archon is not installed), the Waiting on you count, and today's spend on the right. Each item opens its panel or modal when pressed, right-clicking offers **Hide status bar**, and the **Status bar** toggle lives in Settings → General and the Command Palette (on by default; while visible, the module bar hides its duplicate spend ticker). This covers enhancement 6 and priority P12 below (agent usage & rate-limit meters and plugin items remain follow-ups).
* **Group chat**: A team of 2 to 9 agent seats plus a Synthesizer deliberates on one problem in a stage tab, read-only, through fixed phases (Proposals, then rounds of Synthesis and Review) up to a gate where the operator approves, edits, saves or discards the plan. Approving hands it to one terminal or to Machina as work orders. Spec #882; see [the Group chat feature page](docs/features/group-chat.md). This covers notebook idea 2 and priority P17 below. A room can also run one optional **Debate** between Proposals and the first Synthesis, in which each participant answers one or two other seats' proposals and only the Synthesizer reads the replies. The **Debate round** checkbox in the New Group chat dialog turns it on; it is off by default and stays *experimental* after the pilot in #1214 ([result](https://github.com/seanrobertwright/Quay-2/issues/1214#issuecomment-7677036326)). Spec #1207, PRs #1253, #1254, #1274, #1276, #1278 and #1280, with follow-up #1282. This covers Bug 1 and priority P25 below.
* **Action Cards ("What's Next?" v1)**: Two kinds of action card in the Projects panel, each drawn under the row it is about and sent only when the operator confirms. **Implement ticket** starts the next `ready-for-agent` ticket on **Ready to start** in a new worktree with a new Claude Code terminal, or in an idle agent terminal. **Review changes** runs `/code-review` on a pull request an agent opened for its ticket. Cards show their age, re-read the repository on Send, can have their prompt edited, and can be dismissed with **Undo** and **Restore**; at most 10 are open at once. Every card event goes to a local card record, and `pnpm cards:report` summarizes it. Spec #1108, PRs #1122 to #1135, shipped in v0.11.0; see [the Action cards feature page](docs/features/action-cards.md). This covers strategic Feature 1 and priority P14 below. Judging v1 from the card record is #1121, due on or after 2027-01-03.
* **Hide and Show Projects**: **Hide project** in a project's menu takes a project out of the Projects panel but keeps its views, settings and place in the project order, and it stays hidden between launches. A "N hidden" line at the bottom of the project list opens the hidden projects, each with **Show**, which puts it back where it was. Quay won't hide a project while a terminal runs or a Group chat is live in it or one of its worktrees, and starting work in a hidden project, or opening its folder from the Open Project dialog, shows it again. A hidden project leaves the command palette and the terminal status list, and gets no background reads and no action cards. Spec #1183, PRs #1194, #1229, #1230, #1231 and #1234, with follow-ups #1233, #1243, #1246 and #1248. The live check is recorded in #1189. This covers enhancement 15 and priority P21 below.
* **Expand All / Collapse All Projects**: One button in the Projects panel header toggles every project's fold state at once — it collapses all project cards when any is open and expands them all otherwise, and leaves each project's own header toggles untouched. This covers enhancement 18 and priority P26 below.
* **Files Section**: Each project card in the Projects panel has a folded **Files** section that shows, as a tree, the folders and files of the project's folder or of the worktree of the card's selected row. Folders list when expanded, a page of 500 at a time; entries git ignores are dimmed; links are listed but never followed; clicking a file opens it in VS Code, and a row menu offers Reveal in Explorer, Copy path and Copy relative path. Expanded folders update live, with a **Refresh** button as backup. Spec #1310; see [the Files section feature page](docs/features/files-section.md). This covers enhancement 9 and priority P13 below.
* **System One Connection**: Quay knows which System One backend answers quick typed judgments, the local Laya or the hosted Jev, and shows whether it can. One app-wide choice in the **System One** part of Settings → Connections is *local only* (the default), *local first* or *hosted first*. A **Local-only project** mark, the marker file `.claude/system-one-local-only` set by a checkbox in the project's settings, overrides the choice for that project and the folders below it. With **Run laya-serve when Quay starts** on, Quay runs one `laya-serve`, probes it, restarts it a limited number of times and writes its output to `laya-serve.log`; a `laya-serve` that is already running is adopted and never stopped. The Jev key is kept in Windows Credential Manager. A **System One** item in the status bar names the backend that answers. No Quay feature calls System One yet, and the `quay_system_one_eval` MCP tool for agents is not built. Spec #1342, PRs #1354, #1355, #1356, #1360, #1361, #1362, #1366 and #1367, shipped in v0.12.1. This covers the first version of strategic Feature 3 and priority P15 below.
* **Chord Prefix Setting**: **Chord prefix** in **Settings → General**, and the command palette's `Preferences: Chord prefix` commands, pick the key combination that starts a chord: `Ctrl+Shift+B` (the default), `Ctrl+B`, `Ctrl+A`, `Alt+Q` or `Ctrl+Space`. The change applies at once and is kept between launches, and every shortcut hint in Quay names the picked prefix. With any prefix but the default, pressing it a second time leaves that press for whatever has focus, so the terminal can still get the key. See [Chord prefix](docs/reference/shortcuts.md#chord-prefix). This covers the first step of enhancement 3 and priority P8 below.
* **Scroll Arrows and All Tabs**: While the stage tab bar's tabs don't fit, an arrow at each end of the strip scrolls them one tab at a time, and on while it is held; the edges with tabs hidden past them fade, and the mouse wheel over the strip scrolls it sideways. **All tabs**, after the right arrow, lists every terminal and tool tab in a menu. A tab waiting out of view puts an amber dot on the arrow that leads to it. This covers enhancement 17 and priority P23 below.

---

## 2. Leftover Proposed Features (Strategic Roadmap)

During the analysis of your local Claude Code session logs across `AI-WS-SDK`, `claude-mods`, `AIC-reader`, and `fpv`, **3 major strategic features** were recommended. Feature 2 is done, Feature 1's first version is done as action cards, and Feature 3's first version is done as the System One connection.

---

### Feature 1: Visual "What's Next?" Pipeline Runner & 1-Click Action Board [V1 COMPLETED ✅]

#### Outcome

Built as **action cards** in v0.11.0 (spec #1108, PRs #1122 to #1135; map #1092). The operator narrowed the scope: no separate pipeline stage or side drawer, only two cards (**Implement ticket** and **Review changes**) in the existing Projects panel, each sent only on the operator's click. See [the Action cards feature page](docs/features/action-cards.md).
* **Still open**: Judging v1 from the card record (#1121, report due on or after 2027-01-03). Cards for the other pipeline steps (grill, to-spec, to-tickets) were not built, nor was the separate pipeline board described below.

#### Overview (as first proposed)

A dedicated workflow stage and side-drawer in Quay 2 that visualizes a project's end-to-end SDLC pipeline:

$$\text{Grill / Wayfinder} \longrightarrow \text{to-spec} \longrightarrow \text{to-tickets} \longrightarrow \text{implement (TDD)} \longrightarrow \text{code-review} \longrightarrow \text{PR}$$

Quay inspects the active project's git branches, open PRs, and test suites to compute the next recommended actions. Instead of requiring you to manually copy-paste prompt text, Quay displays **interactive, 1-click executable action cards** that can inject prompts directly into any running terminal pane via the A2A bus or ConPTY writer.

#### Log Evidence & User Rationale

* **Ubiquitous `/ask-sean` invocation**: Across your session logs in `AI-WS-SDK`, `claude-mods`, and `Quay-2`, the prompt executed most frequently was `/ask-sean`:
  > *"What's next? Read the project's state as you normally would. Then, instead of a single recommendation, list the next steps in my workflow in the order I should take them... Prompt = `<ready-to-paste prompt>`"*
* **Friction with manual prompt copying**: In `claude-mods` session `e6799823`, you noted: *"whats-next skill: when I click an item in the panel, the prompt does not open up for me to copy."* In `fpv`, you experienced manual context-switching friction (*"shit, I did not mean to cancel!!"*).
* **Quay Fit**: Quay already has the ConPTY stdin pipe and the `A2APanel` dispatcher. Bringing the pipeline into a first-class React slice eliminates manual prompt copy-pasting and lets you advance your multi-step SDLC with a single click.

#### Proposed Architecture

* **Frontend Slice**: `src/slices/pipeline/` (`PipelineBoard.tsx`, `ActionCard.tsx`).
* **Backend Command**: `get_pipeline_state(projectPath)`:
  - Checks git branch status and uncommitted diffs.
  - Detects existing spec files (`SPEC.md`, `CONTEXT.md`, `docs/adr/`).
  - Scans recent test outcomes and open GitHub issues.
  - Returns ordered actionable cards with pre-filled target prompts.
* **Dispatch Action**: Clicking **"Run Step"** routes the prompt into the currently active or designated agent terminal.

---

### Feature 2: Archon & Spec-Driven Development (SDD) Graph Inspector [COMPLETED ✅]

#### Overview

An interactive task dependency graph (DAG) viewer embedded inside Quay 2. It connects to your local Archon service (`http://127.0.0.1:3090` or `3737`) and parses repo specification files (`SPEC.md`, `CONTEXT.md`, and `docs/adr/`).

Selecting any node on the graph displays the spec requirements, dependency status (blocked vs. ready to start), and provides a 1-click **"Assign to Agent"** button that launches or routes the task to a specific Claude Code, Antigravity, or Codex terminal pane.

#### Log Evidence & User Rationale

* **Archon setup & UI frustrations**: In sessions `1ba47b6b` and `56cf6684`, you installed Archon (`github.com/coleam00/Archon`), set it up as a persistent Windows service, installed the `archon-panel` plugin, and explicitly requested:
  > *"I feel like the Archon Mod can use some refinement - the graph does not look very good. Is there any way to add some alignment code so that it displays more elegantly?"*
* **Kiro-IDE Spec-Driven analysis**: In `AIC-reader` session `e8a47b72`, you reverse-engineered Kiro-IDE's `.asar` packages:
  > *"explain how spec-driven and test-driven development work in Kiro-IDE... analyze the asar files. I need to understand how Kiro does its spec development / creation."*
* **Quay Fit**: Terminal emulators and basic webviews struggle to render clean, readable dependency DAGs. Quay 2 is a native desktop application with full SVG and React layout engines. Hosting the Archon/Kiro-style task graph inside Quay gives you clean visual alignment while directly linking task nodes to active `TerminalView` instances.

#### Proposed Architecture

* **Frontend Slice**: `src/slices/archon/` (`ArchonGraphModal.tsx`, `NodeDetailsPanel.tsx`).
* **Graph Engine**: Lightweight SVG DAG layout (or `@xyflow/react` / Dagre) matching Quay's GitHub dark design system.
* **Backend Slice**: `src-tauri/src/slices/archon/`:
  - Proxy client querying local Archon endpoints on port 3737.
  - Local spec file parser for markdown tasks (`- [ ]`, `- [x]`).

---

### Feature 3: "System One" Local LLM Sidecar & Laya/Jev Lifecycle Supervisor [V1 COMPLETED ✅]

#### Outcome

Built as the **System One connection** in v0.12.1 (spec #1342, PRs #1354, #1355, #1356, #1360, #1361, #1362, #1366 and #1367; map #1331). The spec built the connection only: the app-wide choice of backend, the Local-only project mark, the supervised or adopted `laya-serve`, the Jev key in Windows Credential Manager, the status bar item and the System One part of Settings → Connections. See the status overview.
* **Still open**: No Quay feature calls System One yet; spec #1342 leaves each caller to its own spec. The `quay_system_one_eval` MCP tool described below is not built, so agents in Quay's terminals cannot ask System One through Quay. Other local servers (Ollama) and other hosted models (Anthropic, OpenAI) are not supported.

#### Overview (as first proposed)

A local model supervisor embedded in Quay 2's Rust backend that manages the lifecycle of local loopback endpoints (such as `laya-serve` or local Ollama instances) and provides a secure proxy for cloud fallback models (Jev / Anthropic / OpenAI).

Quay performs automatic health checks (`GET /openapi.json` or `/v1/models`), starts/stops the local server as needed, and exposes a unified local MCP tool (`quay_system_one_eval`) for fast, zero-token tasks (e.g., instant terminal turn summarization, destructive command screening, or quick-replies).

#### Log Evidence & User Rationale

* **Process persistence mismatch**: Across `claude-mods` issues [#79, #80, #82, #85, #86, #87, and #88](https://github.com/seanrobertwright/claude-mods/issues), you spent numerous sessions solving the operational boundaries of System One models:
  * Issue #86: *"What counts as 'Laya is installed', and who starts the server?"*
  * Issue #82: *"a spawned laya-serve dies with the session."*
  * Issue #87: Local model precedence first, hosted model only by explicit choice.
  * Issue #85: Managing where the API key lives.
* When `laya-serve` is launched inside individual terminal tabs, the server terminates as soon as that tab exits or restarts.
* **Quay Fit**: Quay 2's backend already runs an embedded Axum loopback server in `src-tauri/src/slices/bridge/server.rs`. Quay is the natural desktop process supervisor to keep `laya-serve` alive independently of terminal lifecycles and route quick local evaluations without API costs.

#### Proposed Architecture

* **Backend Daemon**: `src-tauri/src/slices/system_one/`:
  - Process supervisor for `laya-serve` (spawns hidden child process, watches health, auto-restarts on crash).
  - Configurable port and model selection in project settings.
* **MCP Integration**: Register `quay_system_one_eval` in Quay's MCP server for running fast sub-tasks without incurring Claude API token fees.
* **UI Controls**: Status pill in Rail/StatusStrip showing local model status (e.g., `Laya: Ready (Qwen2.5-7B)`).

---

## 3. Additional Future Ideas & Enhancements

Beyond the three strategic features above, several tactical enhancements have emerged during daily use:

### 1. Terminal Session State Persistence Across App Restarts [COMPLETED ✅]

* **Implementation**: Persists session metadata to `%LOCALAPPDATA%\Quay2\sessions\sessions.json` and streams ANSI output to `<terminal_id>.log`. Restores dormant sessions with full scrollback in `xterm.js` on app launch with 1-click **"Relaunch Agent"** functionality.

### 2. Dual-Pane Visual Diff & Merge Conflict Resolver [COMPLETED ✅]

* **Implementation**: Built in Topos (`Ctrl+Shift+B C`). The staging inspector opens a diff with a Split toggle, Stage hunk and Unstage hunk, and line staging (#416, #419). Conflicted files open in a three-pane resolver from the inspector's Conflicts list, non-text conflicts get side-picker cards, and a conflicted file can be handed to an agent (#424, #425, #427).

### 3. Customizable Shortcut Manager & Keybinding Re-mapper [CHORD PREFIX SETTING COMPLETED ✅]

* **Implemented first step (P8)**: **Chord prefix** in **Settings → General** picks the key combination that starts a chord from a fixed list: `Ctrl+Shift+B` (the default), `Ctrl+B`, `Ctrl+A`, `Alt+Q` or `Ctrl+Space` (`CHORD_PREFIXES` in `src/slices/workspace/chordPrefix.ts`). The change applies at once and is kept between launches, and every shortcut hint in Quay names the picked prefix. Quay keeps the prefix from the terminal; with any prefix but the default, pressing it a second time leaves that press for whatever has focus, so the terminal can still get the key. See [Chord prefix](docs/reference/shortcuts.md#chord-prefix).
* **Still open**: Picking any key combination as the chord prefix, and an interactive Settings tab that re-maps individual keybindings. The key after the prefix is still fixed for every chord (`CHORD_ACTIONS` in `src/slices/workspace/ctrlBPrefix.ts`).

### 4. Token Spend Budget Guardrails & Hard Caps [DAILY ALERT COMPLETED ✅]

* **Implemented first step (P5)**: Done in [#1091](https://github.com/seanrobertwright/Quay-2/pull/1091), merged 2026-12-05. **Daily spend limit** in **Settings → General** sets an optional USD limit for today's Claude spend over the UTC day. The status bar turns amber at 80% and red at the limit. Reaching the limit raises one **Waiting on you** item and the attention chime per day; a saved marker prevents a restart from repeating the chime. Opening the item shows Token Spend and acknowledges the alert.
* **Still open**: Per-session limits and pausing a session that nears its cap. The daily limit only alerts; it does not pause or stop an agent.

### 5. Start the app maximized [COMPLETED ✅]

* **Implementation**: Done in #848. The main window opens maximized on every launch, in every build, and restores down to 1280 × 800 (`src-tauri/tauri.conf.json`). A window rebuilt after its WebView2 browser process died comes back with the old one's position, size and state. The tutorial capture restores the window down itself, so its stills keep their size.
* **Still open**: Quay does not remember the window's size, position or maximized state between launches.

### 6. Status bar at the bottom of the window (like Orca's) [COMPLETED ✅]

* **Implementation**: Built as a 26 px full-width bar along the bottom edge of Quay's window (`src/slices/shell/StatusBar.tsx`, `src/slices/shell/statusBarState.ts`, `src/slices/shell/useArchonHealth.ts`). Shows the selected **Project** (opens Projects panel) and checked-out **Branch** (opens Topos, or Source control when no terminal is selected) on the left, and **Archon** server health (lightweight `archon_check_health` TCP/binary probe without spawning `archon --version`, hidden when not installed, opens Workflows engine strip), **Waiting on you** count (muted at 0, amber glowing dot when `> 0`, opens Agents panel), and **Today's spend** (opens Token Spend, amber at 80% of the daily spend limit and red at the limit, wired in P5 (#1091)) on the right. On by default, toggled from **Settings → General**, the Command Palette (`Preferences: Status bar`), or right-clicking the bar (**Hide status bar**). While shown, the module bar hides its duplicate spend ticker; hiding the status bar brings the module bar's ticker back.
* **Still open**: Agent usage and rate-limit meters (per-provider quota integration for Claude, Codex, Antigravity, etc.), and plugin-contributed status bar items.

### 7. A dedicated Settings dialog, opened from the module bar [COMPLETED ✅]

* **Implementation**: Built as a two-column instant-apply modal (`src/slices/shell/SettingsDialog.tsx`) using Quay's overlay stack (`useOverlay` + `useDialogFocus`), opened from a **Settings** gear button in the module bar's bottom cluster, `Ctrl+,`, or **Open Settings** in the command palette. Moves all app-wide preferences (including chime volume and test chimes from `TokenSpendModal`), the live pie preview, the Antigravity Connect row, Token spend, Logs folder, and Check for updates into four sections (**General**, **Pie menu**, **Connections**, **Quay**), leaving the **Project** panel (`FolderCog` icon) with only the selected project's **Workspace settings** and **Open in VS Code**. General now also includes P5's **Daily spend limit** (#1091); P8's **Chord prefix** joined it in #1460; P11 shipped with no settings.

### 8. A resizable, collapsible panel with a wider minimum [CLOSED ✅]

* **Current Behavior**: The panel beside the module bar, which shows the open module such as the Projects panel, is fixed at 340 px (`PANEL_WIDTH` in `src/slices/shell/ModulePanel.tsx`), raised from 280 px so the Projects panel's header fits **Workspaces** alongside **Swarm**, **Term** and **Add**. The panel can already be folded, but only by clicking the open module's icon again, which is easy to miss. The companion on the other side already resizes with a draggable divider, between 340 and 560 px (`src/slices/companion/companionPrefs.ts`).
* **Outcome**: Closed 2026-11-28. The wider minimum is done; the divider, the 480 px cap and the collapse button and shortcut were judged not needed and are not built. The panel stays fixed at 340 px and folds by clicking the open module's icon. The need for more stage width was met on the other side, by the companion's fold (enhancement 13).
* **Proposed Enhancement** (as first written):
  * **Minimum width**: **Done.** Raised to **340 px**, the same minimum as the companion (`MIN_COMPANION_WIDTH`).
  * **Resizable**: **Not built.** A draggable divider on the panel's edge, built the same way as the companion's (drag, or arrow keys when focused), with the width saved between launches.
  * **Maximum width**: **Not built.** Recommended **480 px**. On a 1280 px window that still leaves the stage about 410 px beside a companion at its 340 px minimum, which is about the narrowest a terminal stays usable. On a maximized 1920 px window it leaves over 1,000 px. A fixed cap is simpler than a share of the window and behaves the same on every screen.
  * **Collapsible**: **Not built.** A visible collapse button in the panel's header and a keyboard shortcut, alongside the existing click on the open module's icon. A collapsed panel leaves only the module bar.

### 9. A file explorer in the panel [COMPLETED ✅]

* **Implementation**: Built as the **Files section** from spec #1310 in PRs #1320, #1321, #1322, #1323, #1324, #1325 and #1329. It is a card section in each project card, not an icon in the panel header, and it starts folded. It shows the folder of the card's selected row, the project's or a worktree's, as a tree: folders list when expanded, 500 entries at a time up to 10,000, entries git ignores are dimmed, links are listed but never followed, a click opens a file in VS Code, and expanded folders update live. Quay never reads a file's contents. Git status per file and previewing a file in the companion are not built. See [the Files section feature page](docs/features/files-section.md).
* **Behavior before**: Quay showed no files. Seeing a project's folders meant opening VS Code or Explorer.
* **Proposed Enhancement** (as first written): A file icon at the top of the panel, in the Projects panel header, that opens the selected project's folder as a folder and file tree. Folders load their contents only when expanded, so a large repository stays fast, and long folders are capped or paged. Files that git ignores, such as `node_modules`, are hidden or dimmed. Picking a file could open it in VS Code or in the companion; the tree could later show each file's git status.

### 10. Source control follows the selected project at once [COMPLETED ✅]

* **Implementation**: Done in #845. A change of the selected repository clears the previous repository's lists, header name, errors, search text and label filter at once; moving between worktrees of one repository changes nothing. Each list shows a spinner and "Loading pull requests for \<project\>" (or issues) until its own first page answers, and a failure reads "Couldn't read GitHub for \<project\>" with **Retry**. Late answers for the earlier repository never show under the new one. Loading starts once the repository has stayed selected for 300 ms, even while the module is closed, and at once if the module is open. Every `gh` read behind the module runs under a time limit, so a hung call ends in an error. Follow-up #851: a loaded list with no rows says "No open pull requests in \<project\>" or "No issues in \<project\>", following the list and the Open / All filter, where it used to be blank; after a change of filter an empty list shows the loading status until the new answer arrives.
* **Still open**: There is no list cache, so each switch still reads GitHub afresh. P11's polling did not add one.

### 11. GitHub views update themselves, with a refresh button as backup [POLLING COMPLETED ✅]

* **Status**: Polling is built (P11, spec #1236). It goes through `gh`, not a direct HTTP client, and has no settings; see [Polling](docs/features/github-integration.md#polling). Webhooks, the **Live** marker and fetch on push were deferred by map #1157 and are not scheduled. The plan below is the original proposal.
* **Goal**: Every part of Quay that shows GitHub data (the Source control lists, the open pull request count, the companion's **Ticket** and **Pull request** views, the diff lens, and the Projects panel's ticket pipeline lanes) updates by itself when an issue closes, a pull request merges, or commits are pushed to GitHub. Only the selected project stays live; other projects refresh when you switch to them.
* **Webhooks first**: GitHub can only push events to a public address, so Quay uses the official `gh webhook forward` extension (`cli/gh-webhook`). While it runs, it creates a temporary webhook on the repository and relays `issues`, `pull_request` and `push` events to Quay over a connection it holds open; the webhook goes away when it stops. Requirements: admin or owner rights on the repository (automatic on your own repositories), a `gh` login allowed to manage webhooks (the `repo` scope you already have should cover repository webhooks; confirm on the first run), and the extension installed once. An organization owner can forward one org-wide webhook for every repository in the org with the `admin:org_hook` scope. Limits: GitHub calls it a testing tool, and only one forwarder may run per repository at a time, so a second Quay, or anyone else, gets "Hook already exists". Quay supervises the forwarder for the selected project and moves it on each switch.
* **Polling as backup**: Whenever webhooks are unavailable (not an admin, another forwarder holds the repository, the forwarder stopped, or during a project switch), Quay polls instead. Defaults: every **15 s** while Quay is in front and **60 s** in the background, paused while minimized, with both intervals in the Settings dialog (enhancement 7). Quay also refreshes at once on a project switch, when the window regains focus, and after its own actions such as a merge. Polling uses a direct HTTP client with conditional requests (`If-None-Match` with the last ETag), not a new `gh` process each time; a `304 Not Modified` answer made with an authorized token does not count against the rate limit. Two small requests per tick cover it: the issues list sorted by last update (it includes pull requests, so a close or a merge shows up there) and the default branch's latest commit.
* **Mode marker**: A quiet **Live** or **Polling 15 s** marker in the Source control header shows which mode the selected repository is in; falling back to polling never interrupts you.
* **Fetch on push**: When a push to the selected repository is detected, Quay runs a background `git fetch` for that repository so Topos and the branch graph show the new commits. It never pulls, and never changes working files or local branches.
* **Refresh button**: **Done.** Every GitHub view (Source control + open PR count badge, companion **Pull request** and **Ticket** views, **Diff lens**, and each project's ticket pipeline in the **Projects** panel) has a shared `RefreshButton` (`src/slices/github/RefreshButton.tsx`) with an accessible label and loading indicator.

### 12. ThinkingOrbs loading indicators [COMPLETED ✅]

* **Source**: [ThinkingOrbs](https://github.com/haplollc/ThinkingOrbs), nine dotted loading indicators (Working, Searching, Solving, Listening, Connecting, Weaving, Composing, Breathing and Shaping), each in a regular (64 px) and a small (20 px) size. It is a SwiftUI library for Apple platforms under the MIT license, so Quay ported the geometry engine and presets directly.
* **Implementation**: Ported all nine designs and both presets to `src/slices/thinking-orbs/` (`orbEngine.ts`, `orbPaint.ts`, `orbClock.ts`, `ThinkingOrb.tsx`, `LICENSE.MIT`) with a single shared `requestAnimationFrame` clock, grayscale dark/light ink, offscreen and hidden-window pausing, and a static frame (`t = 0.6`) under `prefers-reduced-motion`. Replaced Quay's non-button loading indicators across Source control, Companion views and Diff lens, agent working states (`PaneStatus`, `TerminalRow`), Action Log, Archon run monitor, Pre-PR Audit, Update modal, Open Project, Topos, and Praxis Builder.

### 13. The companion folds [COMPLETED ✅]

* **Implementation**: Done in #861. The companion already resized; now it also folds out of sight. This is not enhancement 8, which is about the panel on the other side; the rest of that one was closed as not needed.
  * **Toggle**: `Ctrl+Shift+B b`, **Fold companion** or **Unfold companion** in the command palette, and one button at the right end of the stage tab bar, after **Zoom pane**. A folded companion leaves no strip; it keeps its view, drafts and width.
  * **What unfolds it**: asking for something in it, such as the Activity, Topos or Run view, a ticket from the pipeline, or a lane's **Merge** confirm step. An agent's question, selecting another terminal, opening a lens and starting a merge with the undo window on leave it folded.
  * **While folded**: the toggle shows the amber waiting dot while the selected terminal has a question or a permission request waiting, the Merge undo toast shows at the window's bottom right corner, and a lens runs to the window's edge.
  * **Praxis Builder**: its stage tab unfolds the companion for the Inspector view and folds it back on leaving, unless you changed it meanwhile.
  * **Saved**: your own choice is kept in `localStorage` beside the width (`src/slices/companion/companionPrefs.ts`); the builder's unfold is not.
* **Still open**: dragging the divider past its minimum to fold, and a floor for the stage's width when the window is narrow.

### 14. Edit a swarm, for example add an agent to it

* **Current Behavior**: There is no way to edit a swarm once it exists. A launched swarm is only the terminals it opened: Quay keeps no record of which terminals belong to it, so you cannot add an agent to a running swarm, remove one, or change its layout. In the Swarm builder, a saved custom swarm opens in the form and can be changed and saved with **Update**, but a built-in preset cannot be changed at all.
* **Proposed Enhancement**: Let the operator add an agent to a swarm that is already running, and later remove one or change the layout. The new agent should get a role prompt like its teammates, and the existing agents should learn it has joined, since each role prompt names its teammates. Built-in presets could open in the form as a copy, so adding an agent to one saves a new custom swarm.
* **Open questions**: Quay first needs a record of a launched swarm (its name, members and layout) that survives a restart. How an existing agent hears about a new teammate (a message over the A2A bus, or nothing) needs a decision. A 2x2 grid has four panes, so a fifth agent needs another layout or a rule for where it goes.

### 15. Hide a project in the Projects panel, and show it again later [COMPLETED ✅]

* **Implementation**: Built from spec #1183 in PRs #1194, #1229, #1230, #1231 and #1234, with follow-ups #1233, #1243, #1246 and #1248. **Hide project** sits in the project menu just before **Remove project…** and takes the project out of the Projects panel at once, with no confirmation; the announcement region says "Hid {name}. Show it from the hidden list at the bottom of the panel." The project keeps its views, settings and place in the project order, and its saved `hidden` flag keeps it hidden between launches; a file from an earlier version loads every project as not hidden. A "N hidden" button with `aria-expanded` sits at the bottom of the project list while any project is hidden, starts folded at every launch, and lists the hidden projects in project order, each with **Show**, which puts the project back in its anchored place without selecting it. Moving and dragging go by the visible projects, and a hidden project moves with the visible project above it (`anchoredOrder` in `src/slices/workspace/projectVisibility.ts`, which holds every rule about hidden projects). The backend's `set_project_hidden` refuses to hide a project while a terminal runs or a Group chat room is live in its folder, one of its worktrees or a folder inside either, and names what runs, for example "2 running terminals, 1 live Group chat"; the menu item is off with the same words as its hint. Dormant terminals don't block a hide and stay saved. Hiding the selected project opens the first visible project whose folder can be used, and with none left the stage says "Every project is hidden. Show one from the bottom of the Projects panel, or add a project."; Quay never opens a hidden project at launch. Starting a terminal, relaunching one, handing a Group chat plan to a terminal or opening a Group chat room in a hidden project or one of its worktrees shows it again through `show_for_work`, and the panel reloads on the `project-list-changed` event. The Open Project dialog marks a hidden project's folder "Hidden in Quay, Open shows it", and **Open**, from the folder browser or **Recent**, shows the project and then switches to it. A hidden project, its worktrees and its terminals leave the command palette and the module bar's terminal status list, and its terminals are never Other Terminals. Quay makes no ticket pipeline reads and no worktree listing for a hidden project, offers it no action cards, and leaves its cards out of the limit of 10 and out of the judgment of whether a card is gone, so hiding and showing write nothing to the card record; a shown project's cards wait for a fresh read.
* **Changed from spec #1183**: A hidden project saves the folders of its worktrees, from when it was hidden, as `hidden_worktrees`, and forgets them when it is shown (#1243). Quay lists no worktrees for a hidden project, so without them a terminal in a worktree outside the project's folder belonged to no project after a restart. `show_for_work` checks the saved folders before it asks git. The saved list excludes the project folder and the repository's main worktree (#1246). When a hidden project and a visible one claim the same folder at the same depth, as when a hidden repository's worktree is also a project of its own, the visible project wins, and depth uses the normalized path (#1233).
* The [release-build walkthrough](https://github.com/seanrobertwright/Quay-2/issues/1189#issuecomment-7470231440) verified the feature in Quay. It found that the empty stage kept saying "Every project is hidden" after a project was shown. #1248 fixed the message and added regression tests. The companion's terminal link resolution (`useTerminalLinks`) still reads a hidden project's repository details.

### 16. A mute button in the status bar for audio notifications [COMPLETED ✅]

* **Implementation**: A speaker button at the right end of the status bar, after today's spend (`src/slices/shell/StatusBar.tsx`), mutes and unmutes both chimes in one click. It turns the saved `soundChime` setting off and on, so it always agrees with **Sound chime** in **Settings → General** and with the command palette's `Preferences: Sound chime`, and Quay stays muted across launches until it is unmuted. The chime volume is kept while muted. The button stays grey in both states, shows a crossed-out speaker while muted, and keeps the label **Mute chimes** with `aria-pressed` saying whether Quay is muted; its tooltip says which. Unmuting plays no chime.
* **Decided (2026-12-06)**: No separate session mute and no new palette command. A hidden status bar shows nothing else; Settings and the command palette remain the way to see and change the setting.

### 17. Scroll arrows on the session tabs [COMPLETED ✅]

* **Implementation**: While the stage tab bar's tabs don't fit (`src/slices/stage/useTabScroll.ts`, with its rules in `tabScroll.ts`), an arrow shows at each end of the strip, named **Scroll tabs left** and **Scroll tabs right** and disabled at its own end. A click brings the next hidden or cut-off tab fully into view, whatever its width, and holding the arrow repeats that. An edge with tabs hidden past it fades, the mouse wheel over the strip scrolls it sideways, and the scrollbar that used to show under the tabs is gone. The current tab comes into view when it changes and stays there as the bar changes size, until you scroll away from it. With reduced motion the strip jumps instead of gliding.
* **All tabs**: The list button this entry left open was built too. **All tabs**, after the right arrow, shows with the arrows and lists the terminal tabs and then the tool tabs, with the current one checked. Choosing one brings it to the front. It doesn't close tabs.
* **Waiting tabs**: A tool tab that waits on you while out of view puts an amber dot on the arrow that leads to it, and its row in **All tabs** says "waiting on you".

### 18. Expand all and Collapse all in the Projects panel header

* **Source**: Idea log, 2026-12-06.
* **Current Behavior**: Each project card in the Projects panel folds and unfolds on its own chevron (`collapsedProjects` in `src/slices/rail/ProjectsPanel.tsx`). There is no way to fold or unfold every project at once. The folded state lives in component state only, so it is not saved between launches.
* **Proposed Enhancement**: An **Expand all** / **Collapse all** button in the panel header beside **Workspaces**, which folds or unfolds every project card in one click. It shows **Collapse all** while any project is expanded, and **Expand all** once every project is folded. Matching **Expand all projects** and **Collapse all projects** commands could go in the command palette.
* **Open questions**: Whether worktree lists, which start folded on their own unless a worktree holds a terminal (`collapsedWorktrees`), follow the same button. Whether the folded state should be saved between launches, which would make the button more useful.

### 19. Group chat: the handoff remembers Skip (YOLO) mode [COMPLETED ✅]

* **Source**: Idea log, 2026-12-06, which asked for the handoff to default to Skip.
* **Implementation**: **Run in one terminal**'s picker (`src/slices/group-chat/HandoffPicker.tsx`) opens on the permission mode the project's last handoff used, and on **Interactive Approvals** in a project with none on record (`handoffMode.ts`). A project's worktrees share its mode. When it opens on Skip, the picker shows its usual warning and says why Skip is chosen. Only a handoff that went through is remembered, and one on Interactive Approvals takes the project off Skip again. See [Handoff](docs/features/group-chat.md#handoff).
* **Decided (2026-12-28)**: Not always Skip, so nobody starts there without having chosen it in that project. Spec #882 contradicted itself here: the mode was to be the one a new terminal of the CLI would get, which is Skip, and also never Skip.
* **Not affected**: **Submit as Machina work orders**, and PiG, which has no mode to choose: a handoff to a PiG seat neither uses nor changes the remembered mode.

---

## 4. Notebook Ideas (added 2026-11-07)

Two notebook pages, kept in `.ideas/`. The numbers are the notebook's own.

### Ideas to explore

* **1.** **Praxis server, with a backend UI and an Android app.** It reads as a
  server that lets Quay be reached away from the desk. Idea 3 no longer
  waits on it: map #1438 plans the phone app to connect straight to Quay on
  the PC. The server itself is not planned.
* **2.** **Agentic group chat.** Create an orchestrated "chat room" for agents. The
  user picks how many agents and states the problem, and a chat-room window
  opens so the user can watch. Example: ten agents asked to "recommend
  improvements to the codebase".
  * The orchestrator opens with "OK team, how do you suggest we approach
    this problem?"
  * Every agent recommends how it would tackle the problem.
  * The team reaches consensus and begins the work.
  * Builds on the A2A bus and the Tri-Agent Council preset.
  * Built as Group chat (spec #882); see the status overview. The team doesn't
    begin the work on consensus: the operator approves the plan at a gate first.
* **3.** **Quay mobile app for Android, built with Tauri.** Quay's core is Windows
  ConPTY terminals, so a phone app is a remote client for a desktop Quay.
  Being planned in map #1438, charted 2026-12-26, as a companion app: agents
  keep running on the PC, and the phone connects to Quay there directly, on
  the same Wi-Fi or over the operator's own private network, with no server
  like idea 1 and no cloud service. The map chose Kotlin with Jetpack
  Compose, not Tauri. Its spec and build tickets are not written yet (#1452).
* **4.** **GitKraken-like functionality ("GitKraken in Quay", or GiQ).** Done as
  Topos; see the status overview.
* **5.** **Observability in Quay.** May belong to AI-WS-SDK: the SDK provides the
  framework and Quay does the implementation. Plan it with the AI-WS-SDK
  side, now that idea 6 gives Quay logs to observe.
* **6.** **Debugging and logging of errors: error logs.** Done in #498; see
  the status overview. Quay used to log only to stdout, which a packaged
  Windows app never shows, and `panic = "abort"` left no message.

### Features

* **7.** **Open-project dialog: double-click opens a folder, not the project.**
  Done in #512; see the status overview.
* **8.** **A context menu for each area.** Done in spec #506 (tickets #507 to
  #511); see the status overview.
* **9.** **Run PowerShell with administrator privileges.** An elevated process
  cannot run inside a terminal owned by a non-elevated Quay, so this needs
  an elevated helper and a clear marker on elevated panes. Treat it as a
  security feature and design it before building.
* **10.** **Drag and drop.** Projects should be draggable, and so should terminals.
   Reordering projects by drag is done (#853); see the status overview. Still
   open: dragging terminals between panes or worktrees, which needs a decision
   on what a drop changes.
* **11.** **An attention queue.** Done in spec #527 (tickets #529 to #533); see
   the status overview.

---

## 5. Idea Log (added 2026-12-06)

From `.ideas/2026-12-06 - Idea log.md`. Its two enhancements are enhancements 18
(Expand all / Collapse all) and 19 (Group chat handoff remembers Skip) above.
Its two bugs follow. The log listed no new features.

### Bug 1. Group chat seats don't debate each other [DEBATE ROUND COMPLETED ✅]

* **Implementation**: Built from spec #1207 in PRs #1253, #1254, #1274, #1276,
  #1278 and #1280, with follow-up #1282, as the **Debate round**: a checkbox in
  the New Group chat dialog, off by default, which presets and **New Group chat
  from this record** carry. A room with it on runs one **Debate** between
  Proposals and the first Synthesis. Each participant gets the other seats'
  proposals and writes one reply, of at most 300 words, to one or two of them,
  each under a `## To <seat name>` heading. Only the Synthesizer reads the
  replies, and it is asked to end round 1's draft with a **Debate outcome**:
  the objections that changed the draft and those still unresolved. See
  [The Debate](docs/features/group-chat.md#the-debate).
* **How the open questions below were settled**: The Debate has no cap or
  budget of its own. It runs once, with one turn per participant, under the
  room budget's usual pause, so a room with `p` participants and a round cap of
  `r` runs at most `2p + r × (p + 1) + 1` turns before its gate. A seat answers
  one or two seats of its choice, not every seat. The stream shows the Debate
  as a phase card whose tiles each name the seats answered, with no threads and
  no quoted replies.
* **Pilot result**: The pilot in #1214 kept the option *experimental*. The
  Debate improved the round 1 draft in all three problems, but in one problem
  the plan at the gate was worse than without it. See
  [the result](https://github.com/seanrobertwright/Quay-2/issues/1214#issuecomment-7677036326). It stays off by default.
* **Report**: Agents in a Group chat don't really talk to each other. Each one
  answers the prompt and sends it back to the Synthesizer, which merges the
  answers. There should be much more interaction among the agents themselves,
  so they can debate the ideas they share.
* **Design without the Debate round**: This is how spec #882 was built, not a
  defect in it, and how a room still runs with the Debate round off.
  Proposals are written in parallel and no seat sees another's answer. The
  Synthesizer merges them into a draft, and every seat then reviews only the
  draft, with an `AGREE` or `OBJECT` verdict. Seats never answer one another
  directly. See [the Group chat feature page](docs/features/group-chat.md).
* **Proposed change**: Add a debate phase between Proposals and Synthesis in
  which each seat reads the other seats' proposals and replies to named seats:
  rebuttals, questions and points it concedes. Run one or more rounds of it
  before the Synthesizer merges. It could be a room option, so a quick room
  keeps today's flow.
* **Open questions**: Debate rounds multiply turns and spend, so they need
  their own cap within the room budget. Whether seats reply to every other
  seat or only to the ones they disagree with. How the stream shows replies
  between seats, for example threads or quoted replies on each tile.

### Bug 2. The attention queue shows Waiting while an agent is still working [COMPLETED ✅]

* **Report**: The attention queue and the agent status still show the wrong
  state. For example, while a shell command or subagents are running, a
  terminal shows as waiting on the user when it should show **Working**. This
  needs a thorough investigation.
* **Where to look**: Status comes from the agent's hook events
  (`apply_event` in `src-tauri/src/slices/bridge/routes.rs`). Two leads, not
  yet confirmed:
  * `apply_notification` in `src-tauri/src/slices/pty/manager.rs` sets
    **Waiting** for every notification type except `idle_prompt` and
    `auth_success`, so any other notification Claude Code sends during a long
    tool call reads as a question for the user.
  * A turn can end while a background shell or a background subagent is still
    running, so Quay may treat the terminal as waiting on you while work goes on.
* **Next step**: Reproduce it with a long-running shell command and with a
  background subagent, record the hook events Quay receives in each case, and
  write a failing test before fixing.
* **Fixed**: Built as P24 from spec #1176 in PRs #1244, #1250, #1252 and
  #1255. See [Agent status](docs/features/agent-support.md#agent-status).

---

## 6. Priority Recommendation

Re-prioritized 2026-11-28, after the attention queue, context menus and
open-project double-click were done. P1 came first because it was critical
and small; it was done the same day in #845, P2 after it in #848, P3 in #852, and P4 next. P6
was done out of turn in #853. All five keep their rows so the other numbers stay
the same. P7 was closed without being built: the panel's divider and fold button
were judged not needed once the companion could fold (#861). P5 was completed in #1091
on 2026-12-05. P14 was done out of turn as action cards and shipped in
v0.11.0 on 2026-12-06. P21 was done out of turn on 2026-12-06. P25 was built
out of turn as the Group chat Debate round, finished on 2026-12-09, and stays
experimental after its pilot, #1214 ([result](https://github.com/seanrobertwright/Quay-2/issues/1214#issuecomment-7677036326)).
P24, the attention queue bug, was fixed out of turn from spec #1176, which
closed on 2026-12-08. P11 shipped as polling from spec #1236, which closed on
2026-12-11; its webhooks and fetch on push were deferred. P13 was done out
of turn as the Files section from spec #1310, on 2026-12-13. P26 was done out
of turn on 2026-12-14. P15 was done out of turn as the System One connection
from spec #1342, which closed on 2026-12-17. The Android app of P19 is being
planned in map #1438, with no Praxis server before it. P8 was done as the
Chord prefix setting. P23 and P27 were done out of turn on 2026-12-28. P16 is
the next unfinished priority.
The next items are the quickest to build: each is a small first step on code
that already exists. The rest are ranked by value against effort. Effort is
S, M or L.

| Priority | Feature | Effort | Why this rank |
| :--- | :--- | :--- | :--- |
| **P1** ✅ | **Source control follows the selected project** (enhancement 10) | S | **Done in #845.** The module clears the old lists at once, shows a loading message with the new repository's name, and starts loading on the switch even while the module is closed. Now shows P9's `connecting` thinking orb while loading. |
| **P2** ✅ | **Start the app maximized** (enhancement 5) | S | **Done in #848.** A one-line window setting in `src-tauri/tauri.conf.json`. Remembering the last size and position comes later. |
| **P3** ✅ | **Wider panel minimum** (first step of enhancement 8) | S | **Done.** Raised `PANEL_WIDTH` in `src/slices/shell/ModulePanel.tsx` from 280 px to 340 px, matching `MIN_COMPANION_WIDTH`, so the Projects panel header fits **Add**. |
| **P4** ✅ | **Refresh button on every GitHub view** (part of enhancement 11) | S | **Done.** Shared `RefreshButton` on Source control (and the open PR count badge), companion **Pull request** and **Ticket** views (with **Retry** on initial load failure), **Diff lens**, and each project's **Projects** panel ticket pipeline. |
| **P5** ✅ | **Daily spend alert** (first step of spend budget caps, enhancement 4) | S | **Done in #1091.** **Daily spend limit** in Settings → General colours the status bar's spend and raises a **Waiting on you** item and the attention chime once per UTC day when today's Claude spend reaches it; a saved marker prevents a restart from repeating the chime. Per-session caps and pausing come later. |
| **P6** ✅ | **Reorder projects by drag** (first step of drag and drop, idea 10) | S | **Done in #853.** Drag a project's header row, or use **Move up**, **Move down**, `Alt+Up` and `Alt+Down`; the backend's project list is the saved order. Dragging terminals comes later. |
| **P7** ✅ | **Resizable, collapsible panel** (rest of enhancement 8) | S–M | **Closed, not built.** Judged not needed: the companion folds instead (#861, enhancement 13), which gives the stage its width. The panel stays fixed at 340 px. |
| **P8** ✅ | **Configurable chord prefix** (first step of the shortcut manager, enhancement 3) | S–M | **Done as the Chord prefix setting.** **Chord prefix** in Settings → General picks `Ctrl+Shift+B` (the default), `Ctrl+B`, `Ctrl+A`, `Alt+Q` or `Ctrl+Space`; every shortcut hint names the picked prefix, and a second press of any prefix but the default goes to whatever has focus. See [Chord prefix](docs/reference/shortcuts.md#chord-prefix). Per-key re-mapping comes later. |
| **P9** ✅ | **ThinkingOrbs loading indicators** (enhancement 12) | M | **Done.** Faithful TypeScript/canvas port of all nine designs in `regular` (64 px) and `small` (20 px) sizes (`src/slices/thinking-orbs/`) with a shared rAF clock, MIT attribution, grayscale dark/light ink, offscreen/hidden pausing, and reduced-motion still frame. Wired across Source control, Companion, agent working states, modals, Topos, and Praxis Builder. |
| **P10** ✅ | **Settings dialog** (enhancement 7) | M | **Done.** Dedicated two-column instant-apply Settings dialog (`src/slices/shell/SettingsDialog.tsx`) opened from the module bar, `Ctrl+,`, or Command palette; moves all app-wide preferences, chime volume & tests, live pie preview, Antigravity Connect, Token spend, Logs folder, and Check for updates out of the Project panel and `TokenSpendModal`, leaving the Project panel to the selected project. |
| **P11** ✅ | **GitHub views update themselves** (rest of enhancement 11) | M–L | **Done as polling** from spec #1236 in PRs #1279, #1287, #1288, #1289, #1291 and #1292, with follow-ups #1295 and #1298: Quay checks the selected project through `gh` every 15 s in front and every 60 s when visible but not in front, and not at all while minimized. See [Polling](docs/features/github-integration.md#polling). Map #1157 scoped P11 to polling; it deferred the `gh webhook forward` supervisor with its **Live** marker, and a background `git fetch` on push, which are not scheduled. |
| **P12** ✅ | **Status bar** (enhancement 6) | M | **Done.** Full-width 26 px status bar along the bottom edge of the window (`src/slices/shell/StatusBar.tsx`) with selected project & branch, Archon health (`archon_check_health`), Waiting on you count, and today's spend; toggled in Settings → General, Command Palette, or right-click **Hide status bar**, hiding the module bar's duplicate spend ticker while shown. P5 daily limit colours are wired (#1091); agent usage/rate-limit meters and plugin items remain follow-ups. |
| **P13** ✅ | **File explorer** (enhancement 9) | M | **Done as the Files section** from spec #1310 in PRs #1320, #1321, #1322, #1323, #1324, #1325 and #1329: a folded card section in each project card that shows the folder of the card's selected row, the project's or a worktree's, as a tree. Folders list a page at a time, entries git ignores are dimmed, links are never followed, a file opens in VS Code, and expanded folders update live. See [the Files section feature page](docs/features/files-section.md). |
| **P14** ✅ | **Visual "What's Next?" Pipeline Runner** | M | **Done as action cards** in v0.11.0 (spec #1108, PRs #1122 to #1135): **Implement ticket** and **Review changes** cards in the Projects panel, sent on the operator's click, with a card record and `pnpm cards:report`. Judging v1 is #1121, due on or after 2027-01-03. See [the Action cards feature page](docs/features/action-cards.md). |
| **P15** ✅ | **"System One" Laya Process Supervisor** | M | **Done as the System One connection** in v0.12.1, from spec #1342 in PRs #1354, #1355, #1356, #1360, #1361, #1362, #1366 and #1367: one app-wide choice of backend (local only by default), a Local-only project mark, a `laya-serve` that Quay runs and restarts or adopts, the Jev key in Windows Credential Manager, a status bar item and a System One part of Settings → Connections. No Quay feature calls System One yet, and the `quay_system_one_eval` MCP tool is not built. |
| **P16** | **Administrator PowerShell** (idea 9) | M–L | Needed for admin tasks such as the kill audit, but a security boundary; design first. |
| **P17** ✅ | **Agentic group chat** (idea 2) | L | **Built as Group chat** from spec #882: a read-only deliberation in a stage tab with fixed phases, a round cap, a room budget and a gate the operator decides at. See [the Group chat feature page](docs/features/group-chat.md). |
| **P18** | **Observability** (idea 5) | L | Cross-repo with AI-WS-SDK; the error logs it builds on are done. |
| **P19** | **Praxis server** (idea 1) and **Android app** (idea 3) | L | Largest scope. **The Android app is being planned** in map #1438, charted 2026-12-26, as a companion app in Kotlin with Jetpack Compose that connects straight to Quay on the PC, on the same Wi-Fi or over the operator's own private network, so it no longer waits on a server. Its spec and build tickets are not written yet (#1452). The Praxis server is not planned. |
| **P20** | **Edit a swarm** (enhancement 14) | M–L | Added after the ranking above, so it sits last rather than by value. Quay first needs a saved record of a launched swarm; adding an agent to it then builds on the swarm builder's form and the A2A bus. |
| **P21** ✅ | **Hide and show projects** (enhancement 15) | S | **Done** from spec #1183 in PRs #1194, #1229, #1230, #1231 and #1234, with follow-ups #1233, #1243, #1246 and #1248. **Hide project** in the project menu, a "N hidden" line with **Show**, a saved hidden flag, and no hide while a terminal runs or a Group chat is live; starting work in a hidden project or opening it from the Open Project dialog shows it again. A hidden project leaves the command palette and the terminal status list, and gets no background reads and no action cards. |
| **P22** ✅ | **Mute button in the status bar** (enhancement 16) | S | **Done.** A speaker button at the right end of the status bar (`src/slices/shell/StatusBar.tsx`) that turns the saved **Sound chime** setting off and on, with `aria-pressed` and a crossed-out speaker while muted. The chime volume is kept, and Quay stays muted across launches until unmuted. |
| **P23** ✅ | **Scroll arrows on the session tabs** (enhancement 17) | S | **Done.** While the tabs don't fit, an arrow at each end of the strip scrolls one tab at a time and repeats while held, clipped edges fade, the mouse wheel scrolls sideways, and **All tabs** lists every tab in a menu. A tab waiting out of view marks the arrow that leads to it. |
| **P24** ✅ | **Attention queue shows Waiting while an agent works** (Bug 2) | S–M | **Done** from spec #1176 in PRs #1244, #1250, #1252 and #1255. A Claude Code terminal shows Waiting only for a permission request or a notification type that means you must act, and another agent's work in the same terminal no longer ends it. A terminal whose turn has ended while its background subagents still run reads Working. See [Agent status](docs/features/agent-support.md#agent-status). |
| **P25** ✅ | **Group chat seats debate each other** (Bug 1) | M–L | **Built as the Debate round** from spec #1207 in PRs #1253, #1254, #1274, #1276, #1278 and #1280, with follow-up #1282: one optional Debate between Proposals and the first Synthesis, off by default. It stays *experimental* after the pilot, #1214, which found it improved the first draft every time but made one gate plan worse; see [the pilot's result](https://github.com/seanrobertwright/Quay-2/issues/1214#issuecomment-7677036326). See [The Debate](docs/features/group-chat.md#the-debate). |
| **P26** ✅ | **Expand all / Collapse all projects** (enhancement 18) | S | **Done**: one header button in `ProjectsPanel.tsx` toggles every project's fold state at once. |
| **P27** ✅ | **Group chat handoff remembers Skip** (enhancement 19) | S | **Done.** The handoff picker opens on the permission mode the project's last handoff used, and on Interactive Approvals until one there used Skip. |

Done and removed from the ranking: the Archon & SDD Graph Inspector, session
scrollback persistence, GitKraken-like functionality and the dual-pane diff
and conflict resolver (both Topos), error logs with panic capture (#498), the
attention queue (#527), and context menus with the open-project double-click
(#506, #512).
