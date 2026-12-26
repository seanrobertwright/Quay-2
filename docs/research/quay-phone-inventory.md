# What in Quay already backs see, know, read, reply and start

Research for #1442, a ticket on the Quay for Android v1 map #1438. Read from `origin/master` at
commit `41e6e45b` on 2026-12-26. Nothing was run; every claim comes from the source.

Each claim is tagged where it matters:

- **[read]**: read in the named file and symbol.
- **[inferred]**: follows from what was read, but no code states it or tests it.

Sizes in the tables use one scale:

- **Small**: a Rust function that does the job exists and needs a new caller.
- **Medium**: the parts are in Rust, but a new piece of Rust state, a new event or a new route must
  join them.
- **Large**: the behavior exists only in the webview, or nowhere, and must be built in Rust.

## Short answer

Most of what a phone needs is already held in Rust, because the bridge slice's own routes (the
event-bridge plugin, the MCP server, the A2A router) need it there. The list of terminals, each
agent's status, pending permission requests, agent surfaces, PTY output with a sequence number, PTY
input and the spawn path are all Rust state behind `#[tauri::command]` handlers.

These things are not ready:

1. **Nothing leaves the PC.** The only listener binds `127.0.0.1`, refuses any `Host` that is not
   loopback, and knows only per-terminal tokens. There is no caller that is not a terminal.
2. **Changes reach one consumer.** Every change is sent with `WebviewEvents::emit` to Quay's own
   webview. No other subscriber exists, and some changes (a terminal opened, closed or renamed)
   send no event at all, because the webview that asked for them already knows.
3. **The attention queue is a webview reducer.** What "waits on the operator" is merged in
   `src/slices/attention/attentionQueue.ts` from several Rust sources. Rust holds every source but
   not the merged list.
4. **There is no audit log.** The `audit` slice is a pre-PR diff scanner. Nothing in Quay records
   who typed into a terminal.

## See: projects, terminals, agents and status

### Where the lists live

| Thing | Rust home | Command | Change event | Notes |
| --- | --- | --- | --- | --- |
| Projects | `WorkspaceManager` (`src-tauri/src/slices/workspace/manager.rs`), saved in `workspaces.json` in the data folder | `list_projects`, `get_active_project` | `project-list-changed` (`PROJECT_LIST_CHANGED_EVENT`), sent only by `show_project_for_work` | `Project` has `path`, `name`, `hidden`, `env_vars`, `default_flags`. The webview refreshes its own copy after its own add, remove, hide and reorder calls. |
| Terminals | `PtyManager::terminals_info` (`src-tauri/src/slices/pty/manager.rs`), saved in `sessions/sessions.json` | `list_terminals` returns `Vec<TerminalInfo>` | none for opened, closed, renamed or linked | A terminal restored from `sessions.json` and not relaunched is listed with status Exited (`restored_terminal`, `PtyManager::running_terminal_folders` doc). |
| Agents | The same list, filtered | none of its own | none | An agent is a terminal whose `RunKind::is_agent` holds; a peer on the A2A bus is one whose `TerminalInfo::bus_level` is not `None`. The MCP tool `quay_list_agents` (`src-tauri/src/slices/orchestrator/mcp.rs`) already builds this list in Rust, scoped to the caller's project. |
| Worktrees | none held; read from git on request | `list_git_worktrees` | none | Kept in the webview as `projectWorktrees` in `useWorkspace`. |

**Which terminal belongs to which project is worked out in the webview.** [read] A terminal carries
only `project_path`, which may be a project folder, a worktree folder or a folder inside either.
`statusRows` in `src/slices/shell/terminalStatus.ts` maps each terminal to a project from the
project list and the worktree lists, and drops the terminals of hidden projects. Rust's
`Project.terminal_ids` and `last_viewed_terminal` are not kept up: `WorkspaceManager::associate_terminal`
has no caller outside a test. Rust does have the comparison itself, `same_project`, used by
`quay_list_agents`.

### Where status is computed

Status is computed and held in Rust. [read] `TerminalInfo::claude_status` is a `ClaudeStatus`:
Starting, Working, Waiting, Idle, Exited or Unknown. It is written only through
`TerminalInfo::set_claude_status`, which also moves `status_since`. The ticket's "finished" is Idle:
the turn ended and the agent sits at its prompt. The webview calls an Idle agent terminal "ready".

What moves it, all in `PtyManager`:

