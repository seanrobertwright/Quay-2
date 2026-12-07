# P24 hook recordings

Recorded event-bridge traffic from real Claude Code sessions, for P24's regression
tests (the attention queue shows Waiting or Ready while an agent still works). Each
JSON file is one case: everything a host received from one `claude` session, in
arrival order.

## How they were recorded

`recorder/record_case.py` runs a loopback host that speaks the event-bridge wire
protocol (`/v1/events`, `/v1/commands`, `/v1/permission`), starts `claude` in a ConPTY
with `CLAUDE_EVENTS_*` pointing at it, types the case's prompt, and presses the keys
the case calls for. `recorder/make_fixtures.py` turns the raw recording into these
files: it removes local paths and the user name, and prints the status each record
leaves under Quay's rules on origin/master `597c7c1f` (`apply_event`,
`PtyManager::apply_plugin_event`, `PtyManager::apply_notification` and
`decide_permission` for a Normal-mode terminal).

The host is a stand-in for Quay's bridge, not a built Quay. It holds each
`/v1/permission` request for the case's `hostPermissionHoldSeconds` and then answers
`allow`, the way an operator answers Quay's permission card. It never sends commands.

Recorded with Claude Code 2.1.337, event-bridge plugin 0.1.0,
`CLAUDE_EVENTS_TOOLS=full` and `CLAUDE_EVENTS_PERMISSIONS=host`, the values Quay sets for
a Normal-mode terminal. Each session ran with `--permission-mode default`.

## File format

| Field | Meaning |
| --- | --- |
| `case`, `description` | Which case and what was done |
| `claudeArgs`, `prompt` | How `claude` was started and the prompt typed into it |
| `hostPermissionHoldSeconds` | How long the host held each permission request before answering |
| `keys` | Keys pressed, with `atMs` and why |
| `records` | What the host received, in order |

Each record has `atMs`, milliseconds from the moment the prompt was submitted
(negative before it), and a `kind`:

- `event`: one envelope from `/v1/events`, exactly as sent, in `envelope`. `byHand: true` marks an envelope that was written by hand, not recorded.
- `permission.asked`: a `/v1/permission` request, in `request`.
- `permission.answered`: the host's answer to that request.
- `permission.abandoned`: the host's answer could not be sent because the plugin had already hung up. The plugin waits 30 seconds, so the hang-up itself happens about 30 seconds after `permission.asked`.

To replay a case into Quay, feed each `event` envelope to `apply_event`. For each
`permission.asked`, register a pending request as `decide_permission` does, and resolve
it at the matching `permission.answered` or drop it at `permission.abandoned`.
`p24_replay_tests.rs` in the bridge slice does this: it replays each case into a
Normal-mode Claude terminal and checks the status after every record and the
`terminal-status` payloads the window receives.

## Cases

| File | Case |
| --- | --- |
| `foreground-long-command.json` | A foreground shell command that runs for 150 s |
| `background-shell.json` | A background shell command that runs for 90 s after the turn ends |
| `background-subagent.json` | A background subagent that runs a 90 s command after the turn ends |
| `permission-answered-by-host.json` | Two permission requests in one turn, each answered by the host after 15 s |
| `permission-falls-to-dialog.json` | Two permission requests the host holds past the plugin's 30 s wait, so Claude Code shows its own dialog; the dialog is answered 10 s after `permission_prompt` |
| `question-mid-turn.json` | An `AskUserQuestion` question in the middle of a turn, answered in the terminal |
| `plain-turn.json` | A turn that ends with nothing in the background |
| `unknown-notification-type.json` | The plain turn, then two notifications written by hand: an unknown `notificationType` and no `notificationType` |

The resolution of the "P24: Record the hook events behind a false Waiting" ticket lists
which cases show a false status and which record causes each one.
