# Supported Agent CLIs

Quay 2 is designed as a universal desktop cockpit for all major autonomous AI coding agents, shells, and command environments.

---

## Agent Compatibility Matrix

Each agent CLI sits at one of three levels on the [A2A bus](./a2a-orchestration.md), the level `quay_list_agents` reports:

- **Full peer**: Quay gives it the messaging tools, so it can send messages, and it answers a sender who waits.
- **Responder**: it answers a sender who waits, but has no messaging tools, so it can't start a conversation.
- **Listener**: Quay types messages into it, but can't read its answer. It has no messaging tools, unless it is a Claude Code or PiG terminal that counts as a listener because its plugin or extension is silent: Quay's server still offers that terminal the tools.

The model column lists the presets in the **New Terminal** dialog. Every agent can also start on its own default model, and **Custom CLI Arguments** passes any other model flag.

| Agent / Shell | Program Quay starts | Model presets | A2A bus level | Turn status |
| :--- | :--- | :--- | :--- | :--- |
| **Claude Code** | `claude.exe` (`claude` off Windows) | Fable 5.1, Opus 5.5, Sonnet 5.5, Haiku 5.5, the `fable`, `opus`, `sonnet` and `haiku` aliases, and earlier generations | Full peer, with its tools through `--mcp-config`. A listener while it shows Unknown, because its event-bridge plugin sent no event in the 30 seconds after its first output | Turn start and end, and the tool in use, from its event-bridge plugin |
| **OpenAI Codex CLI** | `codex.exe` | o3, o4-mini, GPT-4.1, GPT-4o | Full peer, with its tools through `-c` overrides | Turn start and end, and Waiting while it is blocked, from its OSC 7501 turn reports; a Codex that prints none, only the turn end, through Quay's `notify` helper |
| **OpenCode** | `opencode.exe` or npm's `opencode.cmd` from the terminal's `PATH`, else from bun's `~/.bun/bin` | Claude Sonnet 5.5 and Opus 5.5, GPT-4o, Gemini 2.0 Flash, DeepSeek Chat | Full peer, with its tools through `OPENCODE_CONFIG_CONTENT` | Turn start and end, from its OpenCode server: the one 1.x's TUI runs, or the `opencode serve` Quay starts for each 2.x terminal |
| **Antigravity CLI** | `agy.exe` | Gemini 2.5 Pro, Gemini 2.5 Flash, Gemini 3.8 Flash | Responder, answering through its OSC 7501 turn reports | Turn start and end, and Waiting while it is blocked, from its OSC 7501 turn reports |
| **Pi Coding Agent** | `pi`, through `cmd.exe /c`, or through `pwsh.exe` with a launch prompt | Claude Sonnet (latest), GPT-4o, DeepSeek Reasoner, and high or max thinking | Listener | None: Unknown from its first output |
| [**PiG (Pi in Go)**](./pig.md) | `pig.exe -e quay-pig-bridge.exe`, with `pig.exe` from `PATH`, else behind npm's `pig.cmd` shim, else from `~/go/bin`. Without it, the pane says how to install PiG | Claude Sonnet (latest) with high thinking, Claude Opus (latest), and high or max thinking | Full peer, with its tools through Quay's PiG extension. A listener while it shows Unknown, because the extension sent no event in the 30 seconds after its first output | Turn start and end, from Quay's PiG extension |
| **Google Gemini CLI** | `gemini`, through `cmd.exe /c`, or through `pwsh.exe` with a launch prompt | Gemini 2.5 Pro, Gemini 2.5 Flash, Gemini 3.8 Flash | Listener | None: Unknown from its first output |
| **xAI Grok CLI** | `agent.exe`, from `~/.grok/bin` when it is there | Grok 2 Beta, Grok Vision | Listener | None: Unknown from its first output |
| **Aider** | `aider.exe` | Claude Sonnet 5.5 and Opus 5.5, DeepSeek R1, GPT-4o | Listener | None: Unknown from its first output |
| **Kiro CLI** | `kiro-cli.exe chat`, from `%LOCALAPPDATA%\Kiro-Cli` when it is there | Claude Opus and Sonnet 5.5 and 5, GPT 5.6 Sol and Terra, DeepSeek V3.2, Qwen3 Coder Next, and the V3 engine (`--v3`) | Listener | None: Unknown from its first output |
| **GitHub Copilot CLI** | `copilot.exe` from `%LOCALAPPDATA%\GitHub CLI\copilot`, else `gh copilot`, which gets no `--allow-all-tools` under Skip Permissions and so asks before its tools | Claude Sonnet 5.5, GPT-4o, o3-mini | Listener | None: Unknown from its first output |
| **PowerShell Console** | `pwsh.exe` | N/A | Not a peer | None |
| **Custom Command** | Your command line, run by `pwsh.exe -NoProfile -NoLogo -NoExit -Command`, so `cmd.exe` or `wsl.exe -d Ubuntu` opens that shell. Your PowerShell profile isn't loaded | N/A | Not a peer | None |

