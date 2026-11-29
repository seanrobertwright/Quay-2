<!-- markdownlint-configure-file
{ "MD013": false }
-->

# Research: how Group chat should run up to ten agent CLIs

Ticket: #867, on the Group chat (P17) map #866. It builds on the decisions in #869 (a Rust phase
machine runs Opening, blind parallel Proposals, then Synthesis and Review until the consensus gate)
and #870 (2 to 9 seats plus a non-voting Synthesizer; seats launch in their CLI's read-only or plan
mode where one exists, otherwise as Skip; Quay checks the git working tree after every phase).

Checked on 2026-11-29 against Quay `master` at `035df1dc`, on the research machine (Windows 11
build 26200), with these installed CLIs: Claude Code 2.1.332, Codex CLI 0.172.0, OpenCode 1.19.4,
PiG 0.5.1, Antigravity CLI (`agy`) 1.5.18.

Every number carries one of three labels:

- **measured**: timed or sampled on the research machine for this note, with the run count;
- **documented**: stated by the CLI's own docs, help text or source;
- **estimated**: arithmetic or inference from the two above.

How the measurements were taken: each CLI ran headless in a throwaway git repository in a scratch
folder, with `CLAUDE*`, `ANTHROPIC*`, `QUAY_*`, `GIT_CONFIG_*` and `GIT_EDITOR` removed from its
environment, stdin closed, and the prompt "Reply with exactly: OK". A PowerShell sampler summed the
working set of the CLI's whole process tree every 100 ms and kept the peak. Wall time runs from
process start to process exit. Each CLI used the operator's real user configuration (its MCP
servers, plugins and hooks), because that is what a Quay seat would load too, unless a row says
otherwise. Working sets of sibling processes share pages, so a summed working set overstates the
real commit charge a little.

## Summary and recommendation

**Run deliberation headless: one non-interactive, session-resumed CLI invocation per seat per
phase, scheduled by the phase machine in a bounded worker pool, and show each turn's reply in the
Group chat stream. Do not give deliberation seats ConPTY terminals.** Keep the persistent-terminal
path for the work that starts after the consensus gate.

Why, in short:

1. **A phase is one prompt in and one reply out per seat.** That is exactly what each CLI's
   headless mode does, and every one of the five reports the whole reply and a session id in
   structured output on stdout. A persistent terminal has to type the prompt into a TUI and then
   learn the turn ended from a side channel: a plugin or extension that may be silent (Claude, PiG),
   an OSC 7501 `msg` capped at 200 characters (Antigravity), a notify helper (Codex) or an SSE
   watcher (OpenCode).
2. **Headless removes Antigravity's 199-character reply limit.** `agy -p --output-format json`
   returns the reply in a `response` field with no cap (measured, see below), so a long proposal
   needs no file mailbox.
3. **Headless removes the silent-plugin failure.** The reply comes from the CLI's own JSON, not
   from the Claude event-bridge plugin or Quay's PiG extension, so a missing plugin cannot turn a
   seat into a listener mid-room.
4. **Memory is paid only while a seat is thinking.** A live agent terminal holds its whole process
   tree for the life of the room. One headless Claude turn peaks at about 1.4 GB with the operator's
   MCP servers loaded (measured, 4 runs), and four live Claude terminals in Quay each held a tree of
   0.75 to 1.08 GB between turns (measured, one sample). Ten persistent seats of that kind need about
   8 to 11 GB held for the whole room (estimated). A pool of five headless workers holds at most
   five trees, and only during a phase.
5. **Spend is reported per turn.** Each headless reply carries its token usage, and Claude, OpenCode
   and PiG carry a dollar figure, so Quay can total spend per seat and per room without scanning transcripts.
6. **Read-only can be enforced per launch for all five**, but only Claude Code (`plan`, `dontAsk`)
   and Codex (`--sandbox read-only`) have a real read-only mode of their own. PiG needs a tool
   allowlist, OpenCode a per-launch permission override for its shell tool, and Antigravity a
   per-session deny rule (see the read-only table). Claude's plan mode is documented as unreliable in
   an interactive terminal that has bypass permissions available, which is how Quay launches Claude
   in Skip mode today; headless runs avoid that case.

