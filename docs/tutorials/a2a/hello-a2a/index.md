# A2A 1: Hello, A2A

Open two Claude Code agents, `asker` and `answerer`, side by side. First you send `answerer` a message yourself from its Activity view. Then `asker` finds its peer, asks it to sum up the starter's `package.json`, waits for the reply and quotes it back to you.

::: glance
- **Time**
- **Tokens**
- **Agents** 2 × Claude + 1 × PowerShell
- **Level** Starter
:::

**You'll learn:** how to check the event-bridge plugin with `/plugin`, open two Claude Code terminals side by side, send a peer a message yourself from the companion's **Activity** view, have one agent use four of the `quay_*` tools (`quay_list_agents`, `quay_send_message` with a wait for the reply, `quay_get_agent_status` and `quay_broadcast`), and read each agent's messages in its Activity view and in the toasts.

Quay's window has two parts: the **rail**, the panel down the left that lists your projects and their terminals, and the **stage** to its right, where the terminal panes open. Along the bottom of the stage, the **status strip** shows the status of the terminal that has focus. When the stage is split, each pane also has a **header** along its top with the terminal's name and, for an agent, its status. Every `Ctrl+Shift+B` shortcut is two key presses: press `Ctrl+Shift+B`, let go, then press the next key within a second and a half. The page writes a letter key as a capital, but it is the plain key: `Ctrl+Shift+B N` is `Ctrl+Shift+B`, then `n`, and `Ctrl+Shift+B O` is the letter o, never the digit zero. Holding Shift on that second key makes no difference to a letter. `Ctrl+Shift+B` and a number moves focus to the terminal at that place in the rail's list for your project, so `Ctrl+Shift+B 1` is the first one listed. Each Paste box names the pane or the Quay field its line goes into: copy the line with the box's copy button, click into that pane or field, press `Ctrl+V` to paste it, then press Enter to send it, unless the step says which button to click.

This tutorial is about agents messaging each other over Quay's A2A bus. A **peer** is an agent terminal on the bus: here, `asker` and `answerer`. A PowerShell terminal is not a peer, so no message reaches it. The **companion**, the column on the window's right edge, shows what the selected terminal is working on. Its **Activity** view lists that terminal's tool calls and the messages it sent and got on the bus, oldest first, and has a message strip at its foot where you send it a message yourself. The starter project is a small, finished package, `hello-a2a`, which is only there to give `answerer` something real to read. Nothing in it gets built or changed.

