# Conversation history

Open **Agents → Conversation history** to browse the selected folder's retained Group chat rooms,
A2A exchanges and agent/operator sessions. **View conversation** on an agent or a Group chat opens
the same read-only dialog. Opening history does not resume an agent, send a message, restart a room
or grant permission. **Session history** remains the separate Claude resume feature.

Messages have named speakers and times. A2A records belong to the exact project or worktree folder;
broadcasts appear as explicitly named per-recipient deliveries. The participant filter accepts a
recorded participant ID and includes both sides of that participant's exchanges.

The viewer opens at the latest entries. Scroll upward or choose **Load older** to read earlier
pages. New arrivals follow only at the bottom. Otherwise **New messages** jumps back to the latest.
Large messages have **Previous part** and **Next part** controls. Content is displayed as text,
including any HTML a message contains.

## Coverage

New capture starts on the first run of upgraded Quay, independently of whether the dialog is open,
and survives restart. No old CLI transcripts are imported. Existing Group chat records are available
immediately. Session identity includes provider and folder: resuming continues that session's history;
a fresh session starts another.

| Source | Coverage |
| --- | --- |
| Group chat | Saved moderator prompts, seat replies, Synthesizer drafts, operator interjections and room outcomes. Existing truncation notices remain visible. |
| A2A | Messages, per-recipient broadcasts, delivery outcomes and recorded replies. Names and participant IDs survive terminal closure. |
| Claude Code with event bridge | **Partial history**: reported prompts, replies, AskUserQuestion questions/results and permission exchanges observed by Quay. Question results with unreported authorship are credited to Quay. CLI-native decisions and missing plugin events are unavailable. |
| Codex with turn-end helper | **Partial history**: the latest input and answer of each reported completed turn. Earlier thread inputs are not imported. Interrupted turns and CLI-native questions/permissions are unavailable. |
| OpenCode | Agent/operator **History unavailable**: the current bridge supplies a terminal ID rather than resumable session identity. A2A remains available. |
| PiG | Agent/operator **History unavailable**: the bridge process ID is not resumable session identity. A2A remains available. |
| Other integrations | Agent/operator **History unavailable** until attributable session dialogue is reported. Available A2A and room records still work. |

Adapter fixtures live in `src-tauri/src/slices/conversation_history/fixtures/dialogue.json`.
Missing answers appear as Quay status entries, never invented replies. Automatic decisions, timeouts
and abandoned requests are credited to Quay; delivered human decisions are credited to Operator.
Raw tool output and internal reasoning are excluded. An abrupt app termination can lose events
still in the bounded capture queue; unknown gaps cannot be inferred.

## Retention and export

In **Settings → General → Conversation history**, set retention in whole days and storage in GiB.
Defaults are **90 days per entry** and **1 GiB** shared across new A2A and agent/operator history in
all folders. Backend settings apply at startup, even before Settings opens. Age does not reset when
a conversation receives a new message.

Age or storage pressure removes entries, whichever applies first. Storage accounting reserves space
for content, indexes and metadata, so cleanup can start before the physical database reaches its
limit. The minimum is 64 KiB (reserved store overhead); a limit that small cannot retain entries.
Freed database pages are reclaimed. Fully removed conversations leave a bounded global gap notice.
Increasing a limit cannot recover removed history.

A reduction that removes entries first shows the affected conversations and three choices:

- **Export then apply** saves the complete retained context of affected conversations as Markdown
  through a native save dialog, then saves the limits and prunes.
- **Apply without export** saves the limits and prunes without a copy.
- **Cancel** keeps the existing limits.

Cancelling or failing an export leaves the old limits in force. New capture or additional expiry
invalidates a stale preview: review it again before applying. Exports include identity, speakers,
epoch-millisecond times, recipients, outcomes and known gaps. Choose a destination outside Quay's
managed data folder. Exported files are outside the history budget.

Group chat keeps its existing policy: 90 days after a room ends, with live rooms never pruned by that
policy. These controls never remove CLI files, exports or room records. Pruning never resolves a
permission or stops an agent.

## Bounds and failures

Queries return at most 40 summaries or entries. The viewer retains and renders at most 80 entries,
showing at most 2,048 Unicode characters per entry; larger content is read in 2,048-character parts.
Store tests traverse at least 10,000 equal-time entries while new entries arrive. Capture is bounded
to 64 queued events and 32 MiB of message content; one capture is limited to 16 MiB. Oversized events,
queue overflow, capture during a retention commit and failed writes produce partial-history notices without interrupting delivery or
permission enforcement.

Read failures offer **Retry**. Unavailable sources explain their missing capability. Empty history
means no entries are retained in the selected view; it does not promise a complete transcript.
Investigate persistent errors before relying on capture. A corrupt database is not automatically
replaced, preserving its file for recovery.