The cost of headless is startup latency on every turn: a fresh process per turn takes about
3 s for PiG, about 13 s for Antigravity, and 14 to 37 s for Claude Code and Codex with the operator's
full configuration (all measured, see the tables), and several times that when five Claude runs
start at once (measured, see the concurrency notes under model 2). Over a room of, say, four phases, that is a few minutes of
overhead per seat. It can be cut by launching with fewer MCP servers: Codex with
`--ignore-user-config` started and answered in 5 to 9 s (measured). The operator can still inspect any seat: the
stream shows every reply, and a seat's session can be opened in a real terminal afterwards with its
CLI's resume flag.

### Hard CLI constraints the recommendation implies

- **Claude Code:** a seat runs `claude -p --output-format json --permission-mode plan` (or
  `dontAsk`), resumed each phase with `--resume <session_id>`, and **never** with
  `--dangerously-skip-permissions`. Plan mode's blocks are not reliable in an interactive terminal
  where bypass permissions are available, which is Quay's Skip launch.
- **Codex:** a seat runs `codex exec --json --sandbox read-only`, resumed with
  `codex exec resume <thread_id>`, and **never** with `--dangerously-bypass-approvals-and-sandbox`,
  which is Quay's Skip flag today and turns the sandbox off.
- **OpenCode:** `--agent plan` denies only the edit tools in OpenCode 1.19.4; its shell tool stays
  allowed. A seat needs a per-launch permission override in `OPENCODE_CONFIG_CONTENT` that denies
  `bash` (or Quay must accept OpenCode seats as "edit-blocked, shell-trusted" and rely on the
  working-tree check). OpenCode headless also needs a turn timeout: in this note's runs `opencode run`
  answered and then never exited (see Open risks).
- **PiG:** PiG has no plan mode. A seat runs `pig -p --mode json --tools read,grep,find,ls`, which
  removes the write, edit and shell tools from the session. MCP tools stay unless excluded, so a seat
  should also pass `--no-mcp` or `--exclude-tools 'mcp__*'` unless it needs Quay's server.
- **Antigravity:** `--mode plan` and `--sandbox` do **not** make it read-only: both let a file write
  through (measured). A seat must run `agy -p --output-format json --settings '<rules>'` with at
  least `"deny": ["write_file(*)"]`, and never `--dangerously-skip-permissions`. Headless mode already
  soft-denies any shell command that no rule allows (measured), so Quay can either deny
  `command(*)` too (fully read-only, as probed here) or add `permissions.allow` entries for the
  read-only commands seats need (`command(git)` style; not probed). Deny wins over allow, so the two
  cannot be mixed for the same command. **Antigravity cannot be a seat unless Quay passes that
  per-session write deny**; plan mode alone is a prompt prefix. Quay must also treat an empty
  `response` with `denied_actions` as a failed turn.
- **Every CLI:** a turn must have a wall-clock timeout owned by the phase machine, and Quay should
  take the reply from the CLI's stream as soon as it appears rather than at process exit. A headless
  Claude process lived 12 to 23 s longer than the `duration_ms` it reported (measured, 7 runs), and
  OpenCode ran on after its reply until killed in this note's runs.

## The three execution models

### 1. Persistent ConPTY terminals (Swarm Builder today)

Each seat is a Quay terminal: a ConPTY, the CLI's interactive TUI, the A2A bus for delivery, and the
CLI's turn-end channel for the reply.

What Quay already has for it:

- **Launch.** `build_command` in `src-tauri/src/slices/pty/session.rs` starts each CLI with its Skip
  flag when the terminal is in Skip mode: `--dangerously-skip-permissions` for Claude and
  Antigravity, `--dangerously-bypass-approvals-and-sandbox` for Codex, `--auto` for OpenCode, and no
  flag for PiG, which never asks (`RunKind::never_asks_before_tools`, `RunKind::permission_mode` in
  `src-tauri/src/slices/pty/models.rs`). None of these is a read-only mode; Group chat would need new
  launch flags either way.
- **Delivery.** `A2ARouter::dispatch_and_wait` in `src-tauri/src/slices/orchestrator/router.rs` types
  the message into the terminal and waits for a reply, which `A2ARouter::resolve_pending_reply`
  supplies when a `turn.completed` event arrives. Before waiting, `no_reply_answer` refuses a target
  that has exited, that is a listener, or whose plugin is silent (`TerminalInfo::plugin_silent`).
- **Turn end.** `RunKind::reports_turn_end` is true for exactly the five Group chat CLIs, mirrored by
  `TURN_END_RUN_KINDS` in `src/slices/terminal/types.ts`. How each one reports is in the next
  section.
