# Group chat

**Group chat** puts one hard question to a team of agents and runs their deliberation for you. You state a problem and pick a team of 2 to 9 participant **seats** plus a **Synthesizer**, each running one of Quay's agent CLIs. Quay then moves the room through fixed **phases**: every participant proposes an answer, the participants can answer each other's proposals in an optional **Debate**, the Synthesizer merges the proposals into a draft plan, and the participants review the draft until they agree or the round cap is reached. Then the room stops at a **gate**, and you decide what happens to the plan.

Deliberation is read-only. No agent is launched with a way to change your files, Quay checks the working tree after every phase, and nothing starts work until you approve the plan at the gate. Approving hands the plan to one terminal, or to Machina as work orders.

A **room** is one Group chat, from its creation to its record. A room keeps running when its tab is closed, asks for you in **Waiting on you** when it can't go on, comes back after a restart, and leaves a read-only record when it is over.

---

## Starting a room

Open the **New Group chat** dialog from the **Group chats** section of the Agents panel, or choose **New Group chat** in the command palette. The room belongs to the folder selected when you start it: a project, or one of its worktrees. Its seats run in that folder for the room's whole life.

The dialog has your presets on the left and the room's setup on the right:

- **The problem.** What you want the team to answer. It goes to every seat word for word.
- **The team CLI and its flags**, and the Synthesizer's CLI. The Synthesizer defaults to the team CLI.
- **The seats.** One row per participant, with its **perspective** and its CLI: Team default, or an override with flags of its own. A perspective is a one-line point of view, such as Security or Testing. A blank one makes the seat a generalist. A seat's name comes from its perspective, or from its CLI when the perspective is blank.
- **The limits:** the round cap, the turn timeout and the room budget, described under [What a room costs](#what-a-room-costs-and-how-it-is-bounded).
- **Debate round** (*experimental*). A checkbox beside the limits that adds one [Debate](#the-debate) between Proposals and the first draft. It is off by default and fixed once the room starts.

The footer holds the **limits line** and **Start Group chat**. The limits line updates as you change the seats, the rounds, the budget and the Debate round. It reads, for example, `Up to 12 turns · 3 rounds · 5 runs at a time · $10 budget · 0 of 3 seats unpriced`. With the Debate round on, it counts the Debate's turns and says `debate on` after the rounds. It never estimates dollars or time. Start is the confirmation, whatever the room's size.

A folder has at most one live room. A project and each of its worktrees can each have one. When the folder already has a live room, Start is refused and the dialog offers to open that room instead. Starting a room opens its stage tab.

### The CLIs a seat can run on

A seat runs on one of the CLIs that report their turns as JSON: **Claude**, **Codex**, **PiG**, **OpenCode** and **Antigravity**. A CLI that isn't installed is listed, off, and marked **Not installed**. In a project with workspace hooks or custom agents, Antigravity is listed and off with the reason, such as **Project has workspace hooks**, and Quay refuses to start a room with an Antigravity seat or Synthesizer there: see [What a seat loads, and its network](#what-a-seat-loads-and-its-network). Quay doesn't check sign-in: a seat on a signed-out CLI fails its turn under the usual rules.

A seat takes only the flags that pick its model and how hard it thinks. Every other flag is refused by name when you start the room:

| CLI | Flags a seat takes |
| --- | --- |
| Claude | `--model`, `--effort`, `--fallback-model` |
| Codex | `-m` or `--model`; `-c` or `--config` for `model_reasoning_effort`, `model_reasoning_summary` or `model_verbosity` |
| PiG | `--model`, `--provider`, `--thinking` |
| OpenCode | `-m` or `--model`, `--variant` |
| Antigravity | `--model`, `--effort` |

### Presets

A **Group chat preset** is a saved team: a title, a description, the seats with their perspectives, the CLI defaults, the round cap, turn timeout and room budget, and the **Debate round** setting. Picking one fills the form in. **Save this team as a preset** saves the form under a title of your own.

The built-in presets put every seat on the team CLI and every limit at its default, and the Debate round off, so picking one clears the checkbox:

| Preset | Perspectives |
| --- | --- |
| Codebase Review | Architecture, Security, Performance, Testing, Maintainability |
| Architecture Review | Simplicity, Scalability, Failure modes, Migration path |
| Bug Triage | Reproduction, Root cause, Regression risk |

Your presets follow the swarm presets' rules: a built-in title is refused in any letter case, saving under an existing title replaces that preset, a blank title or an empty team is refused, and built-in presets can't be removed. A preset saved before Quay had the Debate round loads with it off. Group chat presets and swarm presets are separate catalogs: the Tri-Agent Council is a swarm preset.

---

## The phases

Quay runs the deliberation. It moves the room from phase to phase, schedules every turn, and uses fixed prompts. No model decides when the room moves on or stops. A **turn** is one seat's reply in one phase.

1. **Opening.** Quay posts your problem to the room. No turn runs.
2. **Proposals.** Every participant answers the problem in parallel, without seeing another's answer.
3. **Debate**, only in a room with the Debate round on. Every participant answers one or two of the other seats' proposals: see [The Debate](#the-debate).
4. **Synthesis.** The Synthesizer merges the proposals, and any Debate replies, into a draft plan and lists the open disagreements.
5. **Review.** Every participant answers the draft. Each reply ends with exactly `VERDICT: AGREE` or `VERDICT: OBJECT`, with the reason above it.
6. A **round** is one Synthesis and the Review after it. The Debate comes before round 1 and doesn't count toward the round cap. Rounds repeat until a Review reaches consensus or the room reaches its round cap.
7. **The gate.** The room waits for your decision.

Every Proposals, Debate, Synthesis and Review prompt, the deadlock summary's and the work order drafting turn's tells the seat its name as the roster and the stream show it, and its perspective when it has one, so a seat that names itself uses the name the room shows. Since each participant's prompt names it, the stream keeps each seat's prompt behind **Show Quay's prompt** under that seat.

Every prompt states a length cap in words: 500 for a proposal, 300 for a Debate reply, 200 for a Review answer and 1,000 for a draft. A reply over its cap is never rejected, and the stream shows it in full. The copy Quay relays to the other seats is cut at twice the cap, with a marker that says Quay cut it. A draft is never cut. Quay keeps at most 1 MB of any one reply.

Every draft has the same headings: **Problem**, which Quay fills with your problem word for word, **Agreed approach**, **Rationale**, **Work breakdown** (a numbered list of tasks), **Risks and open questions**, and **Reservations**. A draft that lacks one gets one corrective re-prompt.

### The Debate

The **Debate round** stays *experimental* after [P25 pilot: run and judge](https://github.com/seanrobertwright/Quay-2/issues/1214). In all three of the pilot's problems, the first draft dealt with more valid objections when the room had the Debate. In one problem, though, the plan at the gate was worse than without it. See [the pilot's result](https://github.com/seanrobertwright/Quay-2/issues/1214#issuecomment-7677036326). It stays off by default.

A room with it on runs one Debate after Proposals. Each participant gets the other seats' proposals and writes one reply, of at most 300 words, to one or two of the other seats. Each seat it answers gets a heading of its own, `## To <seat name>`, over a list of items that start with `Objection:`, `Question:` or `Concession:`. A seat that made no proposal can still answer the others, but no seat can answer it.

Quay checks only the headings: one or two, each naming another seat that made a proposal, and none twice. A reply that fails the check gets one corrective re-prompt. Quay drops any text before the first heading.

The seats answered don't see the replies and can't respond. Only the Synthesizer reads them, when it writes round 1's draft. Its prompt also names the participants that sent no reply, and says their silence is not agreement.

When at least one seat replied, the Synthesizer is asked to end that draft with a **Debate outcome** after its open disagreements: the objections that changed the draft and those still unresolved, each with the seat that raised it. It isn't part of the plan. A draft without it gets the one corrective re-prompt. If the new draft has every plan heading but still no Debate outcome, Quay accepts it and shows "The Synthesizer gave no debate outcome." Quay itself names the seats that sent no Debate reply, or says "No seat sent a Debate reply." in the outcome's place when none did. When the Synthesizer wrote round 1's draft, that round's Review prompt carries its Debate outcome, if it gave one. Later ones don't.

A room debates at most once, with at most one Debate turn per participant. **Another round** and **Send to Review** at the gate never start another Debate. Pause, Stop, failed turns, the budget and the working-tree check work in the Debate as in any phase.

### Consensus

A Review reaches **consensus** when every participant who answered it agreed, and at least two-thirds of the room's participant seats answered: the **quorum**. A seat that sat out doesn't block consensus, but a Review below quorum can't reach it, and the room goes on to another round. The first Review can reach consensus. The room then stops at a **Consensus gate**.

A room that reaches its round cap without consensus runs one more Synthesizer turn, the **deadlock summary**: the leading draft, up to 3 competing options with the seats that back each, and the final round's open objections word for word. The room then stops at a **No-consensus gate**.

### Interjections, Pause and Stop

- **Interject.** Type a message in the box at the bottom of the tab. It appears in the stream at once, and Quay adds it word for word, marked as from you, to the start of every prompt in the next phase, the Synthesizer's included. Turns already running aren't disturbed. The hint under the box names the phase your message will join. An interjection goes to the whole room.
- **Pause** lets running turns finish and keeps their replies, then starts no new turn until you choose **Resume**.
- **Stop** asks for confirmation in the control bar. It kills running turns at once, throws away their partial replies, and ends the room as Stopped. Stop works while a room is Running or Paused. At the gate, the room ends through the gate's own actions.

---

## Read-only deliberation

Each seat run is one headless CLI process, started from an argument list with the prompt on standard input (Antigravity takes it as the value of `-p`). No seat runs with a skip-permissions or sandbox-bypass flag. Each CLI runs read-only in its own way:

| CLI | How a seat runs | What keeps it read-only |
| --- | --- | --- |
| Claude | `claude -p --output-format json --permission-mode plan --strict-mcp-config --disable-slash-commands --setting-sources user --disallowedTools WebFetch WebSearch`, with `--append-system-prompt-file <file>` when the project has a `CLAUDE.md`, then `--resume <session id>` | Plan mode, running without your MCP servers and skills |
| Codex | `codex exec --json --sandbox read-only --ignore-user-config -c web_search="disabled" -c features.apps=false -c features.plugins=false -c features.browser_use=false -c features.hooks=false`, then `codex exec resume <session id>` with the same overrides | Codex's read-only sandbox. Your Codex configuration is left out, except the Windows sandbox mode you set up for Codex |
| PiG | `pig -p --mode json --tools read,grep,find,ls --no-mcp --no-approve`, then `--session <session id>` | A tool list with no write, edit or shell tool, and no MCP servers. PiG has no sandbox, so the working-tree check is what enforces it |
| OpenCode | `opencode run --format json --agent plan --pure`, then `-s <session id>` | A per-launch configuration that denies every tool except reading and searching files, with the folder's own OpenCode configuration left out |
| Antigravity | `agy -p <prompt> --output-format json --disable-slash-commands --settings <file>`, then `--conversation <id>` | A settings file in the room's own folder that denies file writes, shell commands, MCP tool calls and URL fetches, and allows every file read |

Claude and Codex seats can run reading and analysis commands, such as tests, builds and grep, except a Codex seat on Windows with no sandbox mode set up, described below. PiG, OpenCode and Antigravity seats can't run any command: they read the project with their file tools, and each phase's prompt tells them so.

On Windows, a room with a Codex seat shows which Windows sandbox mode its Codex seats run under, in the dialog and on the tab. Quay reads that mode from your own Codex configuration when the room starts and never picks one. With no mode set up, Codex seats can't run commands, reads included, and answer from their prompt alone.

`opencode run` doesn't exit by itself after it answers, so Quay ends an OpenCode turn when its reply is complete and stops the process.

### What a seat loads, and its network

A seat reads the project's instruction files, because they help it reason about the codebase. It loads nothing else from the project folder: no hooks, MCP servers, plugins, permission rules, custom agents or commands, or other configuration. Every network tool a CLI can deny is denied. Where a CLI can't be held to this, the gap is listed here.

| CLI | From the project folder | Network | What remains open |
| --- | --- | --- | --- |
| Claude | Only the project's `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md`, with their `@` imports expanded by Quay. `--setting-sources user` keeps out the project's settings, hooks, permission rules, agents, commands, plugins and MCP servers, and its `CLAUDE.md` too, so before each run Quay writes the instruction files into the room's own folder and passes that file. An import is followed only inside the project folder, at most 5 levels deep and up to 256 KiB in all; one Quay leaves out is named in a one-line note | `WebFetch` and `WebSearch` denied | None found |
| Codex | Only `AGENTS.md`. A project's `.codex/config.toml` isn't read, since Codex reads it only for a project you trusted and that trust lives in the configuration a seat leaves out | Web search, the apps connector (whose web tool searches and opens pages), plugins and the browser are turned off, and hooks with them | A command a seat runs can reach the network: the unelevated Windows sandbox blocks writes, not the network |
| PiG | Only `AGENTS.md`. `--no-approve` leaves out the project's `.pig/` files | No tool on the list reaches the network | None found |
| OpenCode | Only the project's `AGENTS.md`, or its `CLAUDE.md` when it has no `AGENTS.md`, named by full path in Quay's override. The rest of the project's OpenCode configuration stays out | `webfetch` and `websearch` denied | None found |
| Antigravity | The project's `AGENTS.md` and `.agents/rules`. Every Antigravity run also runs the project's `.agents/hooks.json` hooks and is offered its `.agents/agents` custom agents, and no setting or flag keeps them out (checked with `agy` 1.5.23). Antigravity reads the singular `.agent` folder the same way. So an Antigravity seat can't sit in a room for a project that has a `hooks.json` file or a non-empty `agents` folder in `.agents` or `.agent`: the dialog marks it off and the room manager refuses the room | URL fetches denied | `search_web`, which no rule can name. A seat can read any file your account can, including the project's `.git` folder and files outside the project |

**Run in one terminal** at handoff is not deliberation, so its launch gets none of these flags.

### The working-tree check

When the room starts, Quay takes a snapshot of the folder's git working tree. After every phase it compares the tree against the snapshot. A change counts when a tracked file changed in the working tree or the index, an untracked file appeared that git doesn't ignore, HEAD moved, or the repository's config or hooks changed. Ignored files, such as build output, and files that Quay's own export wrote never count.

Any other change pauses the room. The pause band names the phase, the seats whose turns ran in it, and the changed files, and offers **View the change** (which opens Topos), **Resume the room** and **Stop**. The check stops at handoff, because writes are then allowed.

---

## Watching a room

A room opens as a stage tab labelled **Group chat**. Its icon shows a thinking orb while the room is Running and pulses when the room waits for you and the tab isn't in front. A record's tab shows its status after the label, such as **Group chat · Stopped**.

- **The stream** has one **phase card** per phase the room ran. The running phase is open, and a finished phase folds to one line. Proposals, Debate and Review cards hold one tile per seat: its name, its CLI, its verdict in a Review, and the first lines of its reply. A Debate tile also has a line under the seat's name with the seats it answered, such as `to Security, Testing`. A turn that hasn't answered shows its state: **Working**, **Queued for a pool slot**, **Held while the room is paused** or **Sat out**. Opening a tile shows the whole reply with its time, tokens and dollars. A Synthesis card shows Agreed approach and Work breakdown first, and the rest behind **Show all six sections**. In a room that ran a Debate, round 1's card also shows the Debate outcome under Open disagreements. Each card keeps Quay's prompt behind **Show Quay's prompt**. Notices sit between cards: a seat sat out or was benched, the budget notices, a tree change, the round cap reached.
- **The roster** beside the stream lists every seat and the Synthesizer with its state, its spend and one verdict square per Review round. Picking a seat shows its record: its perspective and CLI, one row per phase, and its totals. In a tab too narrow for the stream beside it, the roster folds away behind a **Roster** button in the control bar, which opens it over the stream's right side. Escape or the button closes it. Widening the tab puts the roster back beside the stream, showing the same seat.
- **The control bar** on top shows the room's status, progress chips from Opening to Gate (with a **Debate** chip between Proposals and Round 1 in a room with the Debate round on), the round against the cap, the pool line (such as `2 turns working · 3 queued`, or `finishing` and `held` while paused), the spend meter, the **Export** menu, **Pause** or **Resume**, and **Stop**.
- **The pause band** under the control bar says why the room isn't running and carries the actions for it.

Closing the tab only closes the view: the room goes on. Closing the tab of a Running room says "Still running. Reopen it from the Agents panel." and asks nothing.

### Pause bands

| Band | Actions |
| --- | --- |
| Paused by you | Resume |
| The working tree changed | View the change, Resume the room, Stop |
| The room budget is reached | Raise the budget by 50% (naming the new amount), Go to the gate now, Stop |
| Too few seats answered | Resume, which runs their turns again; Stop |
| The Synthesizer failed | Resume, which runs its turn again; Stop |
| Interrupted when Quay stopped | Resume, which checks the working tree and then runs the cut-off turns again; Stop |
| Quay couldn't save the room | Resume, Stop |
| Folder not found | Resume, which stays off until the folder is back; Stop |

A room that is over (Handed off, Plan saved, Discarded or Stopped) has a band with **New Group chat from this record** and **Delete record**.

### Failed turns

A turn fails when its run reaches the turn timeout, exits with an error, returns an empty or denied reply, can't be tied to Quay, or stays unreadable after its re-prompt. A Review reply that doesn't end with a verdict line is **unreadable** and gets one corrective re-prompt, and so does a Debate reply that fails [its heading check](#the-debate).

- A seat gets at most 3 runs per phase: the first run, at most one re-prompt and at most one retry. A retry starts 30 seconds after the failure, with a fresh timeout.
- A seat whose retry fails **sits out** that phase, and the stream says so.
- A seat that sits out 2 phases in a row is **benched**: it gets no more turns in the room, and it still counts toward the quorum.
- The room pauses when fewer than 2 participants answered a phase, or when the Synthesizer's turn failed twice.

OpenCode reports a model it doesn't know only as "Unexpected server error", the same words as other server errors. So when OpenCode reports an error for a seat that asked for a model with `-m` or `--model`, the failure names that model and says the cause may be that model.

Codex runs started beside other Codex runs have been seen to give no reply for several minutes before answering. When a Codex seat's run reaches a turn timeout under 12 minutes, the failure says so and suggests a longer timeout. So in the New Group chat dialog the turn timeout defaults to 12 minutes while any seat, the Synthesizer included, runs on Codex, and follows the seats' CLIs until you type a timeout or apply a preset.

---

## What a room costs and how it is bounded

| Limit | Default | Range |
| --- | --- | --- |
| Participant seats | 2 | 2 to 9, plus the Synthesizer |
| Round cap | 3 | 1 to 5, fixed once the room starts |
| Turn timeout | 10 minutes, or 12 with a Codex seat | 2 to 30 minutes, fixed once the room starts. One value covers every phase, and time spent queued for a pool slot doesn't count |
| Room budget | $10 | More than $0 and at most $10,000, or empty for No budget. It can change at any time |
| Runs at once, across every room | 5 | Fixed |
| Runs per seat per phase | 3 | Fixed |

There is no cap on total turns and no time limit on a room: the rules above bound both. With `p` participants and a round cap of `r`, a room runs at most `p + r × (p + 1) + 1` turns before its gate, which is the number the limits line shows. With the Debate round on, each participant has one more turn, so the most is `2p + r × (p + 1) + 1`. For 3 participants and 3 rounds the limits line then reads, for example, `Up to 19 turns · 3 rounds · debate on · 5 runs at a time · $10 budget · 0 of 4 seats unpriced`. Rooms in different folders share the pool, which hands its slots out in turn between rooms with turns waiting. A paused room and a room at the gate wait with no timeout.

### Spend and the room budget

Quay reads each turn's usage from the CLI's JSON and totals it per seat and per room. It shows tokens for every seat, and dollars for the seats whose CLI reports them: Claude, PiG and OpenCode. Codex and Antigravity report tokens only, so their seats are **unpriced**: Quay shows their tokens and never guesses a price, and the room budget counts only the priced seats. A turn on a CLI that reports dollars is unpriced too when it used tokens but reports exactly $0, as OpenCode does for a model it has no price for: $0 means no price is known, not that the turn was free. Such a turn adds no dollars, and its tokens are named as the seat's unpriced tokens beside the dollars of the seat's other turns, which still count against the budget.

- **At 80%** of the budget the spend meter turns amber and the stream posts one notice. Nothing stops.
- **At 100%** the meter turns red and the room pauses. Turns already running finish, so a room can pass its budget by at most those turns. The band offers **Raise the budget by 50%**, **Go to the gate now**, which runs one Synthesizer turn to write the deadlock summary and goes to a No-consensus gate, and **Stop**. Before the room has a draft, that turn writes the first draft instead, from the proposals and any Debate replies that arrived.
- A **closing turn** (the deadlock summary, the first draft that Go to the gate now asks for, or the work order drafts) always runs, even over budget, and its spend is counted.

Click the spend meter to raise, lower or clear the budget at any time. Lowering it below the current spend pauses the room at once. The room budget is separate from Quay's daily spend.

---

## The gate

At the gate the tab shows the **gate plan** in place of the stream. A **Plan** and **Transcript** switch brings the stream back. Nothing runs while the room waits at the gate, and it waits with no timeout.

- **The gate plan** is the draft the seats agreed to, word for word, except **Reservations**, which Quay fills with the reasons the seats gave with their Agree in the final Review, word for word under each seat's name. A reason with a line that would read as a heading, or with a code block of its own, is shown as a quoted code block, so it can't add a heading to the plan.
- **The facts panel**, written by Quay from the room's own record, gives the result, the rounds run, each seat's final verdict, the seats that sat out or were benched, the interjections, the token and dollar totals, the turns cut off when Quay stopped, and whether the plan is as agreed, edited by you, or chosen from an option. When the room ran a Debate, the panel ends with a collapsed section, **Debate outcome (round 1's draft)**, that holds the outcome and Quay's line on the seats that sent no reply. It is never part of the gate plan.

A **No-consensus gate** adds a row of cards above the plan, the leading draft and each competing option with the seats that back it, and the open objections word for word. Every action but Discard stays off until you pick a card, and then applies to your choice. Discard needs no pick.

The gate's actions:

- **Approve and start work** opens the handoff picker.
- **Edit** lets you edit the plan's Markdown in place. Your edit is saved with the room about a second after you stop typing. It ends as **Approve as edited**, which the facts panel records and the seats don't review, or **Send to Review**, which puts your edited draft straight into a Review. An unfinished edit offers **Continue editing** or **Throw it away** when you come back.
- **Another round** asks "What should change?". Your answer becomes an interjection, and the room runs one more Synthesis and Review, then returns to the gate. Each press grants one round.
- **Save plan** exports the plan through a save dialog and ends the room as Plan saved.
- **Discard** ends the room as Discarded. The record is kept.

Save plan and Discard confirm in the action bar. While the room budget is reached, Another round and Send to Review are off, with the reason beside them.

---

## Handoff

**Approve and start work** opens a picker with two targets.

**Run in one terminal**, the default, opens one terminal on the stage in the room's folder. It resumes one seat's session, with the CLI's normal interactive flags: none of the deliberation's read-only flags or deny settings carry over. Its first message is the brief: the gate plan word for word under a header that says where the plan came from and that the agent may now change files and should work through the Work breakdown in order. A seat with no session to resume starts fresh, with the transcript. A seat on Antigravity can't take the handoff, because Antigravity takes no first message on its command line. The picker pre-selects the first seat, the Synthesizer first, whose CLI asks before a tool call, and you can pick any other seat that can take the handoff. Its permission mode starts on **Interactive Approvals** until a handoff in the project uses Skip. From then on the picker opens on the mode the project's last handoff used, and says so when that is Skip. Each project remembers its own, shared by its worktrees, and only a handoff that went through counts. PiG, which never asks before a tool call, has no mode to choose and leaves the remembered one alone, so a PiG seat is pre-selected only when every seat that can take the handoff is on PiG, and the picker then says so. Claude Code, Codex and PiG may first ask whether to trust the room's folder, before the session starts, and the picker says so under the seat choice. Quay never answers that question: answer it in the terminal, which shows as waiting on you until you do. After launch it is an ordinary Quay terminal.

**Submit as Machina work orders** is off until the repository has an approved Machina factory config, and says why. It asks the Synthesizer for one read-only turn that turns each Work breakdown task into a draft work order, which Quay parses at the boundary: one draft per task, dependencies only on earlier tasks and with no cycles, and allowed output paths relative to the repository. A reply that fails gets one corrective re-prompt, then Quay falls back to blank drafts. The review list shows the drafts as an editable table: title, allowed output paths, depends on, author, budget and correction limit. The author starts as the team CLI, and the budget and correction limit start from Machina's own New work order defaults, $5 and 3. **Back** returns to the picker and keeps the drafts, and **Draft again** asks the Synthesizer for a fresh turn. Nothing is submitted until you confirm, and Machina's own admission checks still run. If the room ends while the Synthesizer is drafting, by Discard, Save plan or Run in one terminal, the drafting turn ends with it: a turn still queued never starts, and one already working is stopped and its reply thrown away.

After handoff the room is **Handed off**. No seat runs again, and the tab becomes a read-only record with a **Handed off to** line that focuses the terminal or points to the work orders in the Workflows panel. Group chat doesn't mirror the work's progress.

---

## Waiting on you

A room that can't go on without you has one **room item** in Waiting on you, at the blocked level, with the haloed amber dot. Its first line is "Group chat" and the folder's name, and its second line is the reason:

| The room | Row says |
| --- | --- |
| Reached a Consensus gate | Consensus reached: approve the plan |
| Reached a No-consensus gate | No consensus: choose an option |
| Paused on a tree change | Paused: files changed in the project |
| Paused at its budget | Paused: budget reached |
| Paused because too few seats answered | Paused: too few seats answered |
| Paused because the Synthesizer failed | Paused: the Synthesizer failed |
| Came back after Quay stopped | Paused: Quay stopped while it ran |
| Paused after a failed save | Paused: Quay couldn't save the room |
| Paused because its folder is gone | Paused: folder not found |

Clicking the row selects the room's folder and opens its tab, on the gate or the pause band. The item goes when the room stops waiting. A room you paused yourself raises no item, and neither does a seat's turn: seat runs play no chime. The attention chime plays when the item appears and again when its reason changes.

---

## The Group chats section and room records

The Agents panel's **Group chats** section lists the selected folder's rooms, the live room on top and the rest newest first. It shows 5 rows and scrolls for the rest, and loads at most the newest 100 rooms of a folder. A row shows the problem, the status, when the room started and its spend. A Running room's row says where it is, such as "Round 2 of 3 · Review". Clicking a row opens the room in its tab. A room whose saved state can't be read shows as **Couldn't be read**, and never stops another room or Quay from loading. When even its folder can't be read, it shows under every folder and says **Project unknown**, so you can still find and delete it.

A room's status is one of **Running**, **Paused**, **At the gate**, **Handed off**, **Plan saved**, **Discarded** or **Stopped**. The last four are final: a room record is read-only and can't be resumed. **New Group chat from this record** opens the dialog filled in with the record's problem, seats, perspectives, limits and Debate round setting, and the new room starts with fresh CLI sessions.

- **Storage.** Each room is saved as it runs, in its own folder under `%LOCALAPPDATA%\Quay2\group-chat`. Quay writes nothing into the project by itself.
- **Restart.** A room that was Running when Quay stopped comes back Paused as Interrupted. Replies that had arrived are kept, and Resume runs only the cut-off turns again. A room at the gate or paused comes back as it was. A room whose folder is gone comes back paused as Folder not found.
- **Processes.** Every seat run is a process tree tied to Quay, so none outlives it. When a tree is still alive 5 seconds after Stop, the Stopped band names the seat and its process id.
- **Export.** The **Export** menu offers **Export plan**, once a draft exists, and **Export transcript**. Both write Markdown through a save dialog, on a live room or a record, and neither changes the room. A transcript carries the Debate under a heading of its own: each reply in full, under its seat's name and a line with the seats it answered. The Synthesizer's round 1 draft then has a Debate outcome block after its open disagreements, with Quay's line on the seats that sent no reply. A draft you sent to Review has one only if you wrote that section yourself.
- **Retention.** A record is kept for 90 days after its room ended. Quay prunes older records at startup and once a day, and never prunes a live room. **Delete record**, with a confirmation, removes the room's folder at once. Quay never deletes a CLI's own session files, and seat sessions are left out of Session history.
- **Removing a project or a worktree** stops its live rooms first, and its confirmation names them. Their records are kept.
- **A removed worktree's rooms** are listed in the Group chats section of the project the worktree belonged to, sorted with the project's own rooms. Each row says **Worktree removed** and names the worktree's folder. Its record opens and deletes like any other, and **New Group chat from this record** starts the new room in the project. A room started before Quay recorded its project stays listed under its worktree's folder only. A removed project's rooms come back when you add the project again.

---

## What v1 leaves out

- A direct LLM API client and API key management. Group chat runs only on installed agent CLIs.
- A separate window. Group chat lives in a stage tab in Quay's main window.
- Work without approval. No agent starts changing the codebase on consensus without your approval at the gate.
- CLIs that don't report their turns: `pi`, `gemini`, `grok`, `aider`, `kiro` and `copilot` can't be chosen for a seat.
- Launching a Swarm at handoff, and several room agents editing files at once.
- An @mention to a single seat. An interjection goes to the whole room.
- Stall detection, a control to un-bench a seat, a per-CLI rate limit, and a setting for the pool size.
- A dollar or time estimate before launch, and a scope estimate at the gate.
- Mirrored progress of the handed-off work in the Group chat tab.
- A companion view for Group chat. The companion keeps following the selected terminal.
- Resuming a room record.
- JSON export, copying to the clipboard, and posting the plan to a GitHub issue.
- A desktop notification or a taskbar flash.
- A startup sweep for stray processes.
- A line in the New Group chat dialog about Quay's daily spend limit.
