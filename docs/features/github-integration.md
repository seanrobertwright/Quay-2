# Source Control Panel & Dependency Triage

The **Source control** panel (`Ctrl+Shift+B I`, or the Source control icon on the module bar) lists the repository's pull requests and issues, so you can triage issues, inspect pull requests, and resolve dependency blockers directly from Quay 2. It also opens Topos, the repo-wide Diffs and the Pre-PR Audit.

---

## Native Dependency Resolution & Red `BLOCKED` Badges

In complex engineering projects, issues often depend on upstream prerequisites (e.g. "Database migration #102 must complete before User API #104 can start").

Quay 2 uses GitHub's GraphQL API to automatically resolve issue dependencies:

```graphql
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    issue(number: $num) {
      blockedBy(first: 20) {
        nodes {
          number
          title
          state
          repository { nameWithOwner }
        }
      }
    }
  }
}
```

### Visual Blocker Badges

- Any issue blocked by an open issue shows a red tag in the issue list: `Blocked by 1`.
- The companion's Ticket view names each blocker; **Show the blocker** opens it there.
- Closed blockers are automatically ignored so you immediately know when an issue becomes unblocked.

---

## Filters & Search

- **Lists**: **Pull requests** or **Issues**, each with its own state filter.
- **State Filter**: `Open`, or `All` to include closed and merged ones.
- **Label Filter**: issues only, from the labels of the issues loaded so far.
- **Live Search**: filters by title or number, by head branch for pull requests and by label for issues.
- **Paging**: each list loads 50 rows at a time as you scroll, and stops at 500; filter to narrow a longer list.

---

## Opening a Pull Request or Issue in the Companion

Picking a row pins it to the selected terminal's terminal link and opens it in the companion: a pull request in the Pull request view, an issue in the Ticket view. With no terminal selected, the rows cannot be picked and the panel says so.

From the Ticket view, the **Implement** split button starts work on the issue: **Implement**, **Triage** or **New worktree**. A pull request that conflicts with its base has a button beside its row that runs Archon's conflict resolution workflow.

---

## Polling

Quay checks GitHub for the **selected project** by itself, so its GitHub views stay current without a press of Refresh. For a worktree, that is the repository it was made from. The checks go through `gh`, like every other GitHub read in Quay, and there is no setting for them.

### When Quay checks

| Quay's window | How often |
| --- | --- |
| In front | Every 15 s |
| Visible, but not in front | Every 60 s |
| Minimized or hidden | Never |

- **Back to Quay**: bringing Quay to the front, or showing it again, checks at once.
- **Switching project**: Quay checks the new project at once. The views read the new project in full anyway, so this first check only records where it stands.
- **Quay's own actions**: merging, commenting, closing, reopening, deleting or restoring a pull request's branch, and changing a ticket's assignees, labels or type reload the views at once. They don't wait for a check, and the next successful check doesn't reload the views again for the same action.

Checks never overlap. One that comes due while the last is still running is skipped, and each request may take up to 20 s.

Refresh reads a view again whatever polling is doing. Unless polling has stopped, it doesn't set off a check, so the [Polling marker](#the-polling-marker)'s time stays.

### What reloads

When a check finds a change, or Quay makes one, the views on screen reload in place. A comment you are typing, the open cell, the filters and the search all stay. These follow the polling:

- Source control's two lists, while its panel is open;
- the open pull request count on the module bar;
- the companion's Pull request and Ticket views, with their open cell;
- the diff lens;
- the pie menu's Merge, which shows only while the selected terminal's pull request can merge;
- the selected project's tickets and lanes in the Projects panel;
- the open pull requests that Quay matches to the selected project's terminals.

A Source control list that has loaded more than its first page doesn't reload by itself, so you keep your place. It shows **Updated on GitHub · Refresh** above its rows. Press it to read the list again from the top.

### What a check costs

- **The change probe** runs on every check. It is one conditional request for the most recently updated issue or pull request. When nothing has changed, GitHub answers `304 Not Modified`, which spends none of your rate limit. While no pull request check is pending, that is all a quiet check costs.
- **The checks probe** runs only while an open pull request of the selected project has a pending check, because a check that finishes doesn't update its pull request. It is one more conditional request per pull request, for the 5 most recently updated ones at most. Quay learns which checks are pending from the pull requests its views have already read.

The full reads, which do spend your rate limit, run when you open a view or switch project, and when something changed. The first request for a project or for a new commit has nothing to compare with, so GitHub always answers it in full.

### The Polling marker

The marker sits just left of Refresh in Source control's header: a colored dot, and the state in words.

