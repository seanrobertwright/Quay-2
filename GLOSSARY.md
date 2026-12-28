# Glossary

The words Quay uses for one idea each. Use them in code comments, UI text and docs, and don't use
the words listed to avoid under each.

## Praxis Builder: graph runs

**Run canvas**:
The read-only drawing of a graph run's revision in the run's detail.
_Avoid_: live canvas, run overlay

**Graph canvas**:
The builder's editing canvas, called so when text needs to tell it apart from the run canvas.
_Avoid_: plain "the canvas" in text that mentions both

**Node phase**:
The host's own word for where a node stands in a run, the node's `phase` in
`aiws-graph-operator-view/1`, shown verbatim. Quay never shows the node's SDK `status` in its place.
_Avoid_: node state, node status

**Node panel**:
The read-only panel beside a graph run's run canvas for the node selected on it or in the node table.
_Avoid_: inspector, which stays the graph canvas's editing panel

**Node table**:
The table of a run's nodes under the run canvas.
_Avoid_: node list

## Shell

The parts of the redesigned shell, named in the shell redesign spec. The build replaces the rail,
the stage header and the status strip with these.

**Module bar**:
The permanent 48 px icon bar on the window's left edge: one icon per module, the terminal status
list, badges, the command palette and Settings buttons, and (while the status bar is hidden) the
spend ticker. Its buttons start at x = 0.
_Avoid_: rail, sidebar, activity bar

**Module**:
One of the five groups of Quay's features: Projects, Source control, Agents, Workflows and Project.
Each has one icon on the module bar and one panel.
_Avoid_: section, tool

**Panel**:
The column beside the module bar that shows the open module. Clicking the open module's icon
folds it.
_Avoid_: drawer, sidebar, side panel; "collapse" for folding it, since a project card collapses; and
"node panel", which is the run canvas's panel

**Project**:
A folder added to Quay, shown as one card in the Projects panel with its terminals and worktrees.
A worktree is not a project; it stays under the project it was made from.
_Avoid_: workspace, repo

**Project order**:
The order of the projects in the Projects panel, set by the user and kept between launches.
_Avoid_: sort order, ranking

**Hidden project**:
A project taken out of the Projects panel but kept in Quay, with its views and its place in the
project order, until the operator shows it again, or until a terminal starts or a room opens in it,
which shows it at once. A project with a running terminal or a live room, in its own folder or one
of its worktrees, cannot be hidden; its dormant terminals stay saved while it is hidden.
_Avoid_: archived, removed, which deletes the project; folded or collapsed, which are other things

**Selected repository**:
The root repository of the selected project; for a worktree, the repository it was made from. The
Source control module shows it. Selecting another worktree of the same repository does not change it.
_Avoid_: active repo, current project, when the repository is meant

**Terminal status list**:
The column of status dots under the Projects icon, one per terminal, shown whichever panel is open.
_Avoid_: badges, terminal chips

**Stage**:
The middle of the window, between the panel and the companion, where terminal panes and stage
tabs show.
_Avoid_: workspace, main area

**Stage tab bar**:
The 34 px bar on top of the stage that holds terminal and tool tabs, the layout switchers, Zoom and
the button that folds and unfolds the companion.
_Avoid_: stage header, which it replaces

**All tabs**:
The menu on the stage tab bar that lists every terminal and tool tab. It shows only while the tabs
don't fit, with the arrows that scroll them.
_Avoid_: tab list, tab overflow menu; and Earlier, which holds only locked surfaces

**Companion**:
The right-hand column that shows what the selected terminal is working on. The operator can fold
it, which gives the stage its width; it unfolds when the operator asks for something in it, not when
an agent does.
_Avoid_: drawer, GitHub drawer, side panel; and "collapse" or "hide" for folding it

**Fold**:
To put the panel or the companion out of sight so the stage takes its room; unfolding brings it back
as it was. A folded column keeps its state.
_Avoid_: collapse, which is what a project card does; hide, close