- `apply_agent_event`, `apply_subagent_turn` and `apply_notification`, from the event-bridge
  plugin's events on `POST /v1/events` (`apply_event` in `src-tauri/src/slices/bridge/routes.rs`),
  and from the envelopes Quay makes itself for an OpenCode terminal
  (`src-tauri/src/slices/bridge/opencode.rs`).
- `apply_turn_report`, from OSC 7501 sequences in the PTY output of Antigravity and Codex
  (`TurnReader::for_launch` in `src-tauri/src/slices/pty/osc7501.rs`).
- `show_trust_question`, from reading the screen for a folder-trust question.
- `wait_on_card` and `answer_card`, around a permission request Quay itself asks about.
- `apply_first_output_status`, `check_plugin_silence` and `exit_launch`, for start, plugin silence
  and exit.

Each change is sent to the webview as `terminal-status` with a `TerminalStatusPayload`
(`terminal_id`, `claude_status`, `status_since`, `plugin_hint`), and an exit as `terminal-exited`.
`PtyManager::set_status_watcher` gives one in-process subscriber a call on some changes; it is
taken by the A2A router in `src-tauri/src/lib.rs`, and its doc says it does not fire for changes
made on the bridge's event route.

`TerminalInfo` also holds `task_title`, `current_tool`, `name`, `auto_approved_count`, `exit_code`,
`live_mode`, `link` and `created_at`. Rust updates `task_title` and `current_tool` itself
(`update_task_title`, `update_current_tool`) but sends no event for them: the webview derives the
same values a second time from `bridge-event` in `useWorkspace`.

### What is only in the webview

- The terminal list as shown: `useWorkspace` keeps `terminals` in React state, seeded from
  `list_terminals` and patched from events and from the results of its own commands. A terminal
  opened by anything other than the webview would not appear until the next `list_terminals`. [inferred]
- The dot a terminal shows (`terminalDot`, `dotStatus`): status overlaid with the attention queue.
- `tool_detail`, the short argument beside the current tool.
- Project grouping, hidden-project filtering and the "Other Terminals" group (`statusRows`).
- Which terminal each pane shows (`ProjectView`). Rust stores it through `save_project_view` but
  its doc says the frontend owns the meaning.

### Gap for See

| What exists | What is missing | Size |
| --- | --- | --- |
| Project list, terminal list and status in Rust, each behind a command | A caller other than the webview | Small |
| `terminal-status` and `terminal-exited` | A subscriber other than the webview; events for a terminal opened, closed, renamed, retitled or given a new tool | Medium |
| `same_project`, `list_git_worktrees` | Terminal-to-project grouping in Rust, with hidden projects | Medium |

## Know: every signal that an agent needs the operator

| Signal | Where it is raised | Rust state | Sent to the webview as | How the desktop shows it |
| --- | --- | --- | --- | --- |
| Permission request Quay asks about | `handle_permission` and `decide_permission` (`bridge/routes.rs`), from Claude Code's event-bridge plugin on `POST /v1/permission`, when the terminal's `live_mode` is Normal and the tool is not allowed for the session | `BridgeState::pending_permissions`; status Waiting through `wait_on_card` | `permission-requested`, then `permission-resolved`; listed again by `get_pending_permissions` | A Quay card in the companion's Activity view, a Waiting on you row in the Agents panel, an amber dot, the attention chime (`useBridgeEvents`) |
| Permission prompt inside the terminal | `PtyManager::apply_notification`, for the types in `BLOCKING_NOTIFICATIONS` (`permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`, `quota_auto_resume_stale`, `agent_needs_input`); `permission.requested` in `apply_agent_event`; OSC 7501 `blocked` for Antigravity and Codex | Status Waiting, with the waiter in `PluginWatch` | `terminal-status`, and the event itself as `bridge-event` | A blocked item made from status (`statusItem`), the attention chime on a blocking `attention.notification` (`useWorkspace`) |
| Folder-trust question | `PtyManager::trust_question_hook`, which reads `ScreenKeeper::visible_text` after each chunk against `TrustQuestion::of` (Claude Code, Codex, PiG). Antigravity reports its own as OSC 7501 `blocked` | Status Waiting, with the status underneath kept in `TerminalInfo::status_under_trust_question` | `terminal-status` | A blocked item made from status. Quay never answers it (`trust_question.rs` module doc) |
| `quay_ask`, `quay_review` | `SurfaceTools::call` (`src-tauri/src/slices/surface/tools.rs`), reached from `handle_mcp_request` on `POST /mcp` | `SurfaceStore`, read as `SurfaceRecord` with `asks: true` and no `answer` | `surface-check`, then `surface-changed`, `surface-removed`; listed again by `surface_list` | The companion's Surface view for `quay_ask` (place `companion`), a stage tab for `quay_review` (place `tab`), a surface item in the queue |
| Idle after a turn | `turn.completed` in `apply_agent_event`; OSC 7501 `done` or `idle` in `apply_turn_report` | Status Idle | `terminal-status`; `bridge-event` with `turn.completed` | A ready item, the completion chime (`playTurnCompletedChime` in `useWorkspace`, on `bridge-event` only) |
| Exited | `exit_launch`, `report_exit` | Status Exited, `exit_code` | `terminal-exited` | Exited dot; the terminal's queue items go |