| State | Marker | Dot | What Quay does |
| --- | --- | --- | --- |
| No check has answered since the project was selected | `Polling · checking…` | Grey | Waits for the answer. |
| The last check succeeded | `Polling · checked 2:14 PM` | Green | Checks at the normal pace. |
| The last check failed or timed out, or you are offline | `Polling · checked 2:14 PM · retrying` | Amber | Tries again after 30 s, 60 s and 120 s, then every 5 minutes. |
| Rate limit, and GitHub said how long to wait | `Paused by GitHub rate limit · until 2:31 PM` | Amber | Waits exactly that long. |
| Rate limit, and GitHub didn't say | `Paused by GitHub rate limit · retrying 2:16 PM` | Amber | Tries again after 60 s, then doubles the wait each time, up to 5 minutes. |
| GitHub refused the request, or `gh` isn't signed in | `Polling stopped · <short reason>` | Red | Stops. |

- **The time** is when the last check succeeded, whether or not it found a change. While Quay retries before any check has succeeded, the marker reads `Polling · retrying`.
- **The tooltip** explains the pace while polling is healthy. In trouble it gives the reason, in GitHub's own words where it sent any, and the time of the last successful check.
- **One success** ends the trouble and brings back the normal pace. If the trouble came soon after a change, the views reload once more, since their last reload may have failed too.
- **A wait is never cut short** by bringing Quay to the front or by Refresh. A project switch ends a failed check's wait, but not a rate limit's, which belongs to your account.
- **Stopped polling starts again** when you press Refresh in any GitHub view, switch project or come back to Quay.

A rate limit that one of the views' own GraphQL reads runs into pauses polling too. The next check reports it and asks GitHub nothing.

The views keep their last good data through all of this.

### GitHub in the status bar

While polling is retrying, paused or stopped, the status bar shows a **GitHub** item with the marker's dot. Its tooltip is the marker's text, and clicking it opens Source control. It goes away once a check succeeds. While polling is healthy there is no item.

A screen reader hears each change of state once: retrying, paused, stopped or resumed. It never hears a healthy check or a change that was found. This works with the status bar hidden too.

### Other projects

Quay doesn't poll the projects that aren't selected. The Projects panel reads one of them:

- when you open the panel;
- when you press the refresh button on its row;
- when you close one of its tickets from the panel;
- after a merge from the Merge undo window, or once Quay is shown again if it was minimized then;
- when you switch to it, which makes it the selected project;
- before an action card for it is sent.

A project or lane the panel has not read yet is read once the panel is open and Quay is not minimized.

Such a project's row shows when its tickets were last read, such as `checked 2:14 PM`, next to its refresh button. The time is when that read finished. A read that fails to get the tickets leaves it as it was. The selected project's row shows no time, since it follows the polling. [How fresh a card is](/features/action-cards#how-fresh-a-card-is) says what this means for action cards.

Quay also lists the open pull requests of a project that has terminals, to link each terminal to its pull request. That happens when its terminals or worktrees change, when an agent works on a pull request, or when you choose a terminal's link, never on a timer.

### What polling doesn't see

Press Refresh when you need one of these at once. Otherwise it shows after the next change that polling does see.

- **A deleted or transferred issue.** The change probe asks only about the most recently updated item, so when any other one goes, its answer stays the same.
- **A check re-run started on GitHub's website.** Once a pull request's checks have finished, Quay no longer asks about them.
- **A change made just after Quay's own action.** The next successful check takes everything up to then as already seen, so a change someone else makes between the action's reload and that check doesn't reload the views.
- **A commit status.** The checks probe asks about check runs, such as those of GitHub Actions. It doesn't see a service that reports through the older commit statuses finish.
- **A reload that failed.** If a view's reload fails but the checks keep succeeding, the view keeps what it had.

A project with no GitHub remote reads as retrying for as long as it is selected, although retrying can't help. This is a known gap: see [P11: A project with no GitHub remote reads as polling trouble](https://github.com/seanrobertwright/Quay-2/issues/1290).

#### What GitHub counts as an update

The change probe sees an action only if it moves the `updated_at` time of an issue or pull request. This was recorded on 2026-12-08 against a scratch repository, in [P11: Change probe polls the selected project and reloads Source control](https://github.com/seanrobertwright/Quay-2/pull/1279):

| Action | Moves `updated_at` | Seen by the change probe |
| --- | --- | --- |
| Push to a pull request's branch | Yes, at once | Yes |
| Submit a review | Yes, but it became visible 6 to 9 s later | Yes, on the check after that |
| Add or remove a blocker | No, on either issue | No |
| Add or remove a sub-issue | No, on parent or child | No |

So a `Blocked by` tag doesn't change by itself when someone adds or removes a blocker on GitHub.