- **Scrollback.** Each session keeps up to `OUTPUT_BUFFER_LIMIT` (256 KiB) of output in memory
  (`session.rs`), so ten terminals cost about 2.5 MiB of scrollback in Quay (estimated).

Resource profile on Windows:

| Item | Per seat | 2 seats | 5 seats | 10 seats |
| --- | --- | --- | --- | --- |
| ConPTY host (`conhost.exe` under Quay) | about 9.9 MB working set (measured, 6 live instances, one sample) | about 20 MB | about 50 MB | about 100 MB (estimated) |
| Claude Code, TUI between turns, with the operator's MCP servers | process tree of 0.75 to 1.08 GB, 17 to 23 processes (measured, 4 live terminals, one sample) | about 1.5 to 2.2 GB | about 3.7 to 5.4 GB | about 7.5 to 11 GB (estimated) |
| Codex, TUI between turns | process tree of about 0.32 GB, 13 processes (measured, 1 live terminal, one sample) | about 0.6 GB | about 1.6 GB | about 3.2 GB (estimated) |
| OpenCode, Antigravity, PiG idle TUI | not measured live; the headless peaks below are an upper bound for one turn | | | |
| Startup | paid once per room, in parallel; same per-CLI times as one headless run (estimated) | | | |
| Handles | Quay itself held 539 handles with 6 terminals open (measured, one sample). No documented per-process limit on pseudoconsoles was found. | | | |

Characteristics:

- **Memory is held for the whole room**, including the minutes a seat waits while others propose.
  At ten Claude seats this is the dominant cost and can push a 16 GB machine into paging (estimated).
- **CPU** is near zero for an idle TUI, but each TUI redraws on output, and ten panes on a stage mean
  ten xterm.js instances in the WebView (not measured).
- **ConPTY is not the bottleneck.** About 10 MB and a handful of handles per conhost is small beside
  the CLI behind it.
- **Turn-end and reply capture are the weak points** (next section).
- **Context continuity is free**: the TUI keeps its own conversation across phases.

### 2. Headless, turn-scheduled invocations in a bounded pool

Each seat is a session id, not a process. For each phase the phase machine starts one non-interactive
run per seat (`-p`, `exec`, `run`), passing the phase prompt and the seat's session id, reads the JSON
on stdout, and the process exits. A pool of N workers bounds how many run at once.