The ticket named trust prompts, permission prompts, `quay_ask`, `quay_review` and idle. Other
kinds join the same queue on the desktop and are outside the v1 jobs: a waiting Group chat room, the
daily spend alert, and `quay_surface` raw surfaces that ask.

**The merge is in the webview.** [read] `attentionItems` in
`src/slices/attention/attentionQueue.ts` builds the one list, and `useAttentionQueue` feeds it. Its
rules, none of which exist in Rust:

- A terminal with a pending permission request or an asking surface gets no status item; the
  request or surface stands for it.
- Blocked items come before ready ones, each oldest first.
- A permission item's waiting time is when the webview heard of it (`Date.now()`); Rust keeps no
  time on a pending request. A status item uses `status_since`, which Rust does keep, and a surface
  has `shown_at`.
- At most `PERMISSIONS_PER_TERMINAL` permission items per terminal are kept.
- Shells and terminals that are Starting, Working, Exited or Unknown get no item.

**No signal leaves the window.** [read] A search of `src/`, `src-tauri/src/`, `package.json` and
`src-tauri/Cargo.toml` found no OS notification, taskbar flash or badge. The desktop's only alerts
are the two chimes, played by Web Audio in the webview (`src/slices/metrics/audioChime.ts`), and
what the window draws. Whether Quay is muted is a webview preference in `localStorage`
(`readShellPrefs`).

### Gap for Know

| What exists | What is missing | Size |
| --- | --- | --- |
| Every source in Rust: `list_pending_permissions`, `SurfaceTools::surfaces`, `TerminalInfo::claude_status` and `status_since` | The merged queue in Rust, with the precedence rules above and a time on each permission request | Medium |
| `permission-requested`, `surface-changed`, `terminal-status` | A subscriber other than the webview | Medium |
| Nothing | Any alert that reaches outside the Quay window | Large |

## Read: PTY output, scrollback and a second viewer

### How output reaches the webview

[read] In `PtySession::spawn` (`src-tauri/src/slices/pty/session.rs`) a reader thread reads the PTY
in chunks, decodes UTF-8 across chunk ends (`decode_utf8_streaming`) and hands each chunk to
`OutputSink::write`. The sink does these things with it, in order:

1. feeds the screen keeper (`ScreenKeeper::feed`);
2. appends it to the terminal's raw log, `<id>.log` in the `sessions` folder;
3. appends it to an in-memory buffer under the next sequence number (`append_output`), trimmed to
   `OUTPUT_BUFFER_LIMIT`;
4. sends it as `pty-output` with a `PtyOutputPayload` (`terminal_id`, `data`, `seq`).

The log, the buffer and the send happen under one lock, so a replay and the sent chunks agree
(`OutputSink::send` comment).

### What Rust keeps

- **A raw replay buffer.** The last `OUTPUT_BUFFER_LIMIT` bytes of raw output per running terminal,
  with the last sequence number. `get_terminal_output` returns it as `TerminalOutputPayload`
  (`data`, `last_seq`, `rows`, `cols`).
- **Screen state.** `ScreenRecorder` (`src-tauri/src/slices/pty/screen.rs`) is a `vt100::Parser`
  at the PTY's real size with `SNAPSHOT_SCROLLBACK_ROWS` rows of scrollback. It follows resizes and
  the alternate screen. `ScreenRecorder::snapshot` renders scrollback and screen as text with SGR
  codes and line ends and no cursor movement, with wrapped rows joined so any width can lay it out
  again.