---

## Surfaces

A CLI with Quay's MCP server can show you [surfaces](../guide/surfaces.md): questions, reviews, boards and raw surfaces. The table says which CLIs the first release connects, how, and what Quay sets for the [surface tools](./a2a-orchestration.md#the-surface-tools) in each. For each CLI of the first release, Quay sets the limit on a call to its server to 150 seconds, so the 100-second wait for your answer fits.

| CLI | Route | Where the 150 s limit is set | Approval of the surface tools | The server's `instructions` reach the model | First release |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Claude Code** | `--mcp-config` | `timeout` in the server's entry | `--allowedTools`, naming each of them | Yes, from the start | Yes |
| **Codex** | `-c mcp_servers.quay.*` | `tool_timeout_sec` | Every tool on Quay's server | Only in front of a tool's description, when the model looks it up | Yes |
| **Antigravity** | Quay's relay, once you [connect it](../guide/surfaces.md#connect-antigravity) | `timeoutSeconds` in the entry Connect writes | None from Quay. With **Interactive Approvals**, Antigravity asks you itself | Only if the model opens the `instructions.md` that `agy` writes | Yes |
| **OpenCode 1.x** | `OPENCODE_CONFIG_CONTENT` | `timeout` in the server's entry | One `permission` rule for each, by its full name, such as `quay_quay_ask`. None for a tool your own configuration denies. An agent's own `permission` in your configuration wins over these | Yes, in full | Yes |
| **PiG** | Quay's PiG extension | `timeout` in the extension's registration | None needed: PiG never asks | No | Yes |
| **OpenCode 2.x** | `OPENCODE_CONFIG_CONTENT` | Not tested | Not tested | Yes, in full | Not yet checked in a Quay window. OpenCode 2.4.1 refuses `--port`, so each 2.x terminal gets an `opencode serve` of its own and its TUI connects to it (see [OpenCode CLI arguments](../reference/cli-flags.md#opencode-2x)). Quay's server entry has `"codemode": false`, without which 2.4.1 offers the model none of Quay's tools |

Quay doesn't connect the CLIs below. The table says how it is planned to, where each one's limit is to be set, and how the surface tools are to be approved:

| CLI | Planned route | Planned limit | Planned approval |
| :--- | :--- | :--- | :--- |
| **Copilot** | `--additional-mcp-config`, only when Quay starts Copilot directly | `timeout` in the server's entry | A launch flag, if there is one |
| **Pi**, from 0.99.0 | `-e`, with a Quay extension | The extension's registration | A launch flag, if there is one |
| **Gemini** | `GEMINI_CLI_SYSTEM_DEFAULTS_PATH`, to a file of Quay's | The server's entry, and `GEMINI_API_HEADERS_TIMEOUT_MS` | A launch flag, if there is one |
| **Grok** | Quay's relay, once you connect it | `tool_timeout_sec` | `--allow` for Quay's server |
| **Kiro** | Quay's relay, once you connect it | `requestTimeout` | A launch flag, if there is one |
| **Aider** | None. It has no tool channel | | |

A terminal that can't show surfaces [says so in its pane's title](../guide/surfaces.md#when-a-terminal-can-t-show-surfaces), with the reason and the remedy.

---

## Claude Code Deep Integration

Quay 2 offers the deepest available integration for **Claude Code**:

### Supported Models
When opening a Claude Code terminal, you can choose directly from:
- `claude-opus-5-5` (Deep reasoning, massive refactors, complex architectural design)
- `claude-sonnet-5-5` (Fast, high-throughput autonomous implementation)
- `claude-haiku-5-5` (Rapid micro-tasks, triage, syntax checks)
- `claude-fable-5-1` (Experimental model)
- `claude-opus-4-6` (Legacy stability)
- `claude-sonnet-4-6` (Legacy stability)

### Automatic MCP Configuration Injection
When spawning Claude Code, Quay 2 generates an MCP configuration pointing to its embedded loopback server, whose `Authorization` header Claude Code fills from the terminal's `CLAUDE_EVENTS_TOKEN` environment variable:
```json
{
  "mcpServers": {
    "quay": {
      "type": "http",
      "url": "http://127.0.0.1:<bridge_port>/mcp/<launch>",
      "headers": { "Authorization": "Bearer ${CLAUDE_EVENTS_TOKEN}" },
      "timeout": 150000
    }
  }
}
```
This is passed to Claude Code inline as JSON via `--mcp-config <json>`, so the token is neither written to a file nor visible on the command line, so a Claude Code terminal can call `quay_list_agents`, `quay_send_message` and the other tools without manual setup. `--allowedTools` before it lets Claude Code call the surface tools without asking you. Codex, OpenCode and PiG get the same server their own way, Antigravity reaches it once you [connect it](../guide/surfaces.md#connect-antigravity), and the other CLIs get none (see [Peers and their levels](./a2a-orchestration.md#peers-and-their-levels)). The `/mcp` endpoint rejects calls that don't carry a live terminal's token.

### Agent status
In the Projects panel and each terminal's pane header, Quay 2 displays live agent status from the backend:
- **`Starting`**: The terminal is launching. Other agent CLIs leave it on their first output: a listener (Copilot, Kiro, Gemini, Grok, Pi, Aider) goes to `Unknown`, and any other agent to `Idle`. A Claude Code terminal stays here until Quay hears from its [event-bridge plugin](../guide/installation.md#event-bridge-plugin), and a PiG terminal until Quay hears from its PiG extension.
- **`Working`** (Amber / Spinner): Agent is executing tools, thinking, or streaming tokens. An A2A message shows its receiver Working only when Quay will also see that turn end, which today means a Codex or Antigravity terminal, or a Claude Code, OpenCode or PiG terminal not shown as `Unknown`. Any other receiver keeps its status. A Codex terminal shows it for every turn, whoever started it, unless its Codex prints no [turn reports](#codex-on-the-a2a-bus).
- **`Waiting ◆`** (Purple): Agent has paused awaiting operator approval or input. An Antigravity terminal shows it while Antigravity reports itself blocked, on a tool approval, the folder-trust prompt or signing in. A Codex terminal shows it while Codex reports itself blocked, as on a permission prompt. A Claude Code terminal shows it when Claude Code's notification means you must act: a permission prompt (`permission_prompt`), an MCP server's form or URL request (`elicitation_dialog`, `elicitation_url_dialog`), a usage-limit resume waiting for Enter (`quota_auto_resume_stale`) or a background session that needs input (`agent_needs_input`). It also shows it as soon as Claude Code asks for a permission, before its notification comes. Waiting then follows the agent that asked, the main agent or one subagent: it ends when that agent starts or finishes a tool, its MCP request is answered, the main agent starts a new turn of its own, or the waiting agent’s turn ends. Another agent's work in the same terminal leaves it Waiting, and a later request from any agent takes over. Answering Quay's permission card clears the Waiting it raised unless an agent request has since taken over. The session starting or ending ends Waiting too. Once Quay has heard from the plugin, other notifications leave the status alone, including unknown or missing types and a notice that Claude Code has sat idle at its prompt. The exception is an elicitation response or completion from the agent that is waiting, which moves the terminal back to Working. The attention chime plays only for those five types. A Claude Code, Codex or PiG terminal also shows it while its CLI asks whether to trust the folder, before its session starts, and goes back to its own status once you answer. Quay reads that question off the screen, never answers it, and changes no CLI's trust settings.
- **`Idle`** (Green): Agent turn completed and awaiting new task prompt. A Claude Code terminal whose turn has ended while background subagents it started are still running reads `Working` until the last one finishes, so you don't give it new work by mistake. A background shell command doesn't hold it: a dev server or watcher may never end, and the agent is at its prompt, so the terminal reads `Idle`. Starting or ending the session forgets any background subagent. A subagent's own turns never change the terminal's task title or count as its turn for an A2A message.
- **`Exited`** (Gray): Process terminated.
- **`Unknown`**: Quay can't read whether the agent is working. A listener shows this from its first output. A Claude Code terminal shows it after sending no plugin event for 30 seconds after its first output, and its pane shows the plugin hint. A PiG terminal shows it after its PiG extension sends no event for 30 seconds after its first output; the Agents panel then lists it as a listener. An OpenCode terminal shows it when Quay can't reach its OpenCode server for 60 seconds.

If Quay's permission card goes unanswered for about 30 seconds, the plugin stops waiting and Claude Code shows its own dialog. Answering it sends no event to Quay, so an approved command can run while the terminal still shows Waiting, until the tool-finished event arrives.

---

## Codex on the A2A Bus

A Codex terminal is a full peer: it can call the `quay_*` tools, answer a sender who waits, and show whether it is working.

- **Tools.** Quay adds its MCP server to each Codex terminal with `-c` overrides, for that run only, and approves every tool on it, so Codex never stops to ask. The token comes from the terminal's `QUAY_A2A_TOKEN` variable. See [Codex CLI Arguments](../reference/cli-flags.md#codex-cli-arguments).
- **Turn reports.** Codex prints an OSC 7501 sequence in its output each time its turn moves, and Quay reads them as the output arrives. No setting turns them on: Codex 0.163.0, 0.164.0 and 0.172.0 print them, and 0.154.0 doesn't. `working` shows the terminal Working, whoever started the turn, `blocked` shows it Waiting, and `done` and `idle` show it Idle. A terminal that a message has just reached stays Working until that message's turn has started and ended. Codex can also report `working` for a few seconds as it starts, before it has any prompt.
- **Answers.** Codex runs Quay's turn-end helper, `quay-codex-notify.exe`, through its `notify` setting after every turn it completes. The helper ships beside Quay. It reports the turn's last message to Quay as the turn's answer, with the turn's id and every prompt of the conversation so far. Quay hands that answer to a waiting sender only when the sender's message, as Quay typed it, is among those prompts, and the turn began after the message went in and before Codex showed that message's turn over. So a turn you typed, or the launch prompt's turn, never answers a peer. A message that reaches a turn already running, as when you press Enter just as Quay types it in, is not answered, and its sender gets the usual still-working answer after 60 seconds. The report can come just before or just after Codex shows the turn over, and nobody is answered until it comes. When the turn's id doesn't say when the turn began, Quay goes by the prompts alone. The helper ignores two kinds of turn that aren't the main conversation: a subagent's turn, whose `input-messages` is empty, and the hidden turn in which Codex's TUI names a new task.
- **When the helper doesn't report.** Codex doesn't run the helper for a turn you interrupt with Esc, and Windows can't start it for a turn whose prompt and answer together run past about 32,000 characters. Such a turn still leaves the terminal Idle, and its held messages go in. The message that started it is not answered, not even by a later turn. A sender waiting on it gets the usual still-working answer after 60 seconds.
- **Delivery.** Quay holds messages to a Codex terminal while it is starting, working or waiting on a prompt, as for Claude Code, and types the next one in when its turn ends.
- **A Codex that prints no turn reports.** Quay then hears only the helper. The terminal shows Working from the moment an A2A message reaches it until the helper reports a turn. A turn you type, or the launch prompt's turn, leaves it Idle, so a message can reach that turn, and a permission prompt doesn't show Waiting. A turn the helper doesn't report leaves the terminal Working, holding its messages, until the next turn Codex completes. A turn answers the oldest unanswered message among its prompts.
- **Helper log.** Each turn the helper sees adds one line to `%LOCALAPPDATA%\Quay2\codex-notify.log`: whether it posted or dropped the turn, and the turn's `thread-id` and `client` (`codex-tui` in the interactive TUI). The log never holds message text, and it starts over once it reaches 256 KB.

---

## Antigravity on the A2A Bus

An Antigravity terminal is a responder: it answers a sender who waits and shows whether it is working, but it has no messaging tools, so it can't start a conversation. Once you [connect it](../guide/surfaces.md#connect-antigravity), it can show you surfaces.

- **Turn reports.** Quay starts `agy` with `AGY_CLI_OSC7501=on`, so it prints an OSC 7501 sequence in its output each time its turn moves, and Quay reads them as the output arrives. `working` shows the terminal Working, `blocked` shows it Waiting, and `done` and `idle` show it Idle. Quay unsets `AGY_CLI_OSC7501_MESSAGES`, whose `brief` setting would drop the text Quay answers with. See [Antigravity Environment](../reference/cli-flags.md#antigravity-environment).
- **Answers.** A sender waiting on Antigravity gets the text of the `done` that ends the turn its message started. Antigravity sends at most 200 characters of it: a longer answer arrives as its first 199 characters and `…`, followed by a note from Quay saying it was cut off. Ask for anything longer in a file. A turn that stops on a prompt answers with what it waits on instead, for example `blocked (permission): Trust this folder?` or `blocked (permission): Approve RunCommand: ...`. The turn goes on once you answer the prompt in its pane, but its sender already has its answer.
- **Delivery.** Quay holds messages to an Antigravity terminal while it is starting, working or blocked, as for Claude Code, and types the next one in when its turn ends.

---

## PowerShell & Shell Multiplexing

In addition to AI agents, Quay 2 functions as a premier Windows terminal multiplexer:
- PowerShell 7 (`pwsh.exe`) runs every shell terminal. There is no fallback to Windows PowerShell 5.1 (`powershell.exe`).
- A **PowerShell Console** terminal starts `pwsh.exe` directly.
- Native handling of PSReadLine keybindings, autocomplete menus, and syntax colorization.
- A **Custom Command** terminal runs its command line in `pwsh.exe`, without your profile, and stays open, so `powershell.exe` (Windows PowerShell 5.1), `cmd.exe` or `wsl.exe -d Ubuntu` opens that shell.
