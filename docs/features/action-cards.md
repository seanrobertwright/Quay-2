# Action cards

An **action card** is a suggested next step that Quay draws in the Projects panel, directly under
the row it is about. It says why it appeared and what it will send, and nothing is sent until you
confirm.

Quay has two kinds of action card:

- **Implement ticket** starts a ticket in a new worktree with a new Claude Code terminal, or in an
  idle agent terminal you already have open.
- **Review changes** runs Claude Code's built-in `/code-review` on a pull request an agent opened
  for its ticket, in the terminal that did the work, or in a new Claude Code terminal in its folder
  when that terminal can't take it. See [Review changes](#review-changes).

At most 10 action cards are open at once across all projects; each other card waits as a one-line
chip on its row that opens it. See [At most 10 open at once](#at-most-10-open-at-once).

You can dismiss a card you don't want. It stays away until its subject changes, and you can bring
it back with **Undo** or **Restore**. See [Dismissing a card](#dismissing-a-card).

## When an Implement ticket card appears

Each project gets at most one Implement ticket card. It goes under the lowest-numbered ticket on
the project's **Ready to start** list that has the `ready-for-agent` label, no `wayfinder:*`
label and no sub-issues, and whose card you have not dismissed. Ready to start lists the same
tickets it always did; the labels, sub-issues and dismissals decide only which ticket gets the
card.

A ticket split into GitHub sub-issues is an umbrella for them, so it never gets the card, even
with `ready-for-agent`. The card goes to the next ticket that qualifies, and the umbrella keeps
its row on Ready to start. Quay counts sub-issues when the pipeline reads the project's open
tickets; when GitHub gives no count, Quay reads it as none. A ticket that lists its parts only in
its body is not an umbrella to Quay.

Ready to start shows three tickets before its +N link. When the card's ticket is not among those
three, because the first ones don't qualify, Quay shows that ticket's row after them, before the
+N link, so the card always sits under its row.

The card goes away once its ticket leaves Ready to start, for example once a terminal is linked to
it.

## What the card shows

From top to bottom:

1. **Implement ticket #N**, with how old the card's data is on the right, such as "as of 3 min ago".
   The age counts from the panel's last read of the project's tickets that landed. See
   [How fresh a card is](#how-fresh-a-card-is).
2. Why the card appeared: "#N is next on Ready to start for an agent".
3. A **Send to** list: a new worktree with Claude Code first, then each terminal the card can use
   instead, by name and folder. See [Choosing where it runs](#choosing-where-it-runs).
4. A **Branch** field you can edit. It starts as `feat/<N>-<slug>`, the slug made from the ticket's
   title. Under it the card names the base: "from `origin/<default>`, fetched just before
   sending" for a new worktree, or "from `origin/<default>`, which the agent fetches before it
   starts" for an existing terminal. The default branch is the one `origin/HEAD` names, or
   `master` when it names none. If Quay can't read it at all, the line says so and the card can't
   start.
5. Two lines of the prompt the terminal will get.
6. **Start in new worktree**, or **Run in `<terminal>`** when you chose an existing terminal, then
   **Edit prompt** and **Dismiss**. See [Dismissing a card](#dismissing-a-card).

The row's own **Implement** button stays beside the ticket and works as it always has.

## Choosing where it runs

The **Send to** list starts on the new worktree. After it, the list offers each agent terminal in
the project or one of its worktrees that is idle and holds neither a ticket nor a pull request,
shown as its name, "in", and its folder. A terminal that is working, waiting or exited is not
listed, and neither is one that holds a ticket or a pull request, so two tickets never share a
session.

The card remembers no choice. If the terminal you chose leaves the list, because it starts working
or gets a link, the list goes back to the new worktree; so does a send that Quay refuses. If the
confirm row was open for that terminal, it closes and focus moves to **Send to**, so **Send** never
goes to a target you did not confirm.

## The prompt

The prompt points the agent at the ticket instead of copying it. It names the ticket, its
repository and URL, the branch and its base, and tells the agent to read the ticket with
`gh issue view`, run the project's tests and linters, push the branch and open a pull request
whose body includes `Closes #N`, and stop without merging. The ticket's title is quoted as data,
so a title can't act as an instruction.

For a new worktree the prompt says the agent is already on the branch, made from
`origin/<default>`. An existing terminal gets no new branch from Quay, so its prompt says instead:
"Fetch `origin/<default>` and create branch `<branch>` from it before you start."

### Editing the prompt

**Edit prompt** opens an editor in place of the two-line preview, labelled **Prompt**, with
"Sent as one line." under it, and moves focus into it. Drag its corner to make it taller. Click
**Edit prompt** again to close it; the preview then shows the prompt as you edited it. The button
carries `aria-expanded` and `aria-controls`, so a screen reader can tell whether the editor is
open and what the button controls.

Whatever is in the editor when you click **Send** is what the terminal gets. You can type line
breaks, but each run of them is sent as one space, so a line break never submits half a prompt.

Once you edit the prompt, it no longer follows the **Branch** field: if you change the branch
afterwards, change the branch named in the prompt too.

Your edits live only on the card on screen. A failed check keeps them, so you can fix what failed
and click **Send** again without retyping. They are dropped when the card is drawn again from
changed data, such as a renamed ticket, or when the card goes away. Quay stores nothing about an
edit.

## Sending

**Start in new worktree**, or **Run in `<terminal>`**, opens a confirm row inside the card that says
what will happen, with **Send** and **Back**. Focus moves to Send; Back closes the row and returns
focus to the button that opened it.

### To a new worktree

When you click **Send**, Quay:

1. reads the ticket from GitHub again and checks that the card still qualifies (see
   [Checked again on Send](#checked-again-on-send));
2. checks that the project folder still holds a git repository;
3. checks that no local branch and no worktree already uses the branch name, and that git accepts
   it as a branch name;
4. fetches the default branch from `origin`;
5. creates the worktree on the new branch from `origin/<default>`, in the project's `.worktrees`
   folder, with a Claude Code terminal named `wt-<branch>`, such as `wt-feat/1109-tracer`, that
   gets the prompt, as one line, when it starts;
6. links that terminal to the ticket, so the card and the ticket's Ready to start row go at once.

### To an existing terminal

When you click **Send**, Quay first reads the ticket from GitHub again and checks that the card
still qualifies (see [Checked again on Send](#checked-again-on-send)). Then it reads the terminal
again and checks, without waiting for it to settle, that:

1. it still exists and runs an agent;
2. it is still idle;
3. it still works in the folder the card named;
4. it still holds no ticket and no pull request;
5. no local branch and no worktree uses the branch name, and git accepts it as a branch name.

Then it types the prompt into the terminal, as one line, the same way Quay types any prompt into an
agent, and links the terminal to the ticket, so the card and the ticket's Ready to start row go at
once. Quay fetches nothing and creates nothing for this target: the prompt asks the agent to fetch
the base and create the branch.

### When a send is refused

If a check or the fetch fails, nothing is created and nothing is sent, and Quay never tries
another target instead. A card that no longer qualifies, or whose data changed, is handled as
[Checked again on Send](#checked-again-on-send) says. The card shows one alert line that names what failed, such as "Couldn't
fetch origin, so nothing was sent" or "claude-4 is no longer idle, so nothing was sent", and the
Send to list goes back to the new worktree. When the branch name is the problem, focus moves to
the Branch field; otherwise it moves to the Send to list. Your prompt edits stay.

After a send, the project's pipeline says "Sent to" and the terminal's name, announced politely to
screen readers, and the card goes once the link takes hold.

## Review changes

A **Review changes** card appears under a terminal's lane once the agent in it has opened a pull
request for its ticket and stopped working.

### When a Review changes card appears

A lane gets the card when all of these hold:

- its terminal holds a ticket and a pull request, so the lane shows both;
- the pull request reads open, and not draft;
- the terminal has been idle, waiting or exited for at least 60 seconds, counted from when its
  status last changed, so the card doesn't come and go between an agent's turns;
- the terminal did not run an Archon workflow, which reviews its own diff;
- GitHub shows no review decision of approved or changes requested;
- no review was sent from a card at the pull request's current head commit;
- you have not dismissed the card at the pull request's current head commit.

Failing checks don't hide the card: a red pull request still gets looked at.

Each pull request gets at most one card. When two terminals hold the same pull request, the one
that took it most recently decides: the card goes under its lane, or nowhere while that terminal
is working.

A terminal that holds a pull request but no ticket has no lane, so it gets no card.

### What the Review changes card shows

From top to bottom:

1. **Review changes #N**, where N is the pull request's number, with how old the card's data is on
   the right. The age counts from the panel's last read of the pull request that landed. See
   [How fresh a card is](#how-fresh-a-card-is).
2. Why the card appeared, such as "PR #574 ready for review · claude-3 idle 3m · +120 −30 in
   6 files · checks passing": the terminal's state and how long it has held, the size of the diff,
   and the checks in the same words the lane uses. **Open PR #N** opens the pull request in your
   browser.
3. A **Send to** list holding the card's one target: the lane's own terminal, by name and folder,
   or "New Claude Code terminal in `<folder>`". See
   [Where the review runs](#where-the-review-runs).
4. A two-line preview of the prompt: `/code-review` and the pull request's number, or the pull
   request's URL when it is in another repository than the terminal's own. Nothing else is added,
   since any other word would reach `/code-review` as an argument.
5. **Run in `<terminal>`**, or **Start in new terminal** for a new terminal, then **Edit prompt**
   and **Dismiss**.

**Edit prompt** works as it does on an Implement ticket card (see
[Editing the prompt](#editing-the-prompt)): whatever you add, such as an argument for
`/code-review`, is sent as one line. Your edits are dropped when the card is drawn
again at a new head commit, or goes away. Its why line counting up the idle time is not a redraw.

### Where the review runs

The Send to list holds one target, since `/code-review` is Claude Code's:

- **The lane's own terminal**, when it is an idle Claude Code terminal. The review runs where the
  work was done, after `/clear`.
- **A new Claude Code terminal in the lane terminal's folder**, when that terminal is waiting on
  you, has exited, or runs another CLI. A line under the list says why, such as "claude-3 is
  waiting on you, so the review starts in a new Claude Code terminal".

The target follows the terminal: if it goes from idle to waiting while the card is open, the list
changes to the new terminal. If the confirm row was open, it closes and focus moves to **Send to**,
so **Send** never goes to a target you did not confirm. Your prompt edits stay.

### Sending a review

**Run in `<terminal>`**, or **Start in new terminal**, opens a confirm row that says what will
happen, with **Send** and **Back**. Focus moves to Send; Back closes the row and returns focus to
the button that opened it.

#### To the lane's own terminal

When you click **Send**, Quay first reads the pull request from GitHub again and checks that the
card still qualifies (see [Checked again on Send](#checked-again-on-send)). Then it reads the
terminal again and checks, without waiting for it to settle, that:

1. it still exists and runs Claude Code;
2. it is still idle;
3. it still works in the folder the card named;
4. it still holds the card's ticket and pull request.

Then it types `/clear`, so the review starts from a fresh context, then the prompt, the same way
Quay types any prompt into an agent. Last, it records the pull request as reviewed at the head
commit the card was drawn from, so the card goes and stays away until new commits move the head.

#### To a new terminal in the folder

When you click **Send**, Quay first reads the pull request from GitHub again and checks that the
card still qualifies (see [Checked again on Send](#checked-again-on-send)). Then it checks that
the folder the card named still holds a git repository.
Then it starts a Claude Code terminal there named `review-<N>`, such as `review-574`, that gets the
prompt, as one line, when it starts, and links that terminal to the lane's ticket and pull request
at once, so the new terminal's lane is the same lane. Last, it records the pull request as reviewed
at the head commit the card was drawn from, as above.

#### When a review is refused

If a check fails, or the terminal doesn't take what Quay types or doesn't start, nothing more is
typed or started and no review is recorded, and Quay never tries another target instead. A card
that no longer qualifies, or whose pull request has new commits, is handled as
[Checked again on Send](#checked-again-on-send) says. The card
shows one alert line that names what failed, such as "claude-3 is no longer idle, so nothing was
sent" or "The folder E:/alpha/.worktrees/feat-574 is gone, so nothing was sent", and focus moves
to the Send to list.

After a send, the line under the lane says "Sent to" and the terminal's name, announced politely
to screen readers.

### What Quay remembers

Quay keeps the reviews sent from cards in one versioned entry in the app's local storage, so a
restart doesn't bring a reviewed card back. Each record names the repository, the pull request's
number and its head commit, with when the review was sent. The same entry keeps the cards you
dismissed; see [Dismissing a card](#dismissing-a-card).

A record goes once the panel reads its pull request as merged, closed or at another head commit.
Records whose pull request no lane reads any more are kept for 30 days, and at most 500 of them,
the oldest dropped first. An entry Quay can't read, or one of an unknown version, is discarded with
a warning in the app's developer console; the worst it costs is that a card shows again. An entry
written before Quay kept dismissals still reads, with its reviews and no dismissals.

The same entry keeps each card that has been shown, with the id the card record names it by and
when it was first shown, so the card keeps that id across a restart. A shown card's record goes
when the card ends, or with its subject as above, and records whose subject the panel no longer
reads are bounded the same way. An entry written before Quay kept shown cards still reads, with its
reviews and dismissals and no shown cards.

## At most 10 open at once

So the panel stays readable on a busy day, at most 10 action cards are open at once, across all
projects. Quay ranks the cards to decide which ones start open:

1. Review changes cards come before Implement ticket cards, so finished work doesn't wait behind
   new work.
2. Review changes cards go by how long their terminal has not been working, counted from when its
   status last changed, the longest first.
3. Implement ticket cards follow in the order the panel lists the projects.

Cards that tie keep the order the panel lists them in. The ranking decides only which cards start
open: every card stays under its own row. A card you dismissed doesn't count toward the 10, so a
dismissal frees a slot.

Each other card is a one-line chip on its row instead: **Ready to run** on the ticket's Ready to
start row, before its **Implement** button, or **Review ready** in the lane's state line. A chip is
a button. Click it, or press Enter or Space on it, and the card opens in full under its row and
takes focus. A card you open from its chip stays open however later reads rank it, until it goes
away or its row is hidden, and you can open as many as you like. A card that goes away and comes
back starts as the ranking places it again.

The ranking is worked out again each time the cards are, such as after each read, so an open card
can move past the first 10, for example when a review becomes ready for a lane that has waited
longer. It then shows as its chip again, and any prompt edits on it are dropped.

## Hidden projects

A hidden project gets no action cards. While a project is hidden, Quay reads nothing from GitHub
for its ticket pipeline and offers no card for it or its worktrees. Its cards don't count toward the
10, so they leave their slots to other projects' cards.

Hiding a project writes nothing to the [card record](#what-quay-records), and neither does showing
it again: its open cards are not judged gone while it is hidden, and each keeps its id within the
limits in [What Quay remembers](#what-quay-remembers). When you show the project, Quay reads its
tickets and pull requests again and works out its cards from that read, as after any other read. A
card that still applies comes back as the same card, and one whose subject changed while the
project was hidden ends the way it would after any read.

## Dismissing a card

**Dismiss** sits on every open card, after **Edit prompt**. A chip has no Dismiss; open the card
first.

When you click **Dismiss**, the card's place under its row shows "Dismissed." and **Undo**, focus
moves to Undo, and the line under the project's pipeline, or under the lane for a Review changes
card, says which card was dismissed, announced politely to screen readers. Nothing is sent, and
dismissing a Review changes card does not count as reviewing it.

**Undo** brings the card back on the spot, open under its row, and moves focus to it. The Undo
line stays until you click it, or until the card leaves the project's list of dismissed cards
(see [Restoring a dismissed card](#restoring-a-dismissed-card)), such as when you restore it
there. Each project's Ready to start shows one Undo line at a time, so dismissing another
Implement ticket card in the same project moves it to that card's row. The line itself is not
kept across a restart; the dismissal is.

### How long a dismissal lasts

A dismissal survives a restart, and lasts until the card's subject changes:

- **Implement ticket:** the card stays away while its ticket stays on Ready to start, and the
  project's Implement ticket card goes to the next ticket that qualifies. Once the ticket leaves
  Ready to start, because it is closed, gets an open blocker, is assigned to someone else or is
  linked to a terminal, Quay deletes the dismissal, so a ticket that comes back can get a card
  again. Quay only does this after a read of the project's open tickets that held all of them.
  Removing a ticket's `ready-for-agent` label hides its card but leaves it on Ready to start, so
  the dismissal stays.
- **Review changes:** the card stays away while the pull request's head commit stays the same.
  New commits that move the head end the dismissal, and the card comes back once the terminal has
  again not been working for 60 seconds. A pull request that merges or closes ends it too.

Dismissals whose subject the panel no longer reads, such as a ticket in a project you removed,
are kept for 30 days, and at most 500 of them, the oldest dropped first.

### Restoring a dismissed card

Each project with dismissed cards shows "N dismissed" at the end of its pipeline, after Merged
today. It is a toggle: click it to list the dismissed cards, each by its type and number, with the
ticket's title for an Implement ticket card, and a **Restore** button. The toggle carries
`aria-expanded` and `aria-controls`, so a screen reader can tell whether the list is open and what
the toggle controls.

**Restore**, like Undo, deletes the dismissal, and the card qualifies again on the next evaluation,
which comes at once. The line under the project's pipeline says which card was restored. Focus
moves back to the toggle, or to that line when you restored the last one and the toggle goes.

The list holds the cards that would be drawn but for their dismissal. A dismissed Review changes
card whose terminal is working again leaves the list until the terminal stops for 60 seconds.

## How fresh a card is

The Projects panel reads a project's tickets, and the pull request of each lane, from GitHub in
full. When it does depends on whether the project is selected:

- **The selected project** is read when you select it, and again each time Quay's GitHub polling
  finds a change there or Quay itself changes something on GitHub.
- **Every other project** is never read on a timer. It is read when you open the Projects panel,
  when you press the refresh button on its row, when you close one of its tickets from the panel,
  and after a merge from the Merge undo window. If Quay is minimized when that merge happens, the
  read waits until you show Quay again. Its row shows when the last read that got its tickets
  finished, such as "checked 2:14 PM", next to the refresh button. A read that fails to get them
  leaves that time as it was.

Opening the panel, or pressing the refresh button on its row, reads the selected project too. A
project or lane the panel has not read yet, as at launch, is read once the panel is open and Quay
is not minimized.

A card's age, such as "as of 3 min ago", counts from the last of those reads that landed, not from
the last poll, so it also grows while polling finds nothing new. A read that fails changes nothing
on the card, so its age keeps growing. Once the card's data is more than 10 minutes old, the age
turns the warning colour, and hovering over it says it was read more than 10 minutes ago. The rest
of the card stays as it was.

### Checked again on Send

When you click **Send**, before it checks the terminal or the folder the card sends to, Quay reads
the card's repository from GitHub again, the same read the project's refresh button makes, and
checks the card against what it finds. That read also updates the project's lists, lanes and
"checked" time.

An Implement ticket card's ticket must still be:

- open;
- assigned to you or to no one;
- free of open blockers;
- linked to no terminal;
- labelled `ready-for-agent`, with no `wayfinder:*` label and no sub-issues.

A Review changes card's pull request must still be:

- held by the lane's terminal;
- open, and not draft;
- without a review decision of approved or changes requested.

**If the card no longer qualifies,** nothing is sent. The card goes, since the panel draws from the
new read, and one alert line takes its place, such as "#1097 was closed, so nothing was sent" or
"PR #574 was merged, so nothing was sent". For an Implement ticket card the line sits at the end
of Ready to start; for a Review changes card it sits under the lane. Focus moves to the line, and once you move on, by clicking elsewhere or moving focus away, it fades.

**If the card still qualifies but its data changed,** nothing is sent either. That is a renamed
ticket, or new commits on the pull request. The card is drawn again from the new read, such as
with the new title in its prompt or the new diff size in its why line, and its alert line says
what changed, such as "#1097's title changed, so nothing was sent. Check the card and send
again" or "PR #574 has new commits, so nothing was sent. Check the card and send again". Focus
moves back to **Start in new worktree**, **Run in `<terminal>`** or **Start in new terminal**, so
you confirm the card again. As with any redraw, your prompt edits are dropped.

**If Quay can't read GitHub,** nothing is sent, and the card's alert line says so, such as
"Couldn't read #1097 from GitHub, so nothing was sent".

**If the card goes while Quay is still checking,** for example because the lane's terminal starts
working just after you click **Send**, a send that stops still says why. Its alert line, such as
"claude-3 is no longer idle, so nothing was sent", takes the card's place, with focus, the same way
as for a card that no longer qualifies. If the card's data changed, the line says what changed and
leaves out "Check the card and send again".

**If the lane or the project's lists go too,** for example because you close the lane's terminal or
collapse the project while Quay is still checking, the alert line, such as "The terminal claude-3 is
gone, so nothing was sent", shows at the top of the Projects panel instead, above the projects, with
focus. It fades the same way once you move on.

## What Quay records

Quay keeps the [card record](../guide/surfaces.md#the-card-record), a daily file of what becomes
of action cards, without their titles, prompts, branch names or folders. It records each card from
when it is first shown to its end: when you open its chip, edit its prompt, click **Run**, send it,
or dismiss, undo or restore it, each send Quay refuses and why, and each card that goes away on its
own, and why. It also records each ticket and each pull request a terminal is linked to, as
`linked` and `pull_request_linked` lines, and whether an action card's send linked it. Opening a
ticket or pull request in the companion, from the Source control panel or the Ticket view, links
nothing and records nothing; **Link to ‹terminal›** over it does both.

Each card keeps one id from when it is first shown, so a card that comes back after a restart, or
after a read that hid it for a while, is the same card and is not recorded as shown again. A card
is recorded as gone only when Quay sees why: a terminal now holds its ticket, a read shows its pull
request merged, closed, a draft, at a new head commit or with a review decision, its lane's
terminal is working again, or its lane's terminal is closed. A read that fails records nothing. A
card you sent, dismissed or reviewed is not recorded as gone. An Implement ticket card whose ticket
leaves Ready to start another way, such as being closed or assigned to someone else, ends with no
gone line, since none of the reasons fits. Hiding or showing a project records nothing; see
[Hidden projects](#hidden-projects).
