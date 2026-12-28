# Configuration & Settings

Quay 2 keeps its state in your user profile. Each project can carry its own environment variables and default CLI flags, and each agent terminal gets the variables that put it on the A2A bus.

[Conversation history](../features/conversation-history.md) has app-wide retention and storage controls
in **Settings → General**, with defaults of 90 days and 1 GiB and an export choice before destructive reductions.

---

## File System Locations

On Windows, Quay keeps its state under `%LOCALAPPDATA%\Quay2`. Without `LOCALAPPDATA` (on macOS and Linux), it uses `~/.quay2` instead.

On Windows, one Quay runs per data folder. Starting Quay again while it runs brings the running window to the front, and the new launch exits without restoring any terminal. A Quay started with a different `LOCALAPPDATA` has a data folder of its own and runs beside it.

| Path | Purpose |
| :--- | :--- |
| `%LOCALAPPDATA%\Quay2\workspaces.json` | Registered projects: each one's terminals, last viewed terminal, environment variables and default CLI flags |
| `%LOCALAPPDATA%\Quay2\swarms.json` | Your saved swarms from the Swarm builder |
| `%LOCALAPPDATA%\Quay2\sessions\sessions.json` | The terminals Quay restores at startup, with any environment variables a terminal was opened with besides the project's |
| `%LOCALAPPDATA%\Quay2\sessions\<terminal id>.log` | Each terminal's raw output |
| `%LOCALAPPDATA%\Quay2\sessions\<terminal id>.screen` | What each terminal last showed, its screen and up to 1,000 rows of scrollback, which a terminal shows again after Quay restarts. Saved when its output pauses for 2 seconds, at least every 30 seconds while output keeps coming, when its process ends, when Quay closes and before an update installs. While a full-screen app such as Claude Code is open, its screen is saved below the screen it covers |
| `%LOCALAPPDATA%\Quay2\surfaces\` | The [surface record](./surfaces.md#the-surface-record), one file a day |
| `%LOCALAPPDATA%\Quay2\cards\` | The [card record](./surfaces.md#the-card-record), one file a day |
| `%LOCALAPPDATA%\Quay2\token-ledger.json` | Quay's token ledger, behind the daily totals in Token Spend |
| `%LOCALAPPDATA%\Quay2\machina\` | Machina state (`state.json`) and its holdback vault (`vault\`) |
| `%LOCALAPPDATA%\com.quay.app\logs\` | Usage data: which of Quay's features you used, one `.jsonl` file per run. Nothing is written while **Track feature usage** is off in **Settings → Quay → Usage data** |
| `%APPDATA%\com.quay.app\feature-tracking\` | The **Track feature usage** setting (`settings.json`) and the random install id usage data carries (`install-id`) |
| `~/.gemini/config/mcp_config.json` | Antigravity's MCP servers. Quay writes its entry here only when you [connect Antigravity](./surfaces.md#connect-antigravity) |
| `~/.claude/projects/` | Claude Code session transcripts, scanned for token spend. `CLAUDE_CONFIG_DIR` replaces `~/.claude` when set |

---

## Project Settings

Each project has its own settings:

- **Default Claude CLI Flags**: the custom flags a terminal in this project gets when it is launched without any.
- **Project Environment Variables**: set in every terminal launched in this project, before Quay's own variables, so a project variable never replaces one of Quay's.

---

## Environment Variables

Quay 2 sets these in Claude Code terminals for the event-bridge plugin:

| Variable | Description |
| :--- | :--- |
| `CLAUDE_EVENTS_URL` | The bridge's base address on loopback (`http://127.0.0.1:<port>`), with no path. The plugin adds `/v1/events` and its other paths |
| `CLAUDE_EVENTS_TOKEN` | Bearer token the bridge checks on incoming requests |
| `CLAUDE_EVENTS_TAG` | The terminal id, so events reach the right terminal |
| `CLAUDE_EVENTS_TOOLS` | `full` |
| `CLAUDE_EVENTS_PERMISSIONS` | `host` routes tool approvals to Quay; `off` when **Skip Permissions** is chosen |

Every agent terminal on the A2A bus, whatever its CLI and its level (full peer, responder or listener), also gets these. PowerShell, Custom Command and Archon terminals don't:

| Variable | Description |
| :--- | :--- |
| `QUAY_TERMINAL_ID` | The terminal id |
| `QUAY_A2A_TOKEN` | The terminal's bearer token for the bridge |
| `QUAY_MCP_URL` | Quay's MCP server (`http://127.0.0.1:<port>/mcp/<launch>`) |
| `QUAY_EVENTS_URL` | The bridge's event endpoint (`http://127.0.0.1:<port>/v1/events`) |

A project environment variable with one of these names doesn't replace it. The [CLI flags reference](../reference/cli-flags.md#injected-environment-variables) lists the variables each CLI gets besides these.

Quay 2 also reads `QUAY_BRIDGE_PORT` from its own environment at startup to pin the bridge port. It is not passed to terminals. See [Quay Startup Environment Variables](../reference/cli-flags.md#quay-startup-environment-variables).

---

## Custom CLI Flags

When you launch an agent terminal with `Ctrl+Shift+B N`, you can pick a model and add **Custom CLI Arguments**. Quay puts the model's flag first, then your arguments:

```powershell
--model claude-sonnet-5-5 --verbose
```

- Quay splits custom flags on whitespace, so a flag's value can't contain a space.
- Custom flags apply to agent terminals only. A PowerShell Console or Custom Command terminal takes none.
- **Skip Permissions** and **Interactive Approvals** choose the permission flag for you, such as `--dangerously-skip-permissions` for Claude Code.

The [CLI flags reference](../reference/cli-flags.md#how-a-command-line-is-built) shows where custom flags go in each CLI's command line.

---

## Chord Prefix

Quay's chords start with `Ctrl+Shift+B`. To start them with another key combination, pick it under **Chord prefix** in **Settings** → **General**, or run one of the command palette's `Preferences: Chord prefix` commands: `Ctrl+B`, `Ctrl+A`, `Alt+Q` or `Ctrl+Space`. The change applies at once and is kept between launches.

Quay keeps the chord prefix, so the terminal does not get that key. With any choice but the default, press it twice to send it to the terminal. [Chord prefix](../reference/shortcuts.md#chord-prefix) in the shortcuts reference lists what each choice takes from the terminal.

---

## Audio Chimes

Quay 2 can play a chime when an agent needs you:

1. Switch **Sound chime** on or off in **Settings** → **General**. The speaker button at the right end of the status bar does the same in one click and shows a crossed-out speaker while Quay is muted, and so does the command palette's `Preferences: Sound chime` command. All three change the same saved setting, so Quay stays muted after a restart until you unmute it.
2. While the chime is on, set **Chime volume** in **Settings** → **General** and try the sounds with **Test completion chime** and **Test attention ping**. Muting keeps the volume for when you unmute.

The completion chime plays when a Claude Code, Codex, OpenCode or PiG turn completes, as reported by Claude Code's event-bridge plugin, Codex's turn-end helper, OpenCode's server or Quay's PiG extension. A Codex turn that you interrupt plays none. The attention chime plays when Claude Code asks for a tool approval or raises any other notification that blocks it, such as a question in a dialog. It doesn't play for Claude Code's reminder that it has sat idle at its prompt, or for its sign-in notice.
