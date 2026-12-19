# Swarm 9: Polyglot Trio

Three agents from three vendors build one small tool. Antigravity plans a CSV-to-JSON converter, Claude Code builds it, and Codex reviews it and sends Claude the fixes. You launch them with one click, watch them pass work across the A2A bus, and finish by running tests none of them saw.

::: glance
- **Time**
- **Tokens**
- **Agents** 1 × Claude + 1 × Antigravity + 1 × Codex + 1 × PowerShell
- **Level** Advanced
:::

**You'll learn:** how to launch the Polyglot Agent Trio preset; what a full peer and a responder are, and how the Agents panel shows them; how to give an agent its role by hand when its CLI takes no launch prompt; how to ask a responder a short question and get its reply; how a plan and a review travel as files while the A2A bus carries only the short messages; and how a non-Claude agent sends a message.

Quay's window has two parts: the **rail**, the panel down the left that lists your projects and their terminals, and the **stage** to its right, where the terminal panes open. When the stage is split, each pane has a **header** along its top with the terminal's name and, for an agent, its status. Every `Ctrl+Shift+B` shortcut is two key presses: press `Ctrl+Shift+B`, let go, then press the next key within a second and a half. The letter after `Ctrl+Shift+B` is the plain key, with no `Shift`. `Ctrl+Shift+B` followed by a digit moves focus to that terminal, counting down the rail from 1. To paste a step's line into a pane, copy it with the button beside it, click into the pane and press `Ctrl+V`, then press `Enter` to send it.

Every agent on the A2A bus is a **peer**, and Quay can type a message into any of them. A **full peer** can also send messages with the `quay_*` tools and answer a sender who waits for it. A **responder** can answer a sender who waits, but it has no tool to send a message, so it never starts a conversation. In this tutorial Claude Code and Codex are full peers and Antigravity is a responder. The **companion**, the column on the window's right edge, shows what the selected terminal is working on. Its **Activity** view lists that terminal's tool calls and the messages it sent and got on the bus, oldest first.