- **A saved screen.** `ScreenKeeper` writes that snapshot to `<id>.screen` after output pauses for
  `SAVE_AFTER_IDLE`, at least every `SAVE_AT_LEAST_EVERY`, at exit and when Quay closes.
- **A raw log on disk**, cut to `LOG_TAIL_BYTES` once it passes `LOG_COMPACT_BYTES`.

Full scrollback as the operator sees it is in the webview only: xterm.js holds `scrollback: 5000`
rows (`paneTerminalOptions`), and search and export read xterm's buffer (`exportScrollback` in
`useTerminal`).

### Snapshot, then stream: the protocol exists

[read] A pane that mounts already does what a second viewer would do (`useTerminal` in
`src/slices/terminal/useTerminal.ts`):

1. listen for `pty-output` and queue chunks;
2. call `get_terminal_output`, write `data`, note `last_seq`;
3. drain the queue, dropping any chunk whose `seq` is not above the highest seen;
4. from then on write each chunk whose `seq` is higher.

Sequence numbers carry on across a relaunch (`PtyManager::last_seq`, `PtySession::end`), so a viewer
that stays attached keeps working.

### What a second viewer would still need

- **A second subscriber.** `OutputSink` holds one `WebviewEvents`, whose delivery is a closure fixed
  when the session is spawned (`WebviewEvents::to_app` calls `AppHandle::emit`). Output goes to
  Quay's webviews and nowhere else. `WebviewEvents::to` accepts any closure, which is how tests
  capture events, so the seam is there, but no fan-out is.
- **A snapshot it can lay out.** For a running terminal `get_terminal_output` returns raw bytes with
  cursor movement, laid out for the PTY's size. The webview handles a pane that cannot be fitted by
  resizing its xterm to the returned `rows` and `cols` before the replay. A viewer narrower than the
  PTY can, in today's code, either emulate at the PTY's size and scale or scroll, or use the
  width-independent `ScreenSnapshot`. The second is not exposed for a running terminal: only
  `PtyManager::get_output` for a dormant terminal reads `<id>.screen`, and
  `ScreenKeeper` offers `visible_text` and `save_now` but no call that returns the snapshot. [read]
- **A rule for terminal queries.** xterm.js answers the program's queries (cursor position, device
  attributes and the rest of `TERMINAL_REPORTS` in `terminalReports.ts`) through `onData`, which the
  pane sends to `write_pty`. The pane drops those replies only while it replays a snapshot. Two
  live emulators on one PTY would each answer every query, so the program would get each reply
  twice. [inferred]
- **Recovery from a missed chunk.** Sequence numbers rise by one per chunk, so a gap can be seen,
  but Rust keeps no per-chunk history: the only recovery is to fetch the snapshot again. Chunks are
  sent as they are read, up to the reader's buffer size, with no coalescing or backpressure. [read]

### Gap for Read

| What exists | What is missing | Size |
| --- | --- | --- |
| `get_terminal_output` and `pty-output` with `seq` | A stream to a subscriber that is not the webview | Medium |
| `ScreenRecorder::snapshot`, kept current for every running terminal | A call that returns it for a running terminal | Small |
| The desktop pane's query handling | A rule for which viewer answers the program's queries | Medium |

## Reply: PTY input, answers and resize

### Input to a PTY

[read] `write_pty` (`src-tauri/src/slices/pty/commands.rs`) calls
`PtyManager::write_from_operator`, which runs the input watcher and then `PtySession::write`: the
bytes go to the PTY and are flushed. Nothing is recorded. The input watcher is one in-process hook,
taken by `connect_surfaces` to end a Codex call's wait on a lone Escape.

Sending a whole prompt has a home in Rust and one in the webview:

- Rust: `PtyManager::submit_prompt` types the text, pauses `PROMPT_SUBMIT_DELAY`, then presses
  Enter as a separate write, under a per-terminal lock, with an extra End key for Codex. The A2A
  router uses it. `a2a_send_prompt` with `as_user: true` reaches it as the operator
  (`A2ARouter::operator_dispatch_async`), holds the message until the target's turn ends where Quay
  can see turns end, and adds an entry to the A2A trail and the conversation history.
- Webview: `submitPromptToTerminal` (`src/slices/terminal/submitPrompt.ts`) does the same with two
  `write_pty` calls and its own wait for a new terminal's output to go quiet.

### Answering a permission request

