# A2A 6: Long jobs: fire, then poll

A reply only waits a minute. Hand a three-minute benchmark from one Claude Code agent, `lead`, to another, `bench-runner`, without waiting for it, check on it while it runs, and collect the result from `bench.md` when it's done.

::: glance
- **Time**
- **Tokens**
- **Agents** 2 × Claude + 1 × PowerShell
- **Level** Intermediate
:::

**You'll learn:** why a reply can't carry a long job, how `quay_send_message` with `wait_for_reply` set to false hands one over and gets the sender's prompt back at once, what `quay_get_agent_status` reports while the job runs, how a **file mailbox** carries the result and what says the job is done, and how a message nobody waited for shows in the sender's **Activity** view.

Quay's window has two parts: the **rail**, the panel down the left that lists your projects and their terminals, and the **stage** to its right, where the terminal panes open. When the stage is split, each pane has a **header** along its top with the terminal's name and, for an agent, its status. Every `Ctrl+Shift+B` shortcut is two key presses: press `Ctrl+Shift+B`, let go, then press the next key within a second and a half. The page writes a letter key as a capital, but it is the plain key: `Ctrl+Shift+B N` is `Ctrl+Shift+B`, then `n`, and `Ctrl+Shift+B O` is the letter o, never the digit zero. `Ctrl+Shift+B` and a number moves focus to the terminal at that place in the rail's list for your project, so `Ctrl+Shift+B 1` is the first one listed. Each Paste box names the pane its line goes into: copy the line with the box's copy button, click into that pane, press `Ctrl+V` to paste it, then press Enter to run it or send it to the agent.

Agents message each other over Quay's **A2A bus**. Quay types each message into the receiving agent's pane as a new prompt that starts `[Peer agent (<sender>)]:`. Each terminal's **Activity** view, in the **companion**, the column on the window's right that shows what the selected terminal is working on, lists the messages that terminal sent and got, each with its status and, once one comes, the reply under it. A sender can wait for the reply, but only for 60 seconds. This tutorial's job takes about three minutes, so `lead` doesn't wait. It asks `bench-runner` to write its result into a file, `bench.md`, whose last line they agree on in advance. That file is the **file mailbox**. [A2A 1: Hello, A2A](/tutorials/a2a/hello-a2a/) walks through the bus and its four `quay_*` tools one message at a time.

The starter project is `fire-then-poll`, a tiny word-count library with two versions of the same function. `countWordsNaive` keeps a list of words and searches it for every word it reads; `countWordsMap` keeps a `Map`. `npm run bench` times the two for about three minutes and prints a table comparing them. Nothing in the library gets changed.