**Companion view**:
One of the companion's views: Pull request, Ticket, Repository, Activity, Surface, Run, Topos or Inspector.
_Avoid_: tab, mode

**Terminal link**:
A terminal's two recorded slots, a ticket and a pull request, each with the source that set it
and whether it is pinned.
_Avoid_: association, binding

**Viewed ticket**, **viewed pull request**:
A ticket or pull request the companion shows for the selected terminal that its terminal link does
not hold, such as one picked in the Source control panel or a blocker the Ticket view shows. It
never counts as a link and is not saved: selecting another terminal, merging the link's pull
request, picking a slot on the terminal link's switch, or a restart ends it. **Link to** over the view pins it to the terminal.
_Avoid_: opened ticket, since opening one no longer links it; preview

**Readiness card**:
The card at the top of the companion's pull request view: headline, merge control and the Checks,
Comments, Files and Commits cells.
_Avoid_: merge box

**Status card**:
The card at the top of the companion's ticket view: headline, one state-driven button and the
Blocked by, Comments, Pull request and Details cells.
_Avoid_: issue summary

**Lens**:
A view that slides over the terminal, from the module bar side to the companion's edge, or to the
window's edge while the companion is folded, and leaves the companion as it is: the diff lens, the
run lens and the Topos lens.
_Avoid_: wide mode, overlay, flip

**Lane**:
The ticket's four-step bar (Ticket, Terminal, Pull request, Merged) and state on a terminal row in
the Projects panel.
_Avoid_: pipeline row, card

**Card section**:
A part of a project card in the Projects panel, under its terminals, with a header that folds and
unfolds it, such as Worktrees or Files.
_Avoid_: subpanel, since a panel is the whole column; drawer

**Files section**:
The card section that shows, as a tree, the folders and files of the project's folder or of the
worktree of the card's selected row. It opens a file in VS Code and never shows a file's contents.
_Avoid_: file explorer, file tree, Files module, since it is not a module

**Action card**:
A suggested next step drawn directly under its row in the Projects panel: an Implement ticket card
under a Ready to start row, or a Review changes card under a lane. It says why it appeared and what
it will send, and sends nothing until the operator confirms. At most 10 are open at once; each
other one is a chip on its row, "Ready to run" or "Review ready", that opens it. A dismissed one
stays away until its subject changes, and Undo or Restore brings it back. Not a project card, a
Quay card, the readiness card or the status card.
_Avoid_: card (alone), suggestion, recommendation

**Pie menu**:
The two-ring neon wireframe menu that opens at the pointer.
_Avoid_: radial menu, marking menu, context menu

**Stroke**:
One pie menu selection: press, drag toward an action, release. Named by direction (N, NE, ...).
_Avoid_: gesture, swipe

**Second ring**:
The pie menu's outer ring, reached by pushing past the first ring from an action that has
sub-actions.
_Avoid_: submenu, outer menu

**Shell-wide warning**:
A dismissible banner under the stage tab bar for a problem that affects the whole window,
such as an inherited RedirectionGuard.
_Avoid_: status message, toast

**Thinking orb**:
The dotted 3D indicator Quay shows while a view loads or an agent works.
_Avoid_: spinner, loader, loading dot

**Settings dialog**:
The modal dialog for Quay's app-wide settings, opened from the module bar. Distinct from the
Project panel, which holds actions and settings for the selected project.
_Avoid_: preferences modal, options, config