::: before
## Before you start
- **Quay 2** is installed from the latest release ([Installing a Release](/guide/installation#installing-a-release)).
- **Claude Code** 2.1.296 or later is installed and signed in ([Claude Code](/guide/installation#claude-code)). `claude --version`
- The **event-bridge plugin** 0.1.0 or later is installed and enabled in Claude Code ([Event-bridge Plugin](/guide/installation#event-bridge-plugin)). Step 2 checks it.
- **PowerShell 7** is installed ([PowerShell 7](/guide/installation#powershell-7)). `pwsh --version`
- **Node.js** 24 or later is installed, with npm ([Node.js and npm](/guide/installation#node-js-and-npm)). `node --version`
- **Git** is installed and knows your name and email ([Git](/guide/installation#git)). `git --version`
- You are using the **starter project**, because agents run in Skip mode and can edit files without asking. In this tutorial they only read them.
:::

::: step

## 1. Get the starter project

::: do
1. Download [`hello-a2a.zip`](/starters/hello-a2a.zip) and unzip it into a new, empty folder named `hello-a2a`, for example `C:\tutorials\hello-a2a`. The zip has no folder of its own, so that folder now holds `package.json`, `src` and the other files directly.
2. In Quay, click **Add** at the top of the rail, find that folder in the Open Project dialog (or type its path; Tab completes it) and click **Open**.
3. Press `Ctrl+Shift+B N`, choose **PowerShell Console** and click **Start Terminal (Enter)**. The rail lists the new terminal under your project as `pwsh`.
:::

::: paste PowerShell pane
```text
git init -b main; git add -A; git commit -m Starter; npm install
```
:::

::: see
![The PowerShell pane in the hello-a2a folder, the only terminal in the rail: git makes the Starter commit, then npm install adds the packages, prints its audit summary and ends with an npm notice that a new major version of npm is available.](./01-starter-installed.webp)
:::

::: must
- `git commit` prints `Starter` as the message.
- `npm install` adds the packages and prints no `npm error` line.
:::

::: may
- The commit id, and the package counts and timings `npm install` prints.
- The audit summary `npm install` prints, `found 0 vulnerabilities` or a count of vulnerabilities. It changes as new advisories are published against the starter's packages, and this tutorial never builds or runs the starter.
- Whether `npm install` ends with an `npm notice` block about a new major version of npm, after the audit summary.
:::

::: ifnot node or npm is not recognised
Node.js 24 or later isn't on your `PATH`. Install it as [Node.js and npm](/guide/installation#node-js-and-npm) shows, close and reopen Quay so its terminals see it, then paste the line again.
:::

::: ifnot git commit says Author identity unknown
Git doesn't know your name and email yet. Set them as [Git](/guide/installation#git) shows, then paste the line again.
:::

:::

::: step

## 2. Open asker and check the plugin

::: do
1. Press `Ctrl+Shift+B N`. Under **Autonomous AI Agents**, click **Claude**. Leave **Permission Mode** on **Skip Permissions (Default)** and **Model** on **Default (your Claude Code /model setting)**. Type `asker` in **Terminal Label (Optional)** and click **Start Terminal (Enter)**. `asker` takes the stage, and the PowerShell terminal keeps running behind it.
2. Wait until the status strip at the bottom of the stage shows a green tick and `Ready for next prompt`. Claude Code may ask first whether you trust this folder, and to accept Bypass Permissions mode; the If nots below show how to answer.
3. Paste the line below into `asker`. Claude Code opens its plugin screen on the **Discover** tab, which lists plugins you can install, not the ones you have.
4. Press `Tab` once to move to the **Installed** tab, then type `event` to filter its list down to the `event-bridge` row.
5. Press `Esc` until the plugin screen closes. The first press only clears the search.
:::

::: paste `asker`
```text
/plugin
```
:::

::: see
![Claude Code's plugin screen on the Installed tab, filtered by event: the event-bridge row has a green tick and reads Plugin and event-bridge.](./02-plugin-check.webp)
:::

::: must
- On the **Installed** tab, filtered by `event`, the `event-bridge` row has a green tick and reads `event-bridge  Plugin  event-bridge`.
- After the plugin screen closes, the status strip shows a green tick and begins `Ready`, and `asker`'s pane shows no plugin hint.
:::

::: may
- Any other plugins, skills or servers the filter `event` matches.
- How Claude Code lays out its plugin screen.
:::

::: ifnot asker asks whether you trust this folder
Claude Code asks once for each new folder: `Trust this folder?`, with the folder's path under it. It lists **No, exit** first, with the cursor on it. Click into `asker`, press the Down arrow to move to **Yes, I trust this folder**, and press Enter.
:::

::: ifnot asker asks you to accept Bypass Permissions mode
Quay started `asker` in Skip mode, which Claude Code calls Bypass Permissions mode, and Claude Code asks once before its first session in that mode. Click into `asker`, choose **Yes, I accept** and press Enter.
:::

::: ifnot asker shows the plugin hint
The hint is one line at the top of the pane that begins `No events from the event-bridge plugin.` If Claude Code is showing a prompt in the pane, answer it, and the hint clears on its own. Otherwise click **Copy** on the hint, press `Ctrl+Shift+B 1` to bring back the PowerShell pane, paste the install line and press Enter. Press `Ctrl+Shift+B 2` to return to `asker`, type `/reload-plugins` and press Enter. The hint goes away as soon as Quay hears from the plugin.
:::

::: ifnot event-bridge is listed but disabled
Press `Esc` until the plugin screen closes. Press `Ctrl+Shift+B 1` and paste `claude plugin enable event-bridge@event-bridge` into the PowerShell pane. Then press `Ctrl+Shift+B 2`, type `/reload-plugins` in `asker` and press Enter.
:::

:::

::: step

## 3. Open answerer beside it

::: do
1. Fold the companion with `Ctrl+Shift+B B` so the panes have room. The companion's column on the window's right edge closes, and the stage runs to the edge.
2. Press `Ctrl+Shift+B`, let go, then type a percent sign, `%`, which on most keyboards is `Shift+5`. The page writes this as `Ctrl+Shift+B %`. It must be the percent sign: a plain `5` doesn't split the stage. The stage splits in two: `asker` stays on the left, and the PowerShell terminal from step 1 comes back on the right.
3. Press `Ctrl+Shift+B O` to move focus to the right pane. Its border lights up.
4. Press `Ctrl+Shift+B N`. The dialog keeps your last choices, so **Claude** is still chosen and **Terminal Label (Optional)** still holds `asker`. Replace `asker` with `answerer` and click **Start Terminal (Enter)**. `answerer` takes the right pane, and the PowerShell terminal keeps running behind it. A new terminal always opens in the pane that has focus, which is why the split comes first.
5. Wait until `answerer`'s pane header shows a green dot and `Ready`. Claude Code doesn't ask about this folder again, because you trusted it in step 2.
:::

::: see
![The stage split in two: asker on the left and answerer on the right, both at Claude Code's prompt, each pane header with a green dot and Ready, and the rail listing pwsh, asker and answerer.](./03-two-agents.webp)
:::

::: must
- The rail lists `pwsh`, `asker` and `answerer` under the project, in that order.
- Both pane headers show a green dot and `Ready`, and neither pane shows a plugin hint.
:::

::: may
- The port number in the rail header.
- Claude Code's welcome text and the model it names.
:::

::: ifnot answerer opened on the left, over asker
Focus was still on the left pane. Press `Ctrl+Shift+B 2` to put `asker` back on the left, then `Ctrl+Shift+B O` to move focus to the right pane and `Ctrl+Shift+B 3` to show `answerer` there.
:::

::: ifnot answerer shows the plugin hint
Do step 2's fix for the plugin hint, but in `answerer`: `/reload-plugins` goes into `answerer`, which `Ctrl+Shift+B 3` brings back.
:::

:::

::: step

## 4. Send answerer a message yourself

::: do
1. Click into `answerer`'s pane on the right, so it is the selected terminal, then press `Ctrl+Shift+B M`. The companion unfolds on the window's right edge and opens its **Activity** view for `answerer`.
2. Check that the message strip at the foot of the view reads `Send answerer a task`.
3. Paste the line below into the message strip, then press Enter or click **Send**. Quay always sends it as you, so it reaches `answerer` exactly as if you had typed it into its pane. A message from another agent arrives with a `[Peer agent (<name>)]:` prefix instead, as step 6 shows.
4. Watch the new entry in the Activity view, **From You**, until its status reads `completed` and `answerer`'s reply shows under it.
:::

::: paste Activity
```text
Say hello in one short sentence, then tell me the name of the folder you are working in.
```
:::

::: see
![The companion's Activity view for answerer: one entry, From You, with the line you sent and the status completed, and answerer's greeting naming the hello-a2a folder under it; the message strip at the foot reads Send answerer a task.](./04-dispatch-as-user.webp)
:::

::: must
- The Activity view shows an entry that reads `From You`, with the line you sent.
- Its status is `completed`.
- Under it, `answerer`'s reply names `hello-a2a`, the folder you unzipped the starter into.
:::

::: may
- The greeting's wording.
- The time on the entry.
- Whether the view also lists a tool call `answerer` made to find its folder.
- Whether you saw the toast in the top right as the message left, `You → answerer` marked **DISPATCHED** with a **View Terminal** button. It leaves after a few seconds.
:::

::: ifnot the message strip names asker or pwsh
The Activity view shows the selected terminal, and it was not `answerer`. Click into `answerer`'s pane on the right and press `Ctrl+Shift+B M` again, then paste the line into the message strip.
:::

::: ifnot the entry stays dispatched for more than a minute
Look at `answerer`'s pane. If it shows the plugin hint, do step 2's fix for it in `answerer`, then press `Ctrl+Shift+B M` and send the line from the message strip again.
:::

:::

::: step

## 5. asker finds its peers

::: do
1. Click into the `asker` pane on the left.
2. Fold the companion again with `Ctrl+Shift+B B`, so both panes have room for the replies.
:::

::: paste `asker`
```text
Call the quay_list_agents tool and list every agent it returns whose project is this folder, one per line, with its name, run kind, level and status.
```
:::

::: see
![Both panes: asker on the left shows Called quay, then lists asker as claude, full peer, working and answerer as claude, full peer, idle; answerer on the right shows its greeting from step 4.](./05-list-agents.webp)
:::

::: must
- `asker`'s pane shows `Called quay`, and its answer names `quay_list_agents` or reports what it returned.
- Two agents in this folder: `asker` and `answerer`, both of run kind `claude` and level `full peer`. The PowerShell terminal is not a peer, so it isn't listed.
- `answerer`'s status is `idle`. `asker`'s is `working`, because it is busy with your request.
:::

::: may
- How `asker` words its answer and lays out the list.
- Whether `asker` also mentions agents in your other projects, or terminal ids.
:::

::: ifnot asker says it has no quay_list_agents tool
Only Claude Code terminals that Quay starts get the `quay` tools. Type `/mcp` in `asker` and press Enter: `quay` should show as connected. If it doesn't, point at `asker` in the rail, click the **×** at the right end of its row (**Close terminal**), and open it again as in step 2.
:::

:::

::: step

## 6. asker asks, and waits for the reply

::: paste `asker`
```text
Use quay_send_message to send answerer this message, and wait for the reply: Read package.json and reply in one line with the package name, its version and the names of its scripts. When the reply comes back, quote it to me exactly.
```
:::

::: see
![Both panes: answerer on the right received the message with the Peer agent (asker) prefix, read package.json and replied that the package is hello-a2a, version 0.3.0, with the scripts greet, test and typecheck; asker on the left shows Called quay, then says answerer replied and quotes that line.](./06-reply-quoted.webp)
:::

::: must
- The message arrives in `answerer`'s pane with the `[Peer agent (asker)]:` prefix, and `answerer` answers it.
- `asker`'s pane shows `Called quay`, then quotes `answerer`'s reply.
- `asker`'s quote names `hello-a2a`, `0.3.0`, and the scripts `greet`, `test` and `typecheck`.
- At the end, both pane headers show a green dot and `Ready`.
:::

::: may
- The agents' wording.
- How long it takes, up to a minute.
- Whether `asker` calls `quay_list_agents` again first.
:::

::: ifnot asker says answerer's event-bridge plugin isn't reporting
`answerer`'s pane shows the plugin hint, so it could take the message but not reply. Do step 2's fix for it in `answerer`, then paste this step's line into `asker` again.
:::

::: ifnot asker says answerer received the task but is still working
`answerer` took longer than the 60 seconds a sender waits for a reply. Wait until `answerer`'s pane header shows a green dot and `Ready`, then paste this step's line into `asker` again. Work that takes longer goes through a file mailbox instead, which a later tutorial teaches.
:::

::: ifnot asker says Successfully dispatched task to answerer
`asker` sent the message without waiting, so no reply came back to it. Paste this step's line into `asker` again.
:::

:::

::: step

## 7. asker checks on answerer

::: paste `asker`
```text
Call quay_get_agent_status for answerer and tell me in one line its status and its last task.
```
:::

::: see
![Both panes: asker on the left shows Called quay, then says answerer is idle and its last task was "Read package.json and reply in o"; answerer on the right is Ready.](./07-agent-status.webp)
:::

::: must
- `asker`'s pane shows `Called quay`, and its answer reports `answerer`'s status and last task.
- `answerer`'s status is `idle`.
- Its last task begins `Read package.json`, without the `[Peer agent (asker)]:` prefix.
:::

::: may
- The auto-approved count.
- How much of the task `asker` quotes. Quay keeps only its first 32 characters.
:::

:::

::: step

## 8. asker tells everyone

::: paste `asker`
```text
Call quay_broadcast with the text: Hello, A2A is working. Then tell me it was sent.
```
:::

::: see
![The Swarm Broadcast from asker toast in the top right reads Hello, A2A is working.; answerer's pane shows the same broadcast in a banner along its top and [Peer agent broadcast (asker)]: Hello, A2A is working. as its newest prompt, while asker is still at work on the call.](./08-broadcast.webp)
:::

::: must
- `answerer`'s pane shows `[Peer agent broadcast (asker)]: Hello, A2A is working.`
- `asker`'s own pane does not: a broadcast reaches every other peer, never its sender.
- `asker` says the notice reached `answerer`. A broadcast never waits for replies, so whatever `answerer` says back stays in its own pane.
:::

::: may
- What `answerer` says back.
- Whether `answerer`'s pane also shows a one-line banner along its top, `Swarm Broadcast from asker: Hello, A2A is working.`
- Whether you saw the toast, **Swarm Broadcast from asker**. It leaves after a few seconds; the notice in `answerer`'s pane is the lasting evidence.
:::

:::

::: step

## 9. Check it worked

::: do
1. Click into `asker`'s pane and press `Ctrl+Shift+B M`. The companion unfolds again. Its Activity view lists `asker`'s tool calls and the messages it sent, oldest first, so the newest is at the bottom. Scroll the view to read them all.
2. Click into `answerer`'s pane and press `Ctrl+Shift+B M` again. Its Activity view lists the messages it got.
3. With focus on the right pane, press `Ctrl+Shift+B 1` to show the PowerShell terminal there. `answerer` keeps running behind it.
:::

::: paste PowerShell pane
```text
git status --short
```
:::

::: see
![asker's Activity view in the companion: its quay tool calls and two To answerer entries, the package.json message completed with answerer's reply naming hello-a2a and 0.3.0 under it, then the broadcast Hello, A2A is working. at the bottom.](./09-message-trail.webp)
:::

::: must
- `asker`'s Activity view lists two `To answerer` entries, oldest first: the `package.json` message, then the broadcast `Hello, A2A is working.`
- The `package.json` entry is `completed`, and the reply under it names `hello-a2a` and `0.3.0`.
- `answerer`'s Activity view lists `From You` first, `completed` with a reply under it, then two `From asker` entries.
- `git status --short` prints nothing.
:::

::: may
- The times, and the wording of each reply.
- Which tool calls each view lists between the messages.
- Whether the broadcast entry is `completed` with `answerer`'s acknowledgement under it, or still `dispatched` while `answerer` answers.
- The folder in the PowerShell prompt, which is wherever you unzipped the starter.
:::

::: ifnot git status lists a file
An agent changed a file it was told to leave alone. Paste `git checkout -- .` into the PowerShell pane to put the starter back, then paste `git status --short` again. The messaging still worked; the Activity views are the proof.
:::

::: done
- ✅ `asker`'s Activity view shows both messages it sent to `answerer`, and the `package.json` one is `completed` with a reply naming `hello-a2a` and `0.3.0`.
- ✅ `answerer`'s Activity view shows your message, `From You`, `completed` with a reply.
- ✅ `asker`'s pane quotes a reply naming `hello-a2a` and `0.3.0`.
- ✅ `answerer`'s pane shows `[Peer agent broadcast (asker)]: Hello, A2A is working.`
- ✅ `git status --short` printed nothing.
:::

:::

::: next
[A2A 2: Contract-first handoff](/tutorials/a2a/contract-first-handoff/)

Have two agents agree a notes app's API over the A2A bus before either builds its half.
:::