[read] `resolve_permission(request_id, decision, reason, remember_for_session)` calls
`BridgeState::resolve_permission`, which hands the answer to the waiting `handle_permission` call
through a oneshot channel and returns an error when no agent waits any more. A pending request is
denied after `PERMISSION_TIMEOUT`. The decision is taken as a free string; the webview sends
`allow` or `deny`. The conversation history records the decision with the speaker `Operator`
(`capture::decision`).

A permission prompt drawn inside the terminal, and a folder-trust question, have no command: the
operator answers by typing into the PTY.

### Answering `quay_ask` and `quay_review`

[read] `surface_answer(terminal_id, id, revision, answer)` calls `SurfaceTools::answer`. The store
refuses an answer to an older revision, to one already answered, and to one that ended or was
withdrawn (`AnswerRefused`). An accepted answer goes back in one of these ways:

- through the open MCP call, if the agent's `tools/call` is still waiting (`Wait`, up to `WAIT`);
- otherwise typed into the terminal as one line (`typed_line`), through
  `Typist::type_in` and `A2ARouter::dispatch_to_launch`, held until the turn ends.

The answer's shape is made in the webview. [read] `collapse` in `src/slices/surface/typed/ask.ts`
builds `{ answers: [{ question, chosen, text? }] }` and `collapse` in `typed/review.ts` builds
`{ title, verdict, dropped, comment? }`, with `verdict` one of `approved`, `changes_requested`,
`rejected`. `SurfaceStore::answer` takes any JSON value: I found no check of an answer's shape in
Rust.

Other parts of a surface's life need the webview too:

- **Acceptance.** Every `quay_ask` and `quay_review` call is checked by the webview before it is
  stored: Rust sends `surface-check` and waits `VERDICT_LIMIT` for `surface_verdict`
  (`Checks::check`). With no verdict the agent's call fails with `QuayFailed::NoVerdict`. So an agent
  cannot ask at all unless Quay's webview is running. [read]
- **Content.** Rust parses the call into `Ask` or `Review` (`surface/ask.rs`, `surface/review.rs`),
  but `SurfaceRecord` keeps only `state`, the A2UI `createSurface` message that the webview's
  `expand` made from them. The store keeps the call's original arguments privately, to recognise
  the same ask sent again, and does not put them in the record. A client that is not the webview
  gets A2UI, not questions and options.

### Resize from a second, narrower viewer

[read] A PTY has one size. `resize_pty` calls `PtySession::resize`, which stores the size in
`current_size`, resizes the screen recorder and resizes the ConPTY. There is no notion of a viewer.

What follows for the desktop pane [inferred from `useTerminal` and
`src/slices/terminal/terminalResize.ts`; not run]:

- The program is told the new size and redraws for it, and ConPTY repaints its viewport at that
  width. Those bytes go to every listener of `pty-output`, the desktop pane included.
- The desktop pane's xterm keeps its own, wider size. It calls `resize_pty` only when its own
  fitted size differs from the last size it sent (`syncTerminalSize`, guarded by `lastPtySize`), so
  it does not notice that someone else changed the PTY, and it does not resize itself. It shows
  narrow output in a wide pane until its container next changes size or it is shown again.
- When it does fit again, it sends its own size, and the narrower viewer is then the one that is
  wrong.
- `createColumnResizeGuard` reconciles ConPTY's repaint with the lines the pane held before a
  column change. It arms only when the pane itself starts the resize, so a repaint caused by
  another viewer's resize would not go through it.

No Rust event announces a resize. `get_terminal_output` does report the current `rows` and `cols`.

### Gap for Reply

| What exists | What is missing | Size |
| --- | --- | --- |
| `write_pty`, `PtyManager::submit_prompt`, `a2a_send_prompt` | A caller other than the webview | Small |
| `resolve_permission`, `get_pending_permissions` | A caller other than the webview; a parser for the decision | Small |
| `surface_answer` with revision checks | The `quay_ask` and `quay_review` content in a form a client can draw without an A2UI engine; the answer shape built or checked in Rust | Large |
| `resize_pty` | A rule for one PTY with two viewers of different widths, and an event when the size changes | Large |

## Start: a new agent session in a project with a first prompt

### The command path

[read] `spawn_terminal(request: SpawnTerminalRequest)` in `src-tauri/src/slices/pty/commands.rs`:

1. makes a terminal id when the request has none;
2. merges the project's saved environment variables and default flags
   (`WorkspaceManager::get_project_settings`);