::: before
## Before you start
- **Quay 2** is installed from the latest release ([Installing a Release](/guide/installation#installing-a-release)).
- **Claude Code** 2.1.296 or later is installed and signed in ([Claude Code](/guide/installation#claude-code)). `claude --version`
- The **event-bridge plugin** 0.1.0 or later is installed and enabled in Claude Code ([Event-bridge Plugin](/guide/installation#event-bridge-plugin)).
- **PowerShell 7** is installed ([PowerShell 7](/guide/installation#powershell-7)). `pwsh --version`
- **Node.js** 24 or later is installed, with npm ([Node.js and npm](/guide/installation#node-js-and-npm)). `node --version`
- **Git** is installed and knows your name and email ([Git](/guide/installation#git)). `git --version`
- **Codex CLI** 0.154.0 or later is installed, updated to its latest version with `npm install -g @openai/codex@latest`, and signed in ([Codex CLI](/guide/installation#codex-cli)). `codex --version`
- **Antigravity CLI** 1.4.2 or later is installed and signed in ([Antigravity CLI](/guide/installation#antigravity-cli)). `agy --version`
- You are using the **starter project**, because agents run in Skip mode and edit files without asking.
:::

::: step

## 1. Get the starter project

The starter is a CSV-to-JSON converter with nothing inside it yet. `SPEC.md` is the contract all three agents read: the numbered rules, then the exact JSON the finished tool prints for `samples/orders.csv`. `AGENTS.md` says which agent may edit which file and how a review is laid out. The zip holds these files at its top level, with no folder around them, so the folder you unzip it into is the project folder you add to Quay.

::: do
1. Download [`polyglot-trio.zip`](/starters/polyglot-trio.zip) and unzip it into a new, empty folder.
2. In Quay, click **Add** at the top of the rail, find that folder in the Open Project dialog (or type its path; Tab completes it) and click **Open**.
3. Press `Ctrl+Shift+B N`, choose **PowerShell Console** and click **Start Terminal (Enter)**.
:::

::: paste PowerShell pane
```text
git init -b main; git add -A; git commit -m Starter; npm install
```
:::

::: see
![The PowerShell pane in the project folder: git makes the Starter commit, then npm install finishes with no vulnerabilities.](./01-starter-installed.webp)
:::

::: must
- `git commit` prints `Starter` as the message.
- `npm install` ends with `found 0 vulnerabilities`.
:::

::: may
- The commit id, and the package counts and timings `npm install` prints.
:::

::: ifnot node or npm is not recognised
Node.js 24 or later isn't on your `PATH`. Install it as [Node.js and npm](/guide/installation#node-js-and-npm) shows, close and reopen Quay so its terminals see it, then paste the line again.
:::

::: ifnot git commit says Author identity unknown
Git doesn't know your name and email yet. Set them as [Git](/guide/installation#git) shows, then paste the line again.
:::

:::

::: step

## 2. Launch the Polyglot Trio

The four panes this step opens are four different programs: Claude Code, Antigravity, Codex and PowerShell. Quay starts all three agents in Skip mode, so each runs its tools without asking you first.

::: do
1. Fold the companion with `Ctrl+Shift+B B` so the panes have room.
2. Press `Ctrl+Shift+B S` to open the Swarm builder. It opens in a tab on the stage.
3. Select the **Polyglot Agent Trio** card. The `agy-planner` row is marked **No launch prompt**: Antigravity can't take a first message on its command line, so it starts without its role. You give it one in step 4.
4. Click **Launch Swarm Now**.
5. If a pane asks whether you trust this folder, click into that pane, move the selection to trust the folder (such as with the arrow keys) and press Enter. If Codex asks about hooks, choose **Trust all and continue**. Claude Code, Antigravity and Codex may each ask, the first time they open a folder.
6. Wait until the headers of `claude-dev`, `agy-planner` and `codex-reviewer` all read `Ready`, which is how Quay shows an agent waiting for its next task.
:::

::: see
![A 2x2 grid: claude-dev top left and codex-reviewer bottom left have each confirmed their role in one line, agy-planner top right waits at Antigravity's prompt with no role, and test-runner bottom right sits at a PowerShell prompt.](./02-trio-launched.webp)
:::

::: must
- Four panes in a 2x2 grid: `claude-dev` top left, `agy-planner` top right, `codex-reviewer` bottom left and `test-runner` bottom right.
- The rail lists the PowerShell pane from step 1, then `claude-dev`, `agy-planner`, `codex-reviewer` and `test-runner`.
- `claude-dev` and `codex-reviewer` each confirm their role in one line. `agy-planner` shows no role.
- The rail rows of `claude-dev`, `agy-planner` and `codex-reviewer` each carry a red **SKIP** tag, and their headers a green **Skip** tag.
:::

::: may
- Each CLI's welcome text, model name and version.
- The wording of each role confirmation.
- The port number in the rail header.
:::

::: ifnot claude-dev asks you to accept Bypass Permissions mode
Quay starts a swarm's Claude Code agents in Skip mode, which Claude Code calls Bypass Permissions mode, and Claude Code asks once before its first session in that mode. Click into `claude-dev`, choose **Yes, I accept** and press Enter. It then confirms its role.
:::

::: ifnot the codex-reviewer pane printed Updating Codex CLI and then exited
Codex tried to update itself and the download failed. Press `Ctrl+Shift+B 5` to move focus to `test-runner`, paste `npm install -g @openai/codex@latest` and wait for it to finish. Then close the four swarm terminals and do this step again: in the rail, point at each of `claude-dev`, `agy-planner`, `codex-reviewer` and `test-runner` and click the **×** (**Close terminal**) that appears on its row. Relaunching only `codex-reviewer` wouldn't give it its role, because Quay sends a launch prompt only when the whole swarm launches.
:::

::: ifnot agy-planner asks you to sign in
Antigravity isn't signed in on this account. Sign in as [Antigravity CLI](/guide/installation#antigravity-cli) shows, then close the four swarm terminals and do this step again: in the rail, point at each of `claude-dev`, `agy-planner`, `codex-reviewer` and `test-runner` and click the **×** (**Close terminal**) that appears on its row.
:::

::: ifnot claude-dev shows the plugin hint
The plugin hint is an amber strip under `claude-dev`'s header that starts `No events from the event-bridge plugin.` It means Quay isn't hearing from the plugin. If Claude Code is showing a prompt in the pane, answer it. Otherwise click **Copy** on the strip, press `Ctrl+Shift+B 5`, paste the line into `test-runner` and press `Enter`. When it finishes, press `Ctrl+Shift+B 2` and run `/reload-plugins` in `claude-dev`. The hint goes away as soon as Quay hears from the plugin.
:::

:::

::: step

## 3. Meet the team in the Agents panel

All three agents are on the A2A bus, but not on the same terms. The Agents panel shows each one's CLI and level.

::: do
1. Click the **Agents** icon, the robot, on the module bar down the window's left edge. The **Agents** panel opens in place of the rail.
2. Read **Agents in the project**. `claude-dev` reads `claude · full peer` and `codex-reviewer` reads `codex · full peer`. `agy-planner` reads `antigravity · responder`. `test-runner` and the PowerShell pane from step 1 aren't listed, because a shell isn't a peer.
3. Click the **Projects** icon at the top of the module bar to bring the rail back.
:::

::: see
![The Agents panel's Agents in the project list with claude-dev and codex-reviewer each marked full peer, and agy-planner marked antigravity · responder.](./03-team-levels.webp)
:::

::: ifnot claude-dev reads claude · listener
Quay isn't hearing from `claude-dev`'s event-bridge plugin yet, and until it does, `claude-dev` can't answer. Fix it as the plugin hint in step 2 says, then open the Agents panel again.
:::

:::

::: step

## 4. Give the planner its role and the job

Antigravity got no launch prompt, so `agy-planner` doesn't know who it is yet. Its role arrives as your first message, with the job.

::: do
1. Press `Ctrl+Shift+B 3` to move focus to `agy-planner`.
:::

::: paste `agy-planner`
```text
You are the planner on this team. You create and edit only PLAN.md and never change any other file. Read SPEC.md and AGENTS.md, then write PLAN.md: the functions src/csv.ts and src/cli.ts need, the order to build them, and the test cases test/csv.test.ts should hold, at least one per rule in SPEC.md, each naming its rule. When PLAN.md is written, end your answer with the line PLAN.md written.
```
:::

::: see
![agy-planner, its header Ready, after a short summary of its plan that ends with PLAN.md written, while claude-dev and codex-reviewer still wait.](./04-plan-written.webp)
:::

::: must
- `agy-planner`'s last line is `PLAN.md written`.
- `agy-planner`'s header reads `Ready`.
:::

::: may
- How long the plan is and how it names the functions.
- What Antigravity prints while it works.
:::

::: ifnot agy-planner shows a plan of its own and waits for you to approve it
Antigravity can stop for you to review its plan even in Skip mode, which covers only its tool prompts. Click into `agy-planner`'s pane and choose the option that approves the plan, as Antigravity's prompt lists them, then press `Enter`. It goes on to write `PLAN.md`.
:::

::: ifnot agy-planner changed a file other than PLAN.md
Paste `Undo every change except PLAN.md, and from now on edit only PLAN.md.` into `agy-planner`, and wait until its header reads `Ready` again.
:::

:::

::: step

## 5. Ask the planner, and wait for the answer

A responder can't send a message, but it can answer one. `claude-dev` asks `agy-planner` a short question and waits, and Quay hands Antigravity's answer back to `claude-dev` as its **reply**. A reply carries at most 199 characters of Antigravity's answer, and only an answer ready within 60 seconds of the question, so the question asks for one short line. That's why the plan itself stays in `PLAN.md`: a plan is too long for a reply.

::: do
1. Press `Ctrl+Shift+B 2` to move focus to `claude-dev`.
:::

::: paste `claude-dev`
```text
Use quay_send_message to ask agy-planner this, with wait_for_reply set to true: "Is PLAN.md complete, with at least one test case for every rule in SPEC.md? Answer in one short line that starts PLAN READY or PLAN NOT READY." Then tell me its reply in one line and stop.
```
:::

::: see
![The question lands in agy-planner's pane after the prefix Peer agent (claude-dev), Antigravity answers in one line under it, and claude-dev quotes the reply, which starts PLAN READY.](./05-planner-answers.webp)
:::

::: must
- The question appears in `agy-planner`'s pane after `[Peer agent (claude-dev)]:`.
- `claude-dev` quotes a reply that starts `PLAN READY`.
:::

::: may
- The rest of the reply's wording.
- Whether `claude-dev` calls `quay_list_agents` first.
:::

::: ifnot the reply starts blocked (permission)
Antigravity stopped to ask you something. Press `Ctrl+Shift+B 3`, answer it in `agy-planner`'s pane, wait until its header reads `Ready`, then press `Ctrl+Shift+B 2` and paste the line into `claude-dev` again.
:::

::: ifnot the reply starts PLAN NOT READY
Press `Ctrl+Shift+B 3` and paste `Finish PLAN.md so every rule in SPEC.md has a test case, then end with the line PLAN.md written.` into `agy-planner`. When it ends with `PLAN.md written`, press `Ctrl+Shift+B 2` and paste the line into `claude-dev` again.
:::

::: ifnot claude-dev says agy-planner received the task but is still working
Antigravity took longer than 60 seconds, so the wait ended before its answer. Wait until `agy-planner`'s header reads `Ready`, then paste the line into `claude-dev` again.
:::

:::

::: step

## 6. Build the plan

::: do
1. With focus still on `claude-dev`, press `Ctrl+Shift+B Z` to zoom it to the whole stage, then paste the line below into it.
2. When `claude-dev` ends with `BUILD DONE`, press `Ctrl+Shift+B Z` again to put the grid back.
:::

::: paste `claude-dev`
```text
Read PLAN.md and build it in src/ and test/: replace every it.todo in test/csv.test.ts with a real test, and make npm test and npm run typecheck pass. Edit nothing outside src/ and test/. When both pass, end with the line BUILD DONE.
```
:::

::: see
![claude-dev zoomed to the whole stage, its header Ready, with the end of its summary and its last line, BUILD DONE. The summary's first line, above, reports that npm test and npm run typecheck pass.](./06-build-done.webp)
:::

::: must
- `claude-dev`'s last line is `BUILD DONE`.
- Its summary reports that `npm test` and `npm run typecheck` pass.
:::

::: may
- How long it takes, how many tests it wrote, and whether it split the code into more files under `src/`.
:::

::: ifnot claude-dev edited SPEC.md, PLAN.md or a file under samples
Paste `Undo your changes outside src/ and test/ with git checkout, and finish inside src/ and test/ only.` into `claude-dev`, and wait for `BUILD DONE`.
:::

:::

::: step

## 7. Codex reviews, then hands Claude the fixes

This time the message goes the other way, and Codex starts it. Codex is a full peer, so it can do what Antigravity can't: start a conversation. The review is long, so it travels as `review.md`, and the message only tells `claude-dev` to read it. Nobody waits for a reply.

::: do
1. Press `Ctrl+Shift+B 4` to move focus to `codex-reviewer`.
:::

::: paste `codex-reviewer`
```text
Review src/ against every rule in SPEC.md. Write review.md at the project root as AGENTS.md describes, and change no other file. Then use quay_send_message to send claude-dev this, with wait_for_reply set to false: "Read review.md and fix every finding in src/ and test/. Run npm test and npm run typecheck, and end with the line FIXES DONE." Then tell me the first line of review.md and stop.
```
:::

::: see
![codex-reviewer ends with its verdict line, while claude-dev, its header reading Working, starts on the message after the prefix Peer agent (codex-reviewer).](./07-review-sent.webp)
:::

::: must
- `codex-reviewer` quotes a first line that starts `VERDICT:`.
- The message appears in `claude-dev`'s pane after `[Peer agent (codex-reviewer)]:`, and `claude-dev`'s header reads `Working` while it works on it.
:::

::: may
- The verdict and every finding. Codex may approve a build that Claude got right; the check suite in step 9 decides, not the verdict.
- Whether Codex calls `quay_list_agents` first.
:::

::: ifnot codex-reviewer stops to ask before it calls quay_send_message
Quay starts Codex with its `quay_*` tools already approved, so this means your Quay is older than the latest release. Approve the call once in `codex-reviewer`'s pane and carry on.
:::

::: ifnot codex-reviewer waited about a minute, then said claude-dev is still working
Codex waited for a reply after all. The message still reached `claude-dev`, so carry on with step 8.
:::

:::

::: step

## 8. Watch the fixes land

::: do
1. Press `Ctrl+Shift+B 2` to move focus to `claude-dev`, and wait until it ends with `FIXES DONE`.
2. Press `Ctrl+Shift+B M` to open the companion's **Activity** view for `claude-dev`. The companion unfolds to show it. The view lists `claude-dev`'s tool calls and its messages, oldest first, so the newest is at the bottom.
3. Find its two messages: **To agy-planner**, with `agy-planner`'s reply under it, and below it **From codex-reviewer**.
:::

::: see
![claude-dev's Activity view with its tool calls and two messages, both completed: To agy-planner with the PLAN READY reply under it, and further down From codex-reviewer.](./08-fixes-done.webp)
:::

::: must
- `claude-dev`'s last line is `FIXES DONE`.
- In `claude-dev`'s Activity view, **To agy-planner** sits above **From codex-reviewer**, and both read `completed`.
:::

::: may
- What `claude-dev` changed. After `VERDICT: APPROVED` it may report that nothing needed fixing.
- Which tool calls the Activity view lists between the two messages, and how many.
:::

:::

::: step

## 9. Check it worked

The check suite is a set of tests none of the agents saw. Each runs the finished converter on a CSV file of its own and checks one of `SPEC.md`'s rules.

::: do
1. Download [`polyglot-trio-check.zip`](/starters/polyglot-trio-check.zip). Unzip it into the project folder itself, not into a new folder inside it, so that `check` sits beside `src`.
2. Fold the companion again with `Ctrl+Shift+B B`.
3. Press `Ctrl+Shift+B 5` to move focus to `test-runner`.
:::

::: paste `test-runner`
```text
npx vitest run check; node src/cli.ts samples/orders.csv; Get-Content review.md -TotalCount 1; git status --short
```
:::

::: see
![test-runner ends with the last record of the converter's JSON for orders.csv, the verdict line of review.md and the git status lines. Vitest's report, above, is scrolled out of the pane.](./09-check.webp)
:::

::: must
- Vitest reports `Tests  6 passed (6)`.
- The JSON matches the end of `SPEC.md` line for line.
- The verdict line starts `VERDICT:`.
- `git status --short` lists `?? PLAN.md`, `?? check/` and `?? review.md`, and every other line names a file under `src/` or `test/`.
:::

::: may
- The timings Vitest prints.
- Which files under `src/` and `test/` changed.
:::

::: ifnot some check tests fail
A rule slipped past the plan, the build and the review, and each failing test's name starts with the rule it checks. Press `Ctrl+Shift+B 4` and paste `A check test for a SPEC.md rule fails. Run npx vitest run check, re-review src/ for each rule that fails, add a finding to review.md for it, and send claude-dev the same message as before.` into `codex-reviewer`. Wait for `FIXES DONE` in `claude-dev`, then press `Ctrl+Shift+B 5` and paste the line into `test-runner` again.
:::

::: done
- ✅ `agy-planner` wrote `PLAN.md` and answered `claude-dev` with a reply that starts `PLAN READY`.
- ✅ `codex-reviewer` wrote `review.md`, starting `VERDICT:`, and sent `claude-dev` a message.
- ✅ The check suite passes, `Tests  6 passed (6)`, and the converter prints the JSON `SPEC.md` ends with.
- ✅ `claude-dev`'s Activity view shows both messages `completed`.
:::

:::

::: next
[Swarm 10: Parallel experiments with worktrees](/tutorials/swarm/parallel-worktrees/)

The next tutorial in series order. Try two designs at once in two git worktrees, measure them, merge the winner and throw the loser away.
:::