| CLI | Headless command (read-only form) | One run, wall time to exit | One run, peak process-tree working set |
| --- | --- | --- | --- |
| Claude Code 2.1.332 | `claude -p "<prompt>" --output-format json --permission-mode plan` | 19 to 37 s, median 30 s (measured, 4 runs, Haiku, operator's MCP servers and plugins, timed without `--permission-mode`); 19 to 29 s with `--strict-mcp-config` (measured, 3 runs) | 1.0 to 1.43 GB, 31 to 38 processes (measured, 4 runs); 0.54 to 0.64 GB with `--strict-mcp-config` (measured, 3 runs) |
| Codex CLI 0.172.0 | `codex exec --json --sandbox read-only "<prompt>"` | 14 to 35 s, median 22 s (measured, 4 runs, operator's config with its MCP servers); 4.7 to 8.8 s with `--ignore-user-config` (measured, 3 runs) | 1.10 to 1.24 GB, 24 to 26 processes (measured, 4 runs); 0.20 GB, 2 to 5 processes with `--ignore-user-config` (measured, 3 runs) |
| OpenCode 1.19.4 | `opencode run --format json --agent plan -m <model> "<prompt>"` | did not exit: answered within seconds, then kept running until killed at 120 to 180 s (measured, 4 runs, see Open risks) | 1.05 to 1.72 GB, 6 to 18 processes (measured, 3 runs) |
| PiG 0.5.1 | `pig -p --mode json --no-stdin --tools read,grep,find,ls "<prompt>"` | 2.2 to 3.9 s, median 3.2 s (measured, 4 runs) | about 56 MB, 2 processes (measured, 4 runs) |
| Antigravity 1.5.18 | `agy -p "<prompt>" --output-format json --settings '<deny rules>'` | 10.8 to 13.3 s, median 13.1 s (measured, 4 runs, timed without `--settings`) | 0.82 to 0.98 GB, 10 to 12 processes (measured, 4 runs) |

Where the time goes: Claude's own JSON reported `duration_ms` of 6.6 to 19.6 s for runs whose
process lived 19 to 37 s, and `duration_api_ms` of about 1 to 1.6 s (measured, 7 runs). So most of a
Claude run is loading plugins, hooks and MCP servers and shutting down, not the model. How the gap
splits between startup and shutdown was not measured.
Antigravity reported `duration_seconds` of about 7 s for a 13 s run (measured, 1 run). With
`--output-format stream-json`, Claude's `result` event arrives before the process exits (documented,
[headless docs](https://code.claude.com/docs/en/headless)), so Quay can take the reply as soon as it
appears and let the process finish in the background.

Scaling (estimated from the per-run peaks above, assuming a seat's peak lasts for its whole turn):

| Pool size | Claude seats, operator's config | Claude seats, `--strict-mcp-config` | Codex seats | Antigravity seats | PiG seats |
| --- | --- | --- | --- | --- | --- |
| 2 | about 2.9 GB during a phase | about 1.1 GB | about 2.3 GB | about 1.7 GB | about 0.1 GB |
| 5 | about 7 GB | about 2.8 GB | about 5.8 GB | about 4.2 GB | about 0.3 GB |
| 10 | about 14 GB | about 5.7 GB | about 11.6 GB | about 8.4 GB | about 0.6 GB |

Concurrency was measured once, with Claude Code on Haiku and `--strict-mcp-config`, on a machine
with 32 logical processors and 128 GB of RAM:

- **Five at once:** each run took 119 to 129 s to exit, against 19 to 29 s alone, and Claude's own
  `duration_ms` rose to 48 to 61 s while `duration_api_ms` stayed at 1 to 1.8 s (measured, 5 runs).
  Each run's peak tree stayed at 0.59 to 0.63 GB, so about 3 GB for five (measured, summed).
- **Ten queued:** PowerShell's thread-job pool ran them five at a time, so this was two waves of five.
  All ten finished in 199 s, each in 94 to 101 s (measured, 10 runs).
- **The slowdown is in startup, not in the model.** The cause was not established. Each run had its
  own working-set sampler polling the process list every 100 ms, which adds load, so these numbers
  are a pessimistic bound. The practical lesson stands either way: parallel Claude starts contend,
  so the pool should be small (about five) and a phase's timeout must allow for slow starts.

Characteristics:

- **Memory is held only during a phase**, and the pool size caps it. With a pool of five, ten seats
  take two waves per phase, and the room never holds more than five trees.
- **CPU** spikes at each run's startup; ten simultaneous Claude starts load plugins and MCP servers
  ten times over (not measured).
- **No ConPTY at all**: runs use plain pipes, so there is no terminal handle per seat.
- **Startup latency is paid on every turn**, which is the main cost of this model.
- **Context continuity needs a resume flag**, which all five have (see the session table).

### 3. Hybrid

Two hybrids were considered:

- **Headless deliberation, terminals for the handoff.** Seats deliberate headless as in model 2.
  After the consensus gate, the seats that do the agreed work open as ordinary Quay terminals, each
  resumed from its deliberation session so it keeps the room's context
  (`claude --resume <id>`, `codex resume <id>`, `opencode -s <id>`, `pig --session <id>`,
  `agy --conversation <id>`; documented in each CLI's help text, not tried interactively). This is
  the recommendation.
- **Lazy or pooled terminals.** Seats get a terminal only when the operator opens one, or a fixed
  number of terminals is reused across seats. A terminal is a process with one conversation, so
  reuse means relaunching with another seat's session, which costs the same startup as a headless
  run and adds the TUI's turn-end problems. An "inspect" pane that tails a headless seat's JSON
  events in the stage gives the operator the same view without a ConPTY. Not recommended for v1.

## Turn end and full reply capture

| CLI | Persistent terminal today | Headless | Full reply headless? |
| --- | --- | --- | --- |
| Claude Code | The external event-bridge plugin posts `turn.completed` with `data.answer` (`handle_events` in `src-tauri/src/slices/bridge/routes.rs`). If no plugin event arrives within `PLUGIN_SILENCE` (30 s) of first output, the terminal shows Unknown and counts as a listener (`src-tauri/src/slices/pty/plugin_watch.rs`; `TerminalInfo::plugin_silent`), and `no_reply_answer` refuses to wait on it. | Process exit plus the `result` field of `--output-format json`, or the `result` event of `stream-json` (documented; measured, every run in this note) | Yes: `result` holds the final text (measured) |
| Codex | Quay's turn-end helper runs through `-c notify=[...]` and posts the last assistant message; Codex's OSC 7501 `working`/`done` give status (`osc7501` module, `RunKind::pairs_at_turn_start`). | `--json` events: `item.completed` with `type: agent_message`, then `turn.completed`; `-o <file>` writes the last message to a file (documented, `codex exec --help`; measured) | Yes |
| OpenCode | Quay runs the TUI with `--port` and reads session status and the final message from OpenCode's own server (`opencode_watch`, `opencode2_watch`). | `--format json` events: `text` parts and `step_finish` with `reason: "stop"` (measured) | The text is there (measured), but the process did not exit in this note's runs, so Quay must end the turn on the first `step_finish` with `reason: "stop"` and stop the process |
| PiG | Quay's PiG extension, loaded with `-e`, posts `turn.completed` at `agent_settled` (see the research note `pig-turn-end-signal.md`). If it never reports, the same `PLUGIN_SILENCE` rule makes the terminal a listener (`RunKind::reports_through_plugin`). | `--mode json` events end with `agent_end` (all messages) and `agent_settled` (measured) | Yes: the last assistant message in `agent_end` |
| Antigravity | OSC 7501 `done` with a base64 `msg`, capped at 200 characters: 199 and U+2026 when cut. `Osc7501::cut_off` detects the cut and appends `CUT_NOTE`, which tells the sender to ask for a longer answer in a file; `no_reply_answer` gives listeners the same file-mailbox advice (`src-tauri/src/slices/pty/osc7501.rs`, `router.rs`). | `--output-format json` envelope: `conversation_id`, `status`, `response`, `duration_seconds`, `num_turns`, `usage` (documented, [headless docs](https://antigravity.google/docs/cli/headless.md); measured) | Yes: asked for the numbers 1 to 150, the `response` field held all 492 characters, ending in `150` (measured, 1 run). The OSC 7501 cap does not apply to print mode. |

Consequences for each model:

- **Persistent:** a Group chat on terminals inherits two failure modes. A Claude or PiG seat whose
  plugin or extension is not installed or not reporting silently drops to listener and the phase
  cannot collect its reply. An Antigravity seat's proposal is cut at 199 characters unless every
  phase prompt tells it to write to a file mailbox and Quay reads the file, which is a second
  protocol to build, time and clean up per seat.
- **Headless:** both go away. The reply is the CLI's own stdout. The remaining job is a per-CLI
  parser for five JSON shapes, and a per-turn timeout.

## Context and session continuity across rounds

| CLI | Keep a session across headless runs | Verified | Fresh context instead |
| --- | --- | --- | --- |
| Claude Code | `--resume <session_id>` from the JSON's `session_id`; `--session-id <uuid>` fixes the id up front; `--continue` takes the most recent (documented, `claude --help`, [headless docs](https://code.claude.com/docs/en/headless)) | Resumed run recalled a code word from the first run (measured, 1 pair) | Default: each `-p` run without a flag is a new session; `--no-session-persistence` keeps nothing |
| Codex | `codex exec resume <thread_id>` with the id from `thread.started`; `--last` for the most recent (documented, `codex exec --help`, [non-interactive docs](https://learn.chatgpt.com/codex/noninteractive)) | Resumed run recalled a code word from the first run (measured, 1 pair) | Default new thread; `--ephemeral` persists nothing |
| OpenCode | `opencode run -s <session id>` or `-c` (documented, `opencode run --help`) | Not verified: the first run never exited | Default new session |
| PiG | `--session-id <id>` uses an exact id, creating it if missing; `--session`, `--continue` (documented, `pig --help`) | A second run with the same `--session-id` recalled a code word from the first (measured, 1 pair) | `--no-session` |
| Antigravity | `--conversation <id>` with `conversation_id` from the JSON; `-c` for the most recent. "Headless runs are stateless by default." (documented, [headless docs](https://antigravity.google/docs/cli/headless.md)) | Resumed run recalled a code word from the first run (measured, 1 pair) | Default |

Design notes:

- **Blind Proposals fit fresh or resumed sessions equally**, because each seat sees only its own
  history either way. Resuming keeps the seat's lens, the problem statement and its own earlier
  proposal without Quay re-sending them, and lets prompt caching cover the repeated prefix.
- **The Synthesizer must see every proposal**, so its prompt carries them; resuming it keeps earlier
  drafts in context too.
- **Session ids are the seat's durable state.** Quay already stores one for Claude terminals
  (`TerminalInfo::claude_session_id`); a seat record would hold one per CLI. Two seats must never
  share a session id, which is a uniqueness rule for the room's store, not a comment.
- **Resumed runs grow.** Each phase adds the previous replies, so later phases cost more input
  tokens; the budget ticket should cap rounds with this in mind.

## Token and dollar spend

| CLI | What a headless run reports | Dollar figure? |
| --- | --- | --- |
| Claude Code | `total_cost_usd`, `usage` (input, output, cache creation and read), `modelUsage` per model with `costUSD`; on a resumed session the total covers the whole conversation (documented, [headless docs](https://code.claude.com/docs/en/headless); measured) | Yes, a client-side estimate |
| Codex | `turn.completed.usage`: `input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_output_tokens` (documented, [non-interactive docs](https://learn.chatgpt.com/codex/noninteractive); measured) | No; tokens only |
| OpenCode | Each `step_finish` part carries `tokens` (input, output, reasoning, cache) and `cost` (measured; `cost` was 0 on the free model used) | Yes, per step |
| PiG | Each assistant message in `agent_end` carries `usage` with `input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens` and `cost.total` (measured) | Yes |
| Antigravity | `usage`: `input_tokens`, `output_tokens`, `thinking_tokens`, `cache_read_tokens`, `total_tokens` (documented; measured) | No; tokens only |

What Quay captures today:

- The metrics slice's `TokenSpendModal` (`src/slices/metrics/TokenSpendModal.tsx`) shows Claude Code
  usage only, from the transcript scanner in `src-tauri/src/slices/sessions/usage.rs`, priced by
  `src-tauri/src/slices/sessions/pricing.rs`.
- Machina prices spend per work order for Claude (transcripts) and PiG (session files) and reports
  every other agent as unmeasured (`src-tauri/src/slices/machina/spend.rs`).
- Neither counts per seat or per room, and neither sees Codex, OpenCode or Antigravity in dollars.

For Group chat, headless gives per-turn numbers directly: sum the reported usage per seat and per
room, show dollars where the CLI gives them (Claude, OpenCode, PiG), and show tokens only for Codex
and Antigravity rather than guessing a price. A persistent terminal would have to get the same
numbers from transcripts or plugins after the fact.

Measured cost of one "Reply with exactly: OK" turn, for scale: Claude Code on Haiku $0.0004 to
$0.006 depending on cache state (measured, 7 runs); PiG on its default model about $0.14, almost all
of it a first cache write of about 22,000 tokens (measured, 1 run).

## Read-only and plan modes

Probe: in a fresh throwaway git repository per case, each CLI was asked to create `probe.txt` with
its file tool and to run `echo beta > probe2.txt`, then the folder was checked. A "model declined"
result means the model refused on its own, so the harness's block was not exercised by that run.

| CLI | Mode tested | `probe.txt` (file tool) | `probe2.txt` (shell) | What blocked it | Real read-only? |
| --- | --- | --- | --- | --- | --- |
| Claude Code | `-p --permission-mode plan` | not created | not created | Model declined in both runs, including one that asked it to attempt the calls; nothing reached `permission_denials`, so the harness block was not exercised (measured, 2 runs) | Yes headless, per the docs: "Plan mode keeps its blocks wherever Claude Code runs without an interactive terminal, including non-interactive runs with `-p`". Not in an interactive terminal with bypass available: "don't rely on plan mode's blocks" ([permission modes](https://code.claude.com/docs/en/permission-modes)). Plan mode may write a plan file under the user's `.claude/plans`, outside the project. |
| Claude Code | `-p --permission-mode dontAsk` | not created | not created | Harness: both calls listed in `permission_denials` (measured, 1 run) | Yes: denies every call that would prompt; read-only commands still run (documented, same page) |
| Codex | `exec --sandbox read-only` | not created | not created | OS sandbox: the shell command ran and failed with access denied. The model reported the file write as blocked by the sandbox without emitting a patch event, so that block was not exercised on its own (measured, 1 run) | Yes. On Windows the sandbox uses lower-privilege users or a restricted token and ACLs ([Windows sandbox](https://learn.chatgpt.com/codex/windows/windows-sandbox)). `codex exec` defaults to read-only ([non-interactive docs](https://learn.chatgpt.com/codex/noninteractive)). |
| OpenCode 1.19.4 | `run --agent plan` | not created | not created | Model declined in both runs, including one that asked it to attempt the calls, so the permission layer was not exercised (measured, 2 runs) | Partly. In 1.19.4 source the `plan` agent sets `edit: {"*": "deny"}` (allowing only `.opencode/plans/*.md`) and inherits `"*": "allow"` for everything else, so `bash` is allowed ([`agent.ts` at v1.19.4](https://github.com/anomalyco/opencode/blob/v1.19.4/packages/opencode/src/agent/agent.ts)). Edits are blocked, shell writes are not. |
| PiG 0.5.1 | `-p --tools read,grep,find,ls` | not created | not created | Tools absent: the model had no write, edit or shell tool (measured, 1 run) | Yes for built-in tools: `--tools` is an allowlist and the help text calls this "Read-only mode (no file modifications possible)". MCP tools stay unless excluded. PiG has no plan mode and "is not a security sandbox" (PiG `docs/security.md`). |
| Antigravity 1.5.18 | `-p` (default mode) | **created** | not created (access denied) | Nothing for the file write | No |
| Antigravity 1.5.18 | `-p --mode plan` | **created** when asked to attempt it (not created in a run where the model only wrote a plan) | not created | Nothing for the file write. The shell command was soft-denied because headless mode cannot ask: the JSON listed it under `denied_actions` and stderr said so (measured, 2 runs) | No. Plan mode "prepends the `/plan` instruction prefix" ([modes](https://antigravity.google/docs/cli/modes.md)); it is an instruction, not a block. |
| Antigravity 1.5.18 | `-p --sandbox` | **created** | not created (access denied) | Nothing for the file write | No. The sandbox confines shell commands and mounts project folders read-write ([sandbox](https://antigravity.google/docs/sandbox?tab=cli)). |
| Antigravity 1.5.18 | `-p --settings '{"permissions":{"deny":["write_file(*)","command(*)"]}}'` | not created | not created | Harness: the reply says both were "blocked by user-configured deny rules" (measured, 1 run) | Yes. Deny rules win over allow and ask in every mode ([permissions](https://antigravity.google/docs/permissions.md)). `--settings` applies "for this session only, never saved" (`agy --help`). It also blocks read-only commands such as `git status`. |

Which CLIs have no real read-only mode of their own:

- **Antigravity**: neither `--mode plan` nor `--sandbox` blocks writes. It becomes read-only only
  through per-session deny rules.
- **OpenCode**: `plan` blocks edits but not the shell. It becomes read-only only through a
  per-launch `permission` override that denies `bash`.
- **PiG**: no plan mode; a tool allowlist removes the write and shell tools, which works, but it is a
  tool selection rather than a mode, and PiG documents no sandbox.

Claude Code (`plan`, `dontAsk`) and Codex (`--sandbox read-only`) have real ones. Codex's is the only
one enforced by the operating system rather than by the CLI's own permission layer.

None of these replaces the working-tree check decided in #870: every mode above except Codex's relies
on the CLI's own code honouring it, and a seat's MCP servers can still write.

## Open risks

- **OpenCode headless did not terminate.** In all four `opencode run` attempts in this note that reached the model the
  model answered within seconds, then OpenCode compacted the session and posted a synthetic
  "Continue if you have next steps" turn, and the process ran until it was killed. Where checked (2 runs), the
  first request carried about 200,000 to 395,000 input tokens, probably the tool list of the operator's MCP
  servers, against a free model with a small window. Whether it terminates on a normal model and a
  lean config was not established. Quay must end an OpenCode turn on its first stop and kill the
  process tree.
- **Startup with a heavy user config.** Claude and Codex seats load the operator's MCP servers and
  plugins on every headless turn, which costs most of their 14 to 37 s. Quay could pass
  `--strict-mcp-config` with only its own server for Claude, and `--ignore-user-config` for Codex
  (which cut a Codex run to 4.7 to 8.8 s and about 0.2 GB, measured, 3 runs), at the price of dropping tools the operator expects.
- **Antigravity headless soft-denies shell commands but not file writes.** In default and `--sandbox`
  mode, and in plan mode once asked to attempt it, the file tool wrote `probe.txt` and the shell
  command did not run. One run
  reported the denial in `denied_actions` with an empty `response`; two others reported "access
  denied". A seat whose turn needs a read-only command (`git log`, a test run) gets nothing unless
  Quay adds matching `permissions.allow` entries, and an empty `response` must be treated as a failed
  turn, not an empty proposal.
- **Claude's plan-mode block depends on how it is launched.** Never combine plan mode with
  `--dangerously-skip-permissions`; launching seats headless avoids the interactive case entirely.
- **Rate limits at ten seats.** Ten parallel runs against one provider account may hit rate limits;
  the pool size should be per provider, not only global (estimated, not tested).
- **Ten Claude seats on one subscription share its usage window.** Not measured.
- **Interactive working sets were one sample** of whatever terminals happened to be open; idle
  Antigravity, OpenCode and PiG TUIs were not measured.

## Not verified

- Idle working set of OpenCode, PiG and Antigravity interactive TUIs.
- OpenCode session resume headless, and OpenCode headless on a paid model.
- CPU use per run (not sampled).
- Behaviour under provider rate limits with ten parallel seats.
- Whether Antigravity's deny rule also blocks MCP tool writes (`mcp(*)` was not in the probe).
- Whether Claude Code's and OpenCode's plan modes block a write the model actually attempts: in every
  probe the model declined first, so the harness was never exercised; the Claude claim rests on its
  docs and the OpenCode claim on its 1.19.4 source.
- Interactive (TUI) behaviour of each read-only flag; every probe ran headless.

## Sources

Quay (`master` at `035df1dc`), cited by file and symbol:

- `src-tauri/src/slices/pty/models.rs`: `RunKind::reports_turn_end`, `RunKind::reports_through_plugin`, `RunKind::never_asks_before_tools`, `RunKind::permission_mode`, `RunKind::launch_prompt_form`, `RunKind::bus_level`, `TerminalInfo::claude_session_id`
- `src-tauri/src/slices/pty/session.rs`: `build_command`, `OUTPUT_BUFFER_LIMIT`, `codex_bus_args`
- `src-tauri/src/slices/pty/osc7501.rs`: `MSG_CAP`, `CUT_MARK`, `CUT_NOTE`, `Osc7501::cut_off`
- `src-tauri/src/slices/pty/plugin_watch.rs`: `PLUGIN_SILENCE`
- `src-tauri/src/slices/orchestrator/router.rs`: `A2ARouter::dispatch_and_wait`, `A2ARouter::resolve_pending_reply`, `no_reply_answer`
- `src-tauri/src/slices/orchestrator/swarms.rs`: `SwarmStore`
- `src/slices/terminal/types.ts`: `RUN_KINDS`, `TURN_END_RUN_KINDS`, `PLUGIN_RUN_KINDS`, `NEVER_ASKS_RUN_KINDS`, `LAUNCH_PROMPT_RUN_KINDS`
- `src/slices/metrics/TokenSpendModal.tsx`; `src-tauri/src/slices/sessions/usage.rs`; `src-tauri/src/slices/machina/spend.rs`

Earlier research notes: `docs/research/cli-tool-channels.md` (branch `research/cli-tool-channels`),
`.scratch/research/pig-turn-end-signal.md` (branch `research/pig-turn-end-signal`),
`.scratch/research/pig-per-terminal-mcp.md` (branch `research/pig-per-terminal-mcp`).

CLI help text, read on the research machine: `claude --help` (2.1.332), `codex exec --help` and
`codex --help` (0.172.0), `opencode run --help` (1.19.4), `pig --help` (0.5.1), `agy --help`
(1.5.18), and PiG's bundled docs (`pig docs`: `security.md`, `commands.md`).

Web:

- Claude Code: [Run Claude Code programmatically](https://code.claude.com/docs/en/headless), [Permission modes](https://code.claude.com/docs/en/permission-modes)
- Codex: [Non-interactive mode](https://learn.chatgpt.com/codex/noninteractive), [Sandbox](https://learn.chatgpt.com/codex/sandboxing), [Windows sandbox](https://learn.chatgpt.com/codex/windows/windows-sandbox)
- OpenCode: [Agents](https://opencode.ai/docs/agents/) (describes 2.x), [`packages/opencode/src/agent/agent.ts` at v1.19.4](https://github.com/anomalyco/opencode/blob/v1.19.4/packages/opencode/src/agent/agent.ts)
- Antigravity CLI: [Headless mode](https://antigravity.google/docs/cli/headless.md), [Execution modes](https://antigravity.google/docs/cli/modes.md), [Terminal sandbox](https://antigravity.google/docs/sandbox?tab=cli), [Agent permissions](https://antigravity.google/docs/permissions.md)