**Conversation history**:
The Agents panel entry for browsing the selected project folder's retained Group chat
records, A2A exchanges and agent/operator sessions in a shared read-only dialog (#1174). A room
remains a room; an agent/operator history belongs to one agent session, and an A2A history belongs
to one project folder. Distinct from Session history, which offers to resume past Claude sessions.
_Avoid_: chat room, session history

**Status bar**:
The optional full-width bar along the bottom edge of Quay's window that shows app-wide signals
(selected project and branch, today's spend, waiting count, Archon health, and GitHub while polling
is in trouble) and the button that mutes chimes. Distinct from the removed stage-only status strip
and from an agent surface's strip.
_Avoid_: status strip, footer, bottom bar

**Polling marker**:
The dot and text left of Refresh in Source control's header that say how polling of the selected
project stands, such as "Polling · checked 2:14 PM". Its time is the last successful check, whether
or not that found a change. The "checked" time on another project's row in the Projects panel is not
the marker's: it is when the last read that got that project's tickets finished. A project with no
GitHub remote isn't polled, so it shows no marker.
_Avoid_: freshness label, sync status, Live marker

**Change probe**:
The conditional request a check of the selected project sends first, to ask GitHub whether any issue
or pull request changed. It says that something changed, not what, and the GitHub views then reload.
A check that only reports a rate limit one of the views ran into sends no request.
_Avoid_: refresh, which is the operator's; sync, fetch

**Checks probe**:
The conditional request a check sends after the change probe for each of the most recently updated
open pull requests with a pending check, to ask GitHub whether its check runs changed. With no check
pending, none is sent.
_Avoid_: CI poll, status check

**Chime**:
One of Quay's two sounds: the completion chime when an agent's turn ends, and the attention
chime when something joins Waiting on you. Quay makes no other sound.
_Avoid_: notification sound, alert sound, beep

**Muted**:
Quay's state while the Sound chime setting is off, so no chime plays. Muting and unmuting turn
that one saved setting off and on, from wherever it is done, and Quay stays muted across launches
until it is unmuted. The chime volume is kept while muted.
_Avoid_: silent mode, do not disturb, sound off

**Chord prefix**:
The key combination that starts a chord: `Ctrl+Shift+B`, unless the operator picks another in
Settings. Quay keeps it, so the terminal doesn't get it.
_Avoid_: prefix chord, prefix key chord, leader key, plain "prefix" where an A2A message prefix could be meant

**Chord**:
The chord prefix, then one more key, which runs an action: `Ctrl+Shift+B z` zooms the pane. A
shortcut pressed in one go, such as `Ctrl+K` or `Alt+1`, is not a chord.
_Avoid_: chord for the chord prefix alone, key sequence

## Agent surfaces

The terms of the A2UI surfaces spec.

**Surface**:
One piece of UI an agent describes to Quay through a tool call, which Quay draws with its own
components. Say "agent surface" where the text also means parts of Quay's own window.
_Avoid_: widget, artifact, card (Quay's own cards are not surfaces)

**Typed tool**:
A Quay tool that takes content and lays it out itself: `quay_ask`, `quay_review`, `quay_board`.
_Avoid_: simple tool, shortcut

**Raw tool**:
`quay_surface`, the tool that takes A2UI messages as the agent wrote them. A surface sent through it
is a raw surface.
_Avoid_: A2UI tool, low-level tool

**Guide tool**:
`quay_surface_guide`, the tool that teaches the raw format when an agent asks.
_Avoid_: help, docs tool

**Engine**:
The official A2UI packages' message handling, data model and validation, without their components.
_Avoid_: renderer, which also covers Quay's components

**Quay's catalog**:
The components and functions a surface may use, all of them drawn or run by Quay.
_Avoid_: basic catalog, which is the standard's own

**Board**:
A surface that shows how a run stands, sent whole each time through `quay_board`. It asks for nothing.
_Avoid_: dashboard, status card

**Place**:
Where its agent has a surface drawn: `companion`, `tab` or `strip`. Fixed for the surface's life. The
operator can have a raw surface in the companion drawn as a stage tab and back, which leaves its place.
_Avoid_: location, slot, target

**Strip**:
The line a board or a raw surface with that place has on its terminal's pane, which opens over the
terminal.
_Avoid_: banner, status strip (removed from the shell); and "reply strip", which is a lens's foot

**Surface view**:
The companion view that shows the selected terminal's surfaces that are drawn in the companion: those
with that place, but for the ones the operator has moved to a stage tab.
_Avoid_: question view, inbox

**Surface frame**:
What Quay draws around every agent surface, naming the terminal and its CLI.
_Avoid_: chrome, wrapper

**Asking surface**:
A live surface with an action to its agent that the operator has not taken yet.
_Avoid_: pending surface, open question (one kind of it)

**Wait**:
The bounded time a tool call stays open for the operator's answer. The surface outlives it.
_Avoid_: timeout, which is the CLI's own limit on the call

**Settled**:
Said of a surface whose answer has been given, or of a board marked done or failed. It takes one answer
each time it is settled: a raw one can be reopened.
_Avoid_: closed, completed

**Reopened**:
Said of an answered raw surface its agent updated: it is live again, at the end of the queue, and shows
the answer it had.
_Avoid_: unlocked, restored

**Ended**:
Said of a surface whose terminal exited before it was settled.
_Avoid_: dead, orphaned

**Withdrawn**:
Said of an asking surface its agent deleted before the operator answered.
_Avoid_: cancelled, retracted

**Locked**:
Said of a surface that is settled, ended or withdrawn: it can be read, and not answered.
_Avoid_: frozen, archived

**Earlier**:
The fold beneath a terminal's questions in the Surface view that its locked surfaces drawn in the
companion are in, and the menu on the stage tab bar that the active project's locked surfaces drawn in
tabs are in once their tabs are left.
_Avoid_: history, archive

**Surface record**:
The daily file of what became of agent surfaces, from shown to rejected, without their content. It is in
the `surfaces` folder beside the logs.
_Avoid_: surface log, history, audit trail

**Card record**:
The daily file of what became of action cards, and of every ticket and pull request linked to a
terminal, without their content. It is in the `cards` folder beside the logs and the surface record, which is the other record.
_Avoid_: card log, history, audit trail

**Relay**:
The stdio program that connects a CLI with only static configuration to Quay's MCP server.
_Avoid_: proxy, bridge (the event bridge is another thing)

**Connect**:
The control that writes the relay's entry into a CLI's own configuration, and removes it again.
_Avoid_: install, register

**Quay card**:
A decision Quay itself asks for: a permission request or one of the Run view's decisions. It carries
the Quay mark and is never a surface.
_Avoid_: modal, dialog, surface

**Quay mark**:
The accent edge and glow and the QUAY badge on a Quay card. In a lens the badge stands alone. Quay never
draws it on an agent surface, which can only show a picture of it inside its frame.
_Avoid_: brand, highlight

## Group chat

The terms of the Group chat spec. The feature page, `docs/features/group-chat.md`, describes the
feature as built.

**Group chat**:
An orchestrated deliberation in a stage tab: the operator states a problem, a team of agents proposes
and reviews in fixed phases, and the operator decides at a gate what happens to the plan. It is the
feature's name and the name on everything the operator sees.
_Avoid_: council (the Tri-Agent Council is a swarm preset), channel, workspace

**Room**:
One Group chat, from its creation to its record.
_Avoid_: session, which is a CLI's; conversation, thread

**Seat**:
One agent's place in a room: a CLI, its flags and, for a participant, a perspective. A seat has no
terminal during deliberation.
_Avoid_: slot, member, agent terminal

**Participant**:
A seat that proposes and reviews. A room has 2 to 9.
_Avoid_: voter, member

**Synthesizer**:
The seat that merges the proposals into a draft plan and lists the open disagreements. It makes no
proposal and gives no verdict.
_Avoid_: facilitator, judge; and moderator, which is Quay

**Perspective**:
A participant seat's optional one-line point of view, such as Security or Testing.
_Avoid_: lens, which is a view that slides over the terminal; role, persona

**Group chat preset**:
A saved team: a title, a description, the seats with their perspectives, the CLI defaults and the
limits.
_Avoid_: swarm preset, which is another catalog; template

**Phase**:
One step of a deliberation: Opening, Proposals, Debate, Synthesis or Review. Quay moves the room from
one to the next, and no model does.
_Avoid_: stage, which is the middle of the window; step; and node phase, which is a graph run's

**Proposals**:
The phase in which every participant answers the problem in parallel, without seeing another's answer.
_Avoid_: brainstorm, first round (a round starts with a Synthesis)

**Debate**:
The optional phase between Proposals and the first Synthesis, in which each participant answers one
or two other seats' proposals. Only the Synthesizer reads the replies. The New Group chat dialog's
option for it is named **Debate round**, but the Debate is not a round in the round cap's sense: it
comes before round 1 and never counts toward the cap.
_Avoid_: debate turn for the whole phase; cross-examination, rebuttal round

**Synthesis**:
The phase in which the Synthesizer writes a draft plan from the proposals or from the last Review.
_Avoid_: summary, merge

**Review**:
The phase in which every participant answers the draft with a verdict.
_Avoid_: vote, critique; and code review, which is another thing

**Round**:
One Synthesis and the Review that follows it.
_Avoid_: iteration, cycle

**Round cap**:
The most rounds a room runs by itself. The operator can grant one more at a time at the gate.
_Avoid_: round limit, max rounds

**Turn**:
One seat's reply in one phase. It takes up to three seat runs.
_Avoid_: message, response

**Seat run**:
One headless CLI process started for a turn.
_Avoid_: plain "run" where a graph run or a work order could be meant

**Verdict line**:
The last line of a Review reply: exactly `VERDICT: AGREE` or `VERDICT: OBJECT`.
_Avoid_: vote, sign-off

**Unreadable turn**:
A turn whose reply lacks the shape its phase requires, such as a Review reply with no verdict line.
_Avoid_: malformed reply, parse error

**Failed turn**:
A turn that reached its timeout, exited with an error, came back empty or denied, or stayed unreadable
after its re-prompt.
_Avoid_: error, crash

**Cut-off turn**:
A turn that died because Quay stopped. It is not a failed turn.
_Avoid_: interrupted turn, failed turn

**Sits out**:
Said of a seat whose turn failed and failed again on its retry: the phase goes on without it.
_Avoid_: skipped, dropped

**Benched**:
Said of a seat that sat out two phases in a row: it gets no more turns in the room.
_Avoid_: removed, disabled, kicked

**Interjection**:
An operator message to the whole room, which every seat receives at the start of the next phase.
_Avoid_: comment, nudge, steer

**Quay (moderator)**:
Quay as a speaker in a room's stream: its fixed phase prompts, shown word for word.
_Avoid_: system, facilitator

**Consensus**:
Every participant who answered a Review agreed, and the quorum answered.
_Avoid_: majority, agreement

**Quorum**:
Two-thirds of a room's participant seats: the fewest that must answer a Review for it to reach
consensus.
_Avoid_: threshold, supermajority

**Consensus gate**:
Where a room stops for the operator's decision on its plan. No agent changes a file before it. Say
"the gate" where the text is clear.
_Avoid_: approval screen, checkpoint; and Machina's gate, which checks a deliverable

**No-consensus gate**:
The gate a room reaches without consensus: the operator picks the leading draft or a competing option
before acting on it. Discard needs no pick.
_Avoid_: deadlock screen

**Deadlock summary**:
What the Synthesizer writes for a No-consensus gate: the leading draft, up to three competing options
with the seats that back each, and the open objections.
_Avoid_: stalemate report

**Gate plan**:
The plan the gate shows, in six fixed sections. At a Consensus gate it is the draft the seats agreed
to, word for word, except Reservations, which Quay fills with the reasons the seats gave with their
Agree in the final Review, word for word under each seat's name.
_Avoid_: final plan, summary

**Facts panel**:
The panel at the gate that Quay writes from the room's own record: the result, the verdicts, the seats
that sat out, the interjections and the spend. No model writes it.
_Avoid_: stats, summary

**Closing turn**:
A single Synthesizer turn that ends a room with a plan: the deadlock summary or the work order drafts.
It runs even when the room budget is reached.
_Avoid_: final turn, wrap-up

**Handoff**:
Giving the approved gate plan to what will do the work: one terminal, or Machina as work orders.
_Avoid_: execution, launch

**Room budget**:
The dollars a room may spend, counted from its priced seats. The room pauses when it is reached.
_Avoid_: cost cap; and daily spend limit, which is Quay-wide

**Unpriced seat**:
A seat whose CLI reports tokens and no dollars. Quay shows its tokens and never guesses a price.
A seat whose CLI reports dollars has unpriced tokens too when a turn used tokens but reported
exactly $0: Quay names those tokens and counts none of that turn's dollars.
_Avoid_: free seat

**Limits line**:
The line in the New Group chat dialog that states the most turns the room can run, the rounds, the
pool size, the budget and how many seats are unpriced.
_Avoid_: estimate

**Phase card**:
The card a phase has in a room's stream.
_Avoid_: message, bubble

**Roster**:
The rail in the Group chat stage tab that lists the seats with their state, spend and verdicts.
_Avoid_: member list, sidebar

**Control bar**:
The bar on top of the Group chat stage tab: the room's status, its progress, the pool, the spend
meter, Pause and Stop.
_Avoid_: toolbar, header

**Spend meter**:
The control bar's reading of a room's dollars against its room budget, with the unpriced seats'
tokens beside it.
_Avoid_: cost bar; and spend ticker, which is the module bar's

**Pause band**:
The band under the control bar that says why a room is not running and carries the actions for it.
_Avoid_: banner; and shell-wide warning, which is for the whole window

**Room status**:
Where a room stands: Running, Paused, At the gate, Handed off, Plan saved, Discarded or Stopped. The
last four are final.
_Avoid_: Ended, which is said of a surface; state

**Live**:
Said of a room that is Running, Paused or At the gate.
_Avoid_: active, open

**Waiting**:
Said of a live room that cannot go on without the operator, for any reason except that the operator
paused it.
_Avoid_: blocked, stuck; and wait, which is a tool call's bounded time

**Interrupted**:
The pause a Running room comes back in after Quay stopped.
_Avoid_: crashed, recovered

**Room record**:
A room that is over, kept read-only for 90 days.
_Avoid_: "record" alone, since the surface record and the card record are other things; history, archive

**Room item**:
The attention queue's item for a waiting room.
_Avoid_: notification, alert

## System One

The words for the System One connection: the one app-wide service that knows which backend
answers quick typed judgments (a choice, a yes or no, a probability), can reach it, and shows its
state in the status bar and in Settings › Connections.

**System One choice**:
The one app-wide setting for which backend answers: local only (the default), local first or hosted
first. An unrecognised stored value reads as local only.
_Avoid_: mode, routing, provider setting

**Local-only project**:
A project whose folder, or a folder above it, holds the claude-mods marker file
`.claude/system-one-local-only`. System One from that project is the local model or nothing,
whatever the System One choice says.
_Avoid_: private project, offline project

**Local model**:
The `laya-serve` answering on a loopback port on this machine, called Laya in the status bar.
_Avoid_: local server alone, which says nothing of what it serves; Laya app, which is the unrelated
desktop app

**Hosted model**:
Jev, answering at `https://api.typesafe.ai` with the operator's key.
_Avoid_: cloud model, remote model

**Unavailable**:
Said of a backend that is unreachable or busy (Laya `503`; Jev `429` or `529`), and so of a System
One that has no backend able to answer. A failed or unsure single answer doesn't make a backend
unavailable.
_Avoid_: down, offline, failed

**Supervised**:
Said of a local model Quay started: Quay owns its lifetime, probes it, restarts it and stops it.
_Avoid_: managed, owned

**Adopted**:
Said of a local model someone else started, found on the configured port by its identity check.
Quay uses it and probes it, but never restarts or stops it.
_Avoid_: attached, external, borrowed

**Gave up**:
Where a supervised local model ends after its last restart fails. Quay stops restarting it and
waits for Restart, though it still adopts a `laya-serve` started by hand.
_Avoid_: crashed, dead, failed
