// The worktree row menu (#509), opened from a worktree's row in the Projects panel. This module only says
// what the menu offers; the Projects panel binds each action to the handler its own buttons already use.
//
// An item that applies but cannot run now is shown disabled, with the reason as its hint.

import type { ContextMenuItem } from "../overlay/ContextMenu.tsx";
import type { GitWorktree } from "../git/types.ts";

/** What a worktree menu item asks for. */
export type WorktreeMenuAction = "newTerminal" | "copyPath" | "copyBranchName" | "openFolder" | "remove";

/** One item of the worktree menu, before its action is bound to a handler. */
export type WorktreeMenuEntry = Omit<ContextMenuItem, "onChoose"> & { action: WorktreeMenuAction };

const DETACHED_HEAD = "Detached HEAD";

/** The branch a worktree has checked out, without git's `refs/heads/` prefix; null when its HEAD is detached. */
export function worktreeBranch(worktree: Pick<GitWorktree, "branch">): string | null {
  if (!worktree.branch) return null;
  return worktree.branch.startsWith("refs/heads/") ? worktree.branch.slice("refs/heads/".length) : worktree.branch;
}

/** What a worktree's Projects panel row shows for it: its branch, or its HEAD's short hash when that is detached. */
export function worktreeRowName(worktree: Pick<GitWorktree, "branch" | "head">): string {
  return worktreeBranch(worktree) ?? worktree.head.slice(0, 7);
}

/**
 * What the Projects panel asks before it removes `worktree`, from its trash button or its row menu.
 * Removal keeps the worktree's branch, so a worktree on a branch is told so; `note` (the live Group
 * chats the removal stops, or empty) follows.
 */
export function worktreeRemovalQuestion(worktree: Pick<GitWorktree, "branch" | "head">, note: string): string {
  const branchKept = worktreeBranch(worktree) === null ? "" : " Its branch is kept.";
  return `Remove worktree "${worktreeRowName(worktree)}"? Any active terminals in this worktree will be closed.${branchKept}${note}`;
}

/** The worktree menu for `worktree`, in order, its groups kept together. */
export function worktreeMenu(worktree: Pick<GitWorktree, "branch">): WorktreeMenuEntry[] {
  const onBranch = worktreeBranch(worktree) !== null;
  return [
    { action: "newTerminal", name: "New terminal here", group: "new", enabled: true },
    { action: "copyPath", name: "Copy path", group: "folder", enabled: true },
    { action: "copyBranchName", name: "Copy branch name", group: "folder", enabled: onBranch, hint: onBranch ? undefined : DETACHED_HEAD },
    { action: "openFolder", name: "Open folder in Explorer", group: "folder", enabled: true },
    { action: "remove", name: "Remove worktree…", group: "remove", enabled: true },
  ];
}

/** The menu's accessible name, which names the worktree by what its row shows. */
export function worktreeMenuLabel(rowName: string): string {
  return `Worktree ${rowName}`;
}