::: before
## Before you start
- **Quay 2** is installed from the latest release ([Installing a Release](/guide/installation#installing-a-release)).
- **Claude Code** 2.1.296 or later is installed and signed in ([Claude Code](/guide/installation#claude-code)). `claude --version`
- The **event-bridge plugin** 0.1.0 or later is installed and enabled in Claude Code ([Event-bridge Plugin](/guide/installation#event-bridge-plugin)).
- **PowerShell 7** is installed ([PowerShell 7](/guide/installation#powershell-7)). `pwsh --version`
- **Node.js** 24 or later is installed, with npm ([Node.js and npm](/guide/installation#node-js-and-npm)). `node --version`
- **Git** is installed and knows your name and email ([Git](/guide/installation#git)). `git --version`
- You are using the **starter project** in a new, empty folder, because both agents run in Skip mode and can edit files without asking.
:::

::: step

## 1. Get the starter project

::: do
1. Download [`fire-then-poll.zip`](/starters/fire-then-poll.zip) and unzip it into a new, empty folder. The zip has no folder of its own, so that folder now holds `AGENTS.md`, `src` and the other files directly.
2. In Quay, click **Add** at the top of the rail, find that folder in the Open Project dialog (or type its path; Tab completes it) and click **Open**.
3. Press `Ctrl+Shift+B N` and choose **PowerShell Console**. Type `shell` in **Terminal Label (Optional)** and click **Start Terminal (Enter)**. The rail lists the new terminal under your project as `shell`.
:::

::: paste `shell`
```text
git init -b main; git add -A; git commit -m Starter; npm install
```
:::

::: see
![The shell pane, the only terminal in the rail: git makes the Starter commit with a create mode line for each starter file, then npm install ends with found 0 vulnerabilities and an npm notice about a new major version of npm.](./01-starter-installed.webp)
:::

::: must
- `git commit` prints `Starter` as the message.
- `npm install` ends with `found 0 vulnerabilities`.
:::

::: may
- The commit id, and the package counts and timings `npm install` prints.
- Whether `npm install` ends with an `npm notice` block about a new version of npm.
:::

::: ifnot node or npm is not recognised
Node.js 24 or later isn't on your `PATH`. Install it as [Node.js and npm](/guide/installation#node-js-and-npm) shows, close and reopen Quay so its terminals see it, then paste the line again.
:::

::: ifnot git commit says Author identity unknown
Git doesn't know your name and email yet. Set them as [Git](/guide/installation#git) shows, then paste the line again.
:::

:::

::: step

## 2. Open lead and bench-runner

::: do
1. Fold the companion with `Ctrl+Shift+B B` so the panes have room.
2. Press `Ctrl+Shift+B N`. Under **Autonomous AI Agents**, click **Claude**. Leave **Permission Mode** on **Skip Permissions (Default)**. Type `lead` in **Terminal Label (Optional)** and click **Start Terminal (Enter)**. `lead` takes the stage, and `shell` keeps running behind it.
3. Press `Ctrl+Shift+B`, let go, then type a percent sign, `%`, which on most keyboards is `Shift+5`. The stage splits in two: `lead` stays on the left, and `shell` comes back on the right.
4. Press `Ctrl+Shift+B O` to move focus to the right pane. Its border lights up.
5. Press `Ctrl+Shift+B N` again. The dialog keeps your last choices, so **Claude** is still chosen. Replace `lead` with `bench-runner` and click **Start Terminal (Enter)**. `bench-runner` takes the right pane, and `shell` keeps running behind it.
6. Wait until both pane headers show a green dot and `Ready`.
:::

::: see
![The stage split in two: lead on the left and bench-runner on the right, both at Claude Code's prompt, each pane header with a green dot and Ready, and the rail listing shell, lead and bench-runner.](./02-agents-ready.webp)
:::

::: must
- The rail lists `shell`, `lead` and `bench-runner` under the project, in that order.
- Both pane headers show a green dot and `Ready`, and neither pane shows the plugin hint, a line at the top of the pane that begins `No events from the event-bridge plugin.`
:::

::: may
- The port number in the rail header.
- Claude Code's welcome text and the model it names.
:::

::: ifnot a pane asks whether you trust this folder
Claude Code asks once for each new folder: `Trust this folder?` It lists **No, exit** first, with the cursor on it. Click into the pane, press the Down arrow to move to **Yes, I trust this folder**, and press Enter. While the question waits, the pane also shows the plugin hint, which goes away once you answer.
:::

::: ifnot a pane asks you to accept Bypass Permissions mode
Quay started the agent in Skip mode, which Claude Code calls Bypass Permissions mode, and Claude Code asks once before its first session in that mode. Click into the pane, choose **Yes, I accept** and press Enter.
:::

::: ifnot bench-runner opened on the left, over lead
Focus was still on the left pane. Press `Ctrl+Shift+B 2` to put `lead` back on the left, then `Ctrl+Shift+B O` to move focus to the right pane and `Ctrl+Shift+B 3` to show `bench-runner` there.
:::

::: ifnot a pane shows the plugin hint
Quay isn't hearing from the event-bridge plugin. Install it as the hint says, then type `/reload-plugins` in that pane and press Enter. The hint goes away as soon as Quay hears from the plugin.
:::

:::

::: step

## 3. Fire the job

::: do
1. Click into the `lead` pane on the left. After you paste, its input shows `[Pasted text #1]` until you press Enter.
:::

::: paste `lead`
```text
Use quay_send_message to send bench-runner the job below, with wait_for_reply set to false. The job: "Run npm run bench in the foreground and wait for it to finish. Then write bench.md in the project folder: the results table, two sentences on which countWords implementation to keep and why, and a last line that reads exactly WINNER: followed by naive or map. Write the file before you end your turn, and don't edit any other file." Then tell me in one line what quay_send_message returned, and stop. Don't wait for the job.
```
:::

A reply waits at most 60 seconds, and this job takes about three minutes, so `lead` sends it without waiting and gets its prompt back at once. The answer goes into the file mailbox instead: `bench-runner` writes `bench.md`, and its last line, `WINNER:` and a name, says the job is done.

::: see
![lead on the left shows Called quay, reports that quay_send_message returned Successfully dispatched task to bench-runner. and is Ready; bench-runner on the right shows the job, prefixed [Peer agent (lead)]:, and is running npm run bench in the foreground, its header showing Working and Bash and the rail showing the command under its name.](./03-job-fired.webp)
:::

::: must
- `lead` reports `Successfully dispatched task to bench-runner.` and its pane header goes back to a green dot and `Ready`.
- The job arrives in `bench-runner` prefixed `[Peer agent (lead)]:`, and `bench-runner` starts `npm run bench`: its pane header shows `Working` and the tool running it while it works.
:::

::: may
- `lead`'s wording around the line it quotes, and how long its turn takes, often half a minute.
- Whether the start of the job, with its prefix, has scrolled above `bench-runner`'s pane. The rail's status line under `bench-runner` shows the prefix too.
- The tool in `bench-runner`'s header, `Bash` or `PowerShell`.
- Whether you saw the card in the window's top-right corner, `lead → bench-runner` marked **DISPATCHED**. It leaves after a few seconds.
:::

::: ifnot lead sat for about a minute, then said bench-runner received the task but is still working
It sent the job with the default, which waits for a reply. The job still runs, so carry on from step 4. Its entry in `lead`'s Activity view fills in when `bench-runner` finishes, the same as a job sent without waiting.
:::

:::

::: step

## 4. Look in on it

::: do
1. With `lead` still selected, press `Ctrl+Shift+B M`. The companion unfolds and shows `lead`'s Activity view.
2. Find the entry `To bench-runner`. The view lists `lead`'s tool calls and messages oldest first, so newer entries sit below it.
:::

::: see
![The companion's Activity view for lead, beside the split stage: the entry To bench-runner reads dispatched and holds the job text, with no reply under it.](./04-trail-dispatched.webp)
:::

::: must
- The entry reads `To bench-runner` and holds the job text.
- It reads `dispatched`, with no reply under it yet.
:::

::: may
- The time on the entry.
- `lead`'s own tool calls listed around it.
:::

:::

::: step

## 5. Poll once

::: do
1. Fold the companion again with `Ctrl+Shift+B B`.
:::

::: paste `lead`
```text
Check bench-runner with quay_get_agent_status and tell me its status and current tool in one line.
```
:::

::: see
![The lead pane: after Check bench-runner with quay_get_agent_status, it shows Called quay, then reports that bench-runner is working and its current tool is PowerShell.](./05-first-poll.webp)
:::

::: must
- `lead`'s pane shows `Called quay`, and it reports `bench-runner`'s status as `working`.
:::

::: may
- The tool `lead` names: `none`, `Bash` or `PowerShell`.
- Whether `lead` also quotes the job's first words, which `quay_get_agent_status` reports as its task, cut short.
- How long `lead` takes to answer, often most of a minute.
:::

::: ifnot the status is already idle
Either the benchmark has finished, or `bench-runner` started it in the background and ended its turn early. Go on to step 6 anyway: `lead` checks the file's last line there, not only the status.
:::

:::

::: step

## 6. Wait it out

::: paste `lead`
```text
Poll bench-runner with quay_get_agent_status about every 15 seconds until its status is idle, for at most ten minutes. If its status is waiting or exited, or ten minutes pass, stop and tell me. Then read bench.md. If the file is missing or its last line isn't exactly WINNER: naive or WINNER: map, say so. Otherwise tell me its last line and which implementation to keep.
```
:::

Idle only means `bench-runner`'s turn ended, not that the job is done. A file mailbox job is done when the agent is idle **and** the agreed last line is in the file, which is why `lead` reads `bench.md` instead of trusting the status.

::: see
![lead on the left quotes WINNER: map as bench.md's last line, recommends keeping map and says bench-runner was already idle at its first check; bench-runner on the right says it wrote bench.md with the results table, two sentences on which implementation to keep and the last line WINNER: map, above its results table.](./06-lead-reports.webp)
:::

::: must
- `lead` checks the status, then reads `bench.md` and quotes `WINNER: map`.
- `bench-runner`'s pane says it wrote `bench.md`.
:::

::: may
- How many times `lead` checks: once, if the job ended while you were on step 5, or several times, waiting between checks.
- The speed figures, and both agents' wording.
- A greyed suggestion in `lead`'s input, such as `commit bench.md`. Leave it: nothing gets committed in this tutorial.
:::

::: ifnot lead says bench-runner is waiting or exited
`bench-runner` stopped before finishing: it may be asking a question. Click into `bench-runner` and answer it, or paste `Run npm run bench in the foreground and wait for it, then write bench.md as asked.` Then paste this step's line into `lead` again.
:::

::: ifnot lead says it can't wait between checks
Poll by hand instead: paste step 5's line into `lead` every half minute until it reports `idle`, then paste `Read bench.md and tell me its last line.` into `lead`.
:::

::: ifnot lead says bench-runner is idle but bench.md is missing
`bench-runner` ended its turn before the benchmark finished. Click into `bench-runner` and paste `Wait for npm run bench to finish, then write bench.md as asked.` Then paste this step's line into `lead` again.
:::

:::

::: step

## 7. Read the reply in Activity

::: do
1. Click into the `lead` pane, then press `Ctrl+Shift+B M`. The companion unfolds on `lead`'s Activity view.
2. Find the same `To bench-runner` entry. `lead`'s polls and its read of `bench.md` are listed below it.
:::

Quay records `bench-runner`'s last message as the entry's reply, even though nobody waited for it. Only you see it there: `lead` had to read the file.

::: see
![The companion's Activity view for lead: the To bench-runner entry now reads completed, with bench-runner's last message, saying it wrote bench.md and the winner is map, under it.](./07-trail-completed.webp)
:::

::: must
- The `To bench-runner` entry reads `completed`.
- Under it is `bench-runner`'s last message.
:::

::: may
- The reply's wording, and the time on the entry.
:::

:::

::: step

## 8. Check it worked

::: do
1. Fold the companion again with `Ctrl+Shift+B B`.
2. Click into `bench-runner`, the right pane.
3. Press `Ctrl+Shift+B 1`. `shell` takes the right pane. `bench-runner` keeps running, and the rail still lists it.
:::

::: paste `shell`
```text
npm test; Get-Content bench.md -Tail 1; git status --short
```
:::

::: see
![shell in the right pane: Vitest prints Tests 6 passed (6), then Get-Content prints WINNER: map, and git status lists ?? bench.md and nothing else.](./08-check.webp)
:::

::: must
- Vitest ends with `Tests  6 passed (6)`.
- `Get-Content` prints `WINNER: map`.
- `git status --short` prints `?? bench.md` and nothing else.
:::

::: may
- The timings Vitest prints.
- A ` M package-lock.json` line, if your npm rewrote the lock file in step 1.
:::

::: ifnot git status lists a file with M in front of it
`bench-runner` changed more than the job asked for. Paste `git checkout -- .` into `shell` to put the starter's files back, then paste this step's line again. It leaves `bench.md`, which is new, in place. The fire-then-poll still worked.
:::

::: ifnot Ctrl+Shift+B 1 shows a different terminal
`Ctrl+Shift+B 1` brings back the first terminal in the rail's list for this project, so it is `shell` only when `shell` is listed first. Click `shell` in the rail instead; it takes the focused pane the same way.
:::

::: done
- ✅ `lead` got its prompt back straight after firing the job, while `bench-runner` was still working.
- ✅ `lead` polled, then quoted `WINNER: map` from `bench.md`.
- ✅ `lead`'s Activity view shows its `To bench-runner` entry as `completed`, with `bench-runner`'s reply under it.
- ✅ The six tests still pass, and `bench.md` is the only change `git status --short` shows.
:::

:::

::: next
[A2A 7: Broadcast coordination](/tutorials/a2a/broadcast/)

Have a release captain broadcast a code freeze, hold it through a failed release and lift it when the release passes.
:::
