# Git Worktrees Management

Running multiple autonomous AI coding agents in the same working directory creates write collisions, dirty git indexes, and accidental merge conflicts.

**Quay 2** solves this by integrating native **Git Worktree** management directly into your workspace workflow.

---

## Why Git Worktrees for AI Agents?

```text
E:\Projects\Quay2\                <-- Main Repository (master branch)
├── .git/
├── src/
└── .worktrees\
    ├── feat-auth\                <-- Isolated Worktree (Branch: feat/auth)
    │   └── (clean working tree)
    └── fix-conpty\               <-- Isolated Worktree (Branch: fix/conpty)
        └── (clean working tree)
```

Quay 2 creates each worktree in a `.worktrees` folder inside the project, in a folder named after the branch.

By assigning each autonomous agent to its own dedicated worktree:
- **Zero Collision Risk**: Multiple agents edit, compile, test, and commit concurrently without clobbering each other's unstaged files.
- **Instant Branch Switching**: No waiting for `git checkout` or `git stash` to clean your directory.
- **Shared Git History**: All worktrees share the same underlying `.git` object store, saving disk space and eliminating redundant fetches.

---

## 1-Click Worktree Creation (`Ctrl+Shift+B W`)

Pressing `Ctrl+Shift+B W` opens the **New Git Worktree** dialog for the active project. The dialog's footer shows the project folder it will use.

1. **Branch Name**: Enter a branch name (e.g. `feat/oauth2`), or click a prefix button (`+feat/issue-`, `+fix/issue-`, `+wayfinder/issue-`) to start one. The label beside the field shows the folder the worktree will get, `.worktrees/<branch>`, with each `/` or `\` in the branch name replaced by `-`. For example, `feat/oauth2` goes in `.worktrees/feat-oauth2`.
2. **Create as new branch**: Checked by default. Quay creates the branch from the base branch in the **from** field, which defaults to `main`. Uncheck it to check out an existing branch instead.
3. **Launch Claude Code terminal immediately**: Checked by default. Quay opens a Claude Code terminal inside the new worktree as soon as it is created.
4. Click **Create Worktree**.

Quay always creates the worktree from the project's root repository. Pressing `Ctrl+Shift+B W` while a worktree is selected adds another worktree of the project, never one nested inside the selected worktree.

---

## Collapsible Projects Panel Hierarchy

To preserve vertical real estate in the **Projects** panel when managing repositories with dozens of worktrees:

- Secondary worktrees under each project start **collapsed**, unless one of them holds a terminal. A list with a terminal in one of its worktrees starts open, and a list you haven't touched opens when a terminal starts in one, so a new session's row is in sight.
- Click the chevron next to **`Worktrees (N)`** to expand or collapse the worktree list. Once you have clicked it, the list stays as you left it until Quay restarts, whatever its worktrees hold.
- The number beside a project's name counts its terminals, including those in its worktrees. Point at it to see how many are in worktrees.
- **Smart Focus Dot**: If your active terminal belongs to a worktree that is currently collapsed, Quay 2 displays a distinct blue dot on the worktree header, alerting you that the active session lives inside.
- 1-click **New Terminal in Worktree (`+`)** and **Remove Worktree (trash icon)** buttons appear when hovering over any worktree row.
- **Safe removal**: before closing any terminal, Quay checks the worktree for modified or untracked files. If it finds any, Quay shows the refusal `git worktree remove` would give, with the changed files, and leaves the worktree and its terminals untouched. If removal fails for another reason, Quay shows git's error in the same dialog. **Remove anyway** closes the worktree's terminals and runs `git worktree remove --force`, which discards those changes.
- **The branch is kept**: removing a worktree removes its folder, as `git worktree remove` does, and keeps its branch with every commit on it. The question Quay asks before removal says `Its branch is kept.`, unless the worktree's HEAD is detached and it has no branch.