3. takes the bridge port and a new bearer token for the terminal (`BridgeState::token_for`);
4. calls `PtyManager::spawn`, which checks the folder (`parse_project_folder`: an absolute path to
   a folder that exists; it need not be a registered project), builds the command line
   (`build_command`), opens the PTY, lists the terminal and saves `sessions.json`;
5. calls `show_project_for_work`, which shows a hidden project again.

`SpawnTerminalRequest` already has the first prompt: `initial_prompt`. `launch_prompt` passes it to
the CLI as one command-line argument, in the form `RunKind::launch_prompt_form` gives: positional
for Claude Code, Codex, Pi, Kiro and PiG, a flag for OpenCode, Gemini and Copilot, and nothing for
Antigravity, Grok, Aider and the shells, where the prompt is silently dropped. It is never stored,
so a relaunch does not send it again.

The request also carries `run_kind`, `permission_mode`, `custom_flags` (free text added to the
command line), `command_text` (a command line, for a Command terminal), `env_vars`, `name`, `rows`
and `cols`. Without a size the PTY opens at the defaults in `PtySession::spawn`.

One Rust path already starts a terminal with a prompt without going through `spawn_terminal`:
`group_chat_hand_off_to_terminal` builds a `SpawnTerminalRequest` and calls `PtyManager::spawn`
itself.

### How much lives in the frontend

- **The New Terminal dialog has no prompt field.** [read] `NewTerminalModal` sends project path,
  CLI, permission mode, flags, command and name. The desktop paths that do send `initial_prompt`
  are an action card's send (`appCardPorts` in `src/App.tsx`), a swarm launch
  (`swarm_launch_prompts` then `spawn_terminal` in `useWorkspace`) and a new worktree with a prompt
  (`createWorktree` in `useWorkspace`).
