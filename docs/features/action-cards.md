# Action cards

An **action card** is a suggested next step that Quay draws in the Projects panel, directly under
the row it is about. It says why it appeared and what it will send, and nothing is sent until you
confirm.

Quay has one kind of action card so far: **Implement ticket**. It starts a ticket in a new
worktree with a new Claude Code terminal.

## When an Implement ticket card appears

Each project gets at most one Implement ticket card. It goes under the lowest-numbered ticket on
the project's **Ready to start** list that has the `ready-for-agent` label, no `wayfinder:*`
label and no sub-issues. Ready to start lists the same tickets it always did; the labels and
sub-issues decide only which ticket gets the card.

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
   The age counts from the panel's last read of the project's tickets.
2. Why the card appeared: "#N is next on Ready to start for an agent".
3. A **Send to** list. It holds one target so far: a new worktree with Claude Code.
4. A **Branch** field you can edit. It starts as `feat/<N>-<slug>`, the slug made from the ticket's
   title. Under it the card names the base: "from `origin/<default>`, fetched just before
   sending". The default branch is the one `origin/HEAD` names, or `master` when it names none.
   If Quay can't read it at all, the line says so and the card can't start.
5. Two lines of the prompt the new terminal will get.
6. **Start in new worktree** and **Edit prompt**.

The row's own **Implement** button stays beside the ticket and works as it always has.

## The prompt

The prompt points the agent at the ticket instead of copying it. It names the ticket, its
repository and URL, the branch and the base it was made from, and tells the agent to read the
ticket with `gh issue view`, run the project's tests and linters, push the branch and open a pull
request whose body includes `Closes #N`, and stop without merging. The ticket's title is quoted as
data, so a title can't act as an instruction.

### Editing the prompt

**Edit prompt** opens an editor in place of the two-line preview, labelled **Prompt**, with
"Sent as one line." under it, and moves focus into it. Drag its corner to make it taller. Click
**Edit prompt** again to close it; the preview then shows the prompt as you edited it. The button
carries `aria-expanded` and `aria-controls`, so a screen reader can tell whether the editor is
open and what the button controls. Typing in the editor closes an open confirm row, so you confirm
the prompt you will send.

Whatever is in the editor when you click **Send** is what the terminal gets. You can type line
breaks, but each run of them is sent as one space, so a line break never submits half a prompt.
Start in new worktree stays disabled while the prompt is blank.

Once you edit the prompt, it no longer follows the **Branch** field: if you change the branch
afterwards, change the branch named in the prompt too.

Your edits live only on the card on screen. A failed check keeps them, so you can fix what failed
and click **Send** again without retyping. They are dropped when the card is drawn again from
changed data, such as a renamed ticket, or when the card goes away. Quay stores nothing about an
edit.

## Sending

**Start in new worktree** opens a confirm row inside the card that says what will happen, with
**Send** and **Back**. Focus moves to Send; Back closes the row and returns focus to Start in new
worktree.

When you click **Send**, Quay:

1. checks that the project folder still holds a git repository;
2. checks that no local branch and no worktree already uses the branch name, and that git accepts
   it as a branch name;
3. fetches the default branch from `origin`;
4. creates the worktree on the new branch from `origin/<default>`, in the project's `.worktrees`
   folder, with a Claude Code terminal named `wt-<branch>`, such as `wt-feat/1109-tracer`, that
   gets the prompt, as one line, when it starts;
5. links that terminal to the ticket, so the card and the ticket's Ready to start row go at once.

If a check or the fetch fails, nothing is created and nothing is sent, and Quay never tries
another target instead. The card shows one alert line that names what failed, such as "Couldn't
fetch origin, so nothing was sent". When the branch name is the problem, focus moves to the Branch
field; otherwise it moves to the Send to list.

After a send, the project's pipeline says "Sent to" and the new terminal's name, announced politely
to screen readers, and the card goes once the link takes hold.
