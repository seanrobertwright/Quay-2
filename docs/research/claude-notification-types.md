# Claude Code notification types and which need the operator

Research for [#1158](https://github.com/seanrobertwright/Quay-2/issues/1158)
(map [#1157](https://github.com/seanrobertwright/Quay-2/issues/1157), P24).
Gathered 2026-12-06 against Claude Code 2.1.337, the version installed on
the research machine and the newest entry in the changelog that day.

## Question

Which `Notification` hook types does Claude Code send, when does it send
each one, and which really need the operator? Should an unknown type make a
terminal Waiting, or leave the status it had? What do the other agent CLIs
Quay hooks send through `attention.notification`?

## Answer in short

- Claude Code documents a fixed set of `notification_type` values. Only some
  of them mean something on screen waits for the operator: `permission_prompt`,
  `elicitation_dialog`, `elicitation_url_dialog`, `quota_auto_resume_stale`,
  and `agent_needs_input`.
- The rest report something that already happened or has ended. Several fire
  while the agent is still working or about to resume: `elicitation_response`,
  `elicitation_complete`, `quota_auto_resume_fired`, `agent_completed` and
  `plugin_notification`. Quay's current rule makes every one of them Waiting,
  which is one concrete way the attention queue can show Waiting while an
  agent works.
- The list keeps growing, and most of the types added since the first four
  are informational. An unknown type should leave the status the terminal
  already had, and Quay should log it, so a new blocking type gets noticed
  and added to the list.
- Only Claude Code sends `attention.notification`. Codex, Antigravity,
  OpenCode and PiG reach Quay through other channels and never send it.

## Sources

Primary sources only:

- Claude Code hooks reference, `Notification` section, its matcher table,
  timing note and input schema:
  <https://code.claude.com/docs/en/hooks#notification>
- Same page, `PermissionRequest` section and the common input fields
  (`agent_id`, `agent_type`): <https://code.claude.com/docs/en/hooks>
- Claude Code changelog:
  <https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md>
- The event-bridge plugin, which forwards Claude Code's hooks to Quay:
  `seanrobertwright/claude-mod-events`, `hooks/register.ts` (the
  `classic.Notification` handler), `hooks/events.ts` (`notificationData`),
  and `PROTOCOL.md` (the `attention.notification` row).
- Codex's advanced configuration page, `notify` and `tui.notifications`:
  <https://learn.chatgpt.com/docs/config-file/config-advanced>
- Quay on origin/master `597c7c1f`: `src-tauri/src/slices/bridge/routes.rs`
  (`apply_event`, `notification_type`, `is_subagent_turn`),
  `src-tauri/src/slices/pty/manager.rs` (`PtyManager::apply_notification`,
  `PtyManager::apply_plugin_event`), `src/slices/terminal/types.ts`
  (`notificationBlocks`), `src-tauri/sidecars/pig-bridge/src/main.rs`,
  `src-tauri/sidecars/codex-notify/src/main.rs`,
  `src-tauri/src/slices/bridge/opencode.rs`.

## What Quay does today

The event-bridge plugin's `classic.Notification` handler forwards every
notification, with no matcher, as an `attention.notification` event whose
data holds `notificationType`, `message`, and `title` and `agentId` when
present (`notificationData` in the plugin's `hooks/events.ts`).

`apply_event` sends that event to `PtyManager::apply_notification`.
`apply_notification` keeps the status the terminal had for `idle_prompt` and
`auth_success`, and sets Waiting for every other type, for an unknown type
and for a missing type. The frontend's `notificationBlocks` mirrors the same
rule. Waiting holds the terminal's A2A deliveries, and the attention queue
lists the terminal.

Two details that matter for the status rules:

- `is_subagent_turn` drops only `turn.*` events that carry `agentId`. An
  `attention.notification` with `agentId` still changes the terminal's status.
- The plugin also forwards Claude Code's `PermissionRequest` hook as
  `permission.requested`, the moment a permission dialog is about to show.
  `apply_plugin_event` has no arm for it, so it leaves the status unchanged.

## Notification types

The hooks reference lists these matcher values for `Notification`. "When it
fires" quotes or closely follows the reference. "Needs the operator" says
whether something on screen waits for a person. "Agent blocked" says whether
the terminal's own agent is stopped until then.

| Type | When it fires | Needs the operator | Agent blocked |
| --- | --- | --- | --- |
| `permission_prompt` | A tool use, or a sandboxed command's network request, needs approval, and the prompt has waited about six seconds with no typing | Yes | Yes |
| `elicitation_dialog` | An MCP server opens an elicitation form and nobody has typed for about six seconds | Yes | Yes, inside the MCP tool call |
| `elicitation_url_dialog` | An MCP server asks you to open a browser URL and nobody has typed for about six seconds | Yes | Yes, inside the MCP tool call |
| `quota_auto_resume_stale` | A claude.ai usage limit reset while the computer slept for more than about 30 minutes; Claude Code waits for Enter instead of continuing | Yes | Yes |
| `agent_needs_input` | A background session starts waiting on input while agent view is open in a terminal; also a teammate's terminal setup question, or auto mode's notice about classifier request charges, after about six seconds with no typing | Yes | Only for the setup question and the charges notice, which show in this terminal; a background session's wait does not stop this terminal's agent |
| `idle_prompt` | Claude finished responding about 60 seconds ago, nobody has typed since, and no background agent is still running | No | No, it is at its prompt |
| `auth_success` | Authentication completes | No | No |
| `auth_storage_failure` | Sign-in completes but the new credentials can't be saved; fires in place of `auth_success` | Worth knowing, nothing waits | No |
| `elicitation_complete` | An MCP server reports that a URL-mode elicitation is complete | No | No, the tool call resumes |
| `elicitation_response` | An MCP elicitation response is sent back to the server | No | No, the tool call resumes |
| `agent_completed` | A background session finishes or fails; only while agent view is open in a terminal | No | No |
| `quota_auto_resume_fired` | Claude Code continues the task after a usage limit paused it | No | No, it starts working |
| `quota_auto_resume_disabled` | Claude Code ends a usage-limit wait without continuing the task | Worth knowing, nothing waits | No, it is at its prompt |
| `plugin_notification` | A mod raises a notification with `$.ui.notify`; the hook's `title` is the mod's name unless the mod set one | No, a mod's message | No |

### Timing that matters

From the hooks reference's note on `Notification`:

- `permission_prompt`, `idle_prompt`, `elicitation_dialog` and
  `elicitation_url_dialog` share the timing of desktop notifications. In a
  terminal session they fire only when you seem to be away.
  `permission_prompt` fires once nobody has typed for about six seconds; the
  timer starts when the prompt appears, and each keystroke defers it. The
  reference points at `PermissionRequest` for a signal at once.
- A permission request or elicitation that arrives while another dialog is on
  screen keeps the same six-second timing, and its notification can arrive
  while the request still waits behind the open dialog.
- `idle_prompt` is not sent while any background agent, such as a background
  subagent, still runs, and not while Claude Code waits for a usage limit to
  reset.
- Under the Agent SDK's `canUseTool` callback (Claude Desktop and the VS Code
  extension), `permission_prompt` fires about six seconds after the request
  and is not deferred by typing. It doesn't fire if the request was answered
  sooner.
- The hook runs even with desktop notifications turned off:
  `preferredNotifChannel` changes only how you are alerted.
- Notification hooks can't block or change a notification.

So a Quay terminal where the operator answers a permission prompt or an
elicitation within six seconds gets no `permission_prompt` or
`elicitation_dialog`, but still gets `elicitation_response`, and today that
alone makes the terminal Waiting while the tool call carries on.

### When each type arrived

From the changelog, by the version that first carried it:

| Version | Change |
| --- | --- |
| 2.0.37 | Matcher values added for `Notification` hook events |
| 2.1.76 | MCP elicitation support added, with the `Elicitation` and `ElicitationResult` hooks |
| 2.1.198 | `agent_needs_input` and `agent_completed` added for background sessions in `claude agents` |
| 2.1.233 | `permission_prompt` fires under Claude Desktop and VS Code (the reference says it did not before this version) |
| 2.1.234 | The `quota_auto_resume_*` types (version per the reference; the changelog adds "Continue automatically at usage limit" here) |
| 2.1.246 | `permission_prompt` fires for a sandbox network request in a terminal session |
| 2.1.248 | `agent_needs_input` fires for a teammate's terminal setup question (version per the reference) |
| 2.1.288 | `auth_storage_failure` added (version per the reference); `idle_prompt` no longer fires while background agents run |
| 2.1.295 | `$.ui.notify` added for mods, the source of `plugin_notification` |
| 2.1.337 | The "waiting for your input" notification no longer fires while a background subagent waits on its own command or monitor |

The changelog does not name every type when it arrives; the rows marked "per
the reference" come from the version notes in the hooks reference. The
pattern is clear either way: types keep being added, and of the types whose
arrival the table dates (`agent_needs_input`, `agent_completed`, the
`quota_auto_resume_*` types, `auth_storage_failure` and
`plugin_notification`), most are informational.

## Other CLIs Quay hooks

`git grep attention.notification` on origin/master finds no emitter inside
Quay: the event reaches Quay only from Claude Code's event-bridge plugin.

- **Codex.** Quay's turn-end helper (`codex-notify` sidecar) runs through
  Codex's `notify` setting and posts `turn.completed`. Codex's docs say
  `notify` currently sends only `agent-turn-complete`. Codex's built-in
  `tui.notifications` can filter on `approval-requested`, but that drives the
  TUI's own desktop notification and reaches no hook. Quay reads Codex's
  blocked state from its OSC 7501 `blocked` report instead.
- **Antigravity.** Quay reads its OSC 7501 turn reports; `blocked` shows
  Waiting. No `attention.notification`.
- **OpenCode.** Quay builds `turn.started` and `turn.completed` itself from
  its OpenCode server watch (`opencode.rs`). No notification event.
- **PiG.** The `pig-bridge` sidecar maps PiG's extension events to
  `session.started`, `turn.started` and `turn.completed` only.

## Recommendation for unknown types

Switch `apply_notification` from a denylist to an allowlist, and fail toward
the status the terminal already had.

- Set Waiting only for the types that mean something waits on screen:
  `permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`,
  `quota_auto_resume_stale`, and `agent_needs_input`.
- Leave the status unchanged for every other known type, for an unknown type,
  and for a missing type. Log an unknown type once per launch with its name,
  so a new blocking type shows up in the logs and gets added.
- Change `notificationBlocks` in `src/slices/terminal/types.ts` with it.

Why not fail toward Waiting:

- A false Waiting is the bug P24 is fixing. It shows a working agent in the
  attention queue and holds its A2A deliveries. The current denylist already
  turns `elicitation_response`, `elicitation_complete`,
  `quota_auto_resume_fired`, `agent_completed` and `plugin_notification` into
  false Waitings.
- Claude Code keeps adding types, and the recent additions are mostly
  informational, so "unknown" is more likely to be harmless than blocking.
- The cost of missing a new blocking type is bounded. A real permission
  request is also forwarded at once as `permission.requested` from the
  `PermissionRequest` hook, independent of the notification type list, so the
  status-rules ticket (#1160) can make that event set Waiting if it wants a
  guarantee that permission requests always reach the queue.

Points the status-rules ticket still has to settle:

- `agent_needs_input` says the operator is needed, but for a background
  session in agent view this terminal's own agent may still be working. If
  Waiting must mean "this agent is blocked", it needs a separate marker; if it
  means "the operator is needed here", keep it on the allowlist.
- `elicitation_response` and `elicitation_complete` could move Waiting back to
  Working, since the tool call resumes, instead of only leaving the status.
- A notification with `agentId` comes from a subagent. A subagent's permission
  prompt still needs the operator, so it should keep counting, unlike a
  subagent's `turn.*` events.
- A missing type would only come from a Claude Code older than 2.0.37, which
  predates matcher values. Treating it like an unknown type is the simple
  choice.