- **The choices.** The list of CLIs is mirrored in both (`RUN_KINDS` in
  `src/slices/terminal/types.ts`, `RunKind` in Rust; Rust tests compare some of the derived lists with the frontend's). The model choices and
  the flags they become are constants in `NewTerminalModal.tsx` only. Which CLIs are installed is
  not known to either for terminals; `group_chat_seat_clis` checks it for Group chat seats.
- **The size.** The webview sends the last fitted pane size (`getGlobalTerminalDimensions`).
- **Showing the new terminal.** After `spawn_terminal` returns, the webview adds the returned
  `TerminalInfo` to its list, puts it in a pane and focuses it (`spawnTerminal` in `useWorkspace`).
  Rust sends no event that a terminal was listed. `LaunchEvent::Listed` exists, but launch watchers
  are in-process only. A terminal started by another caller would run, and the desktop would not
  show it until its next `list_terminals`. [inferred]
- **A prompt after start.** For a CLI with no launch-prompt form, or when the webview wants to wait
  for startup, the prompt is typed by `submitPromptToTerminal` with `awaitStartup`, which lives in
  the webview. Rust's `submit_prompt` has no wait for startup.
- **Worktrees.** Creating a worktree and starting an agent in it is two commands joined in the
  webview (`create_git_worktree`, then `spawn_terminal`).

### Gap for Start

| What exists | What is missing | Size |
| --- | --- | --- |
| `spawn_terminal` with `initial_prompt` for the CLIs that take one | A caller other than the webview | Small |
| `LaunchEvent::Listed` in process | An event that tells the desktop a terminal was opened by someone else | Medium |
| CLI list in Rust | Model choices and installed-CLI detection in Rust; a first prompt for CLIs with no launch-prompt form | Medium |

## How the bridge slice authenticates callers

[read] `src-tauri/src/slices/bridge/`:

- **One listener, loopback only.** `bind_bridge_listener` binds `127.0.0.1` on a random port, or on
  `QUAY_BRIDGE_PORT` when set. It serves plain HTTP through axum. `axum` is declared in
  `src-tauri/Cargo.toml` with no extra features, and the routes are request and response only:
  there is no WebSocket or server-sent stream, and `handle_mcp_get` answers `GET /mcp` with 405
  because the MCP server "sends nothing unprompted".
- **A check on every route.** `host_and_origin_middleware` wraps the whole router and runs
  `validate_host_and_origin`: any request with an `Origin` header is refused, and the single `Host`
  header must be `127.0.0.1` or `localhost` with an optional port. A request addressed to the PC's
  LAN or VPN address would be refused here even if the listener accepted it. [inferred]
- **A token per terminal.** `BridgeState::token_for` makes a token of two random UUIDs for each
  terminal id and keeps it in memory. It reaches the terminal's CLI through its environment
  (`set_event_bridge_env`, `set_quay_env`). `verify_token` compares in constant time. Tokens are
  not saved, so they are new each run; I found no code that removes one when its terminal closes.
- **The token is the identity.** `authenticate_mcp_caller` and `authenticate_permission` return an
  `AuthenticatedTerminal`, which only they can build. `authorize_events` requires every event's
  `tag` to be the terminal the token belongs to. The caller is always "this terminal": the scope of
  `quay_list_agents`, for one, is the caller terminal's project.
- **Unauthenticated routes.** `/.well-known/agent.json` and `/a2a/machina-praxis` take no token and
  return the Machina agent card.
- **No operator.** There is no identity for a person or a device, no pairing, no revocation list and
  no notion of a caller with power over every terminal. The operator's power comes through Tauri
  IPC from Quay's own webview, which the commands trust without a check.
- **Tests.** `security_tests.rs` runs every route of `create_router` against the loopback and
  token rules and asserts that no CORS header is sent.

`SECURITY.md` states the boundary these checks serve: browser origins and other Windows accounts
are defended against, and a process running as the operator is not.

### Gap for auth

| What exists | What is missing | Size |
| --- | --- | --- |
| An axum server, bearer tokens checked in constant time, a type that proves a caller was authenticated | A listener off loopback, transport security, a device identity, pairing, revocation, and an operator-level caller | Large |

## What the `audit` slice records

**Nothing. It is not a log.** [read] `src-tauri/src/slices/audit/` has one command,
`run_pre_pr_audit`, which scans `git status` and a `git diff` for secrets, user paths and stray
files and returns an `AuditReport`. It writes nothing to disk. The map's note that "every remote
action is written to Quay's audit log" names a log that does not exist yet.

What Quay does record, and what each could and could not hold:

| Record | Home | Holds | Kept | Fit for a remote action |
| --- | --- | --- | --- | --- |
| Error log | `src-tauri/src/slices/logging/`, `logs` folder, through `tracing` | Free text at INFO and above | `LOG_FILES_KEPT` daily files | No structure, short life |
| Surface record | `surface/daily_record.rs`, `surfaces` folder | One JSON line per surface event (`Event`: shown, updated, answered, dismissed, deleted, withdrawn, ended, function fired, rejected), without content | `DAYS_KEPT` days | Has no field for who acted. Records an answer, so a phone's answer would appear, unattributed |
| Card record | `src-tauri/src/slices/card_record/`, `cards` folder | One JSON line per action card event and per terminal link, without content | its own `DAYS_KEPT` days | Not about terminals' input |
| Conversation history | `src-tauri/src/slices/conversation_history/`, `conversation-history.sqlite` | Prompts, answers, A2A messages, permission requests and decisions, with a `speaker` | Operator-set days and bytes (`Limits`) | Holds content. A permission decision is recorded as `Operator`; an `a2a_send_prompt` is recorded through the trail listener. Keystrokes through `write_pty` are not |
| A2A trail | `A2ARouter` in memory | Messages between terminals and from the operator | Until cleared or exit | Not persisted by itself |
| Usage data | `src-tauri/src/feature_tracking/` | Feature use, when the operator leaves it on | Not read for this ticket | Not an action log |

The surface record and the card record share one writer, `DayRecord` in
`src-tauri/src/day_record.rs`: a queue of `MOST_QUEUED` items written by its own thread to one
`.jsonl` file per UTC day. Some of its properties matter for an audit log. A line past the queue's
limit is dropped and only counted in the error log (`DayRecord::send`), and old days are deleted
(`DayFiles::sort_out`).

How a remote action would be written today: it would not be. [read] `write_pty`, `resize_pty`,
`spawn_terminal`, `kill_terminal` and `resolve_permission` write no record of their own. Only a
surface answer (surface record) and a permission decision or an operator dispatch (conversation
history) leave a trace, and none of them names a device.

### Gap for audit

| What exists | What is missing | Size |
| --- | --- | --- |
| `DayRecord`, a tested daily JSON-lines writer with retention | An audit record: its line format, an actor field, the list of actions that write to it, and a decision on dropped lines and retention | Medium |

## State that exists only in the webview

Each of these would have to be held or produced in Rust before a phone could see it.

| State | Where it is now | Needed for |
| --- | --- | --- |
| The attention queue: merge, precedence, waiting times of permission requests, per-terminal cap | `attentionQueue.ts`, `useAttentionQueue.ts` | Know |
| Terminal-to-project grouping, with worktrees and hidden projects | `statusRows` in `shell/terminalStatus.ts`; `projectWorktrees` in `useWorkspace` | See |
| The live terminal list as patched by events (name from task title, tool detail, optimistic Working on an A2A delivery) | `terminals` state in `useWorkspace` | See |
| Scrollback beyond the Rust buffers, and the emulator that turns raw bytes into a screen | xterm.js in `useTerminal` | Read |
| The A2UI engine: the check that accepts a surface, the expansion of `quay_ask` and `quay_review` into A2UI, and the collapse of the operator's action into the answer | `src/slices/surface/a2ui/`, `src/slices/surface/typed/` | Know, Reply |
| What the operator has put in a surface and not sent | Webview, saved to Rust by `surface_save_unsent` per page | Reply |
| Prompt submission with a wait for startup | `submitPromptToTerminal` | Start, Reply |
| Model choices and their flags | `NewTerminalModal.tsx` | Start |
| The fitted size of each pane | `fittedTerminalDimensions` in `useTerminal` | Reply (resize) |
| Chimes and whether Quay is muted | `audioChime.ts`, `shellPrefs` in `localStorage` | Know |

## Closing table

| Job | What exists | What is missing | Rough size of the gap |
| --- | --- | --- | --- |
| See | Projects, terminals and status in Rust behind `list_projects` and `list_terminals`; status computed in `PtyManager` and sent as `terminal-status` | A subscriber that is not the webview; events for a terminal opened, closed or renamed; project grouping in Rust | Medium |
| Know | Every source in Rust: pending permissions, asking surfaces, Waiting and Idle status with `status_since`, trust question detection | The merged attention queue in Rust; any alert that leaves the window | Large |
| Read | Raw replay buffer with sequence numbers, `pty-output` stream, a vt100 screen with scrollback per terminal, the snapshot-then-stream protocol used by pane mounts | A second subscriber; a snapshot call for a running terminal; a rule for terminal queries with two viewers | Medium |
| Reply | `write_pty`, `submit_prompt`, `a2a_send_prompt`, `resolve_permission`, `surface_answer` with revision checks | `quay_ask` and `quay_review` content and answers outside the A2UI engine; a resize rule for two viewers; a record of who replied | Large |
| Start | `spawn_terminal` with `initial_prompt`, project settings merged in Rust, a Rust-only caller already (`group_chat_hand_off_to_terminal`) | An event so the desktop shows a terminal it did not open; model choices and installed-CLI detection in Rust; a prompt for CLIs with no launch-prompt form | Medium |
| Across all | An axum server with per-terminal tokens; a daily JSON-lines writer | A listener off loopback with device pairing and an operator-level caller; an audit record | Large |

## Questions this raises for the map

1. **The audit log has to be designed, not reused.** The map's scope note assumes one exists. What
   it records (keystrokes, or only prompts and decisions), whether it may drop lines, and how long
   it is kept are open.
2. **Do agent surfaces depend on the desktop window?** A `quay_ask` is refused unless the webview
   answers its check in time. If v1 expects the phone to work while the Quay window is closed to
   the tray or its page is lost, that dependency decides how reply works.
3. **Does the phone draw A2UI or typed questions?** Rust stores a surface as an A2UI message. Either
   the phone runs an A2UI renderer, or Rust keeps the checked `Ask` and `Review` beside it and
   builds the answer.
4. **One PTY, two widths.** No code decides whose size wins. This is the main open point for read
   and reply, and it needs a prototype on a real terminal, since the desktop effect above is
   inferred.
5. **How the phone learns of anything while it is not looking.** No signal leaves the window today,
   and the map rules out a hosted push gateway.

## What was not verified

- The effect of a second viewer's resize on the desktop pane is reasoned from the code, not run.
- That two emulators would both answer terminal queries is reasoned from `useTerminal`, not run.
- Whether the webview keeps answering surface checks while the window is minimized or hidden was
  not checked; `src-tauri/src/webview_recovery.rs` handles a lost page and was not read in full.
- `src-tauri/src/feature_tracking/` was not read beyond its setup in `src-tauri/src/lib.rs`.
- The Group chat, Machina, Praxis, Archon and System One slices were skimmed only for the events
  they send; the map puts them out of scope.
