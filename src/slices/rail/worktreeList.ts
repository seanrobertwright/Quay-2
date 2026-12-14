// A project's Worktrees list in the Projects panel: when it is collapsed, which terminals it holds,
// and what the project's terminal count says. Pure functions, so the panel only draws them.
import { isSamePath, normalizePath } from "../../utils/paths.ts";
import type { GitWorktree } from "../git/types.ts";
import { worktreeRowName } from "./worktreeMenu.ts";

/**
 * Whether a project's Worktrees list is collapsed. The operator's own toggle decides (`choice`:
 * true for collapsed, false for open). Until they toggle it, the list is collapsed only while none
 * of its worktrees holds a terminal, so a terminal's row is not out of sight unless they put it there.
 */
export function worktreesCollapsed(choice: boolean | undefined, terminalsInList: number): boolean {
  return choice ?? terminalsInList === 0;
}

/** The terminals of `terminals` whose folder is one of `worktrees`. */
export function terminalsInWorktrees<T extends { project_path: string }>(
  worktrees: readonly { path: string }[],
  terminals: readonly T[],
): T[] {
  return terminals.filter((terminal) => worktrees.some((worktree) => isSamePath(terminal.project_path, worktree.path)));
}

/** What a project's terminal count says when pointed at: `total` terminals, `inWorktrees` of them in its worktrees. */
export function terminalCountTitle(total: number, inWorktrees: number): string {
  const terminals = `${total} ${total === 1 ? "terminal" : "terminals"}`;
  if (inWorktrees === 0) return terminals;
  return `${terminals}, ${inWorktrees} in ${inWorktrees === 1 ? "a worktree" : "worktrees"}`;
}

/** The folder a project card's Files section lists: its `root`, the `key` its memory is kept by, and its header `name`. */
export interface FilesRoot {
  root: string;
  key: string;
  name: string;
}

/**
 * The folder of the card's selected row: the worktree of `worktrees` that is `activeProject`, or else
 * the project's own folder, which is also where the section falls back to once that worktree is gone.
 */
export function filesRootOf(
  project: { path: string; name: string },
  worktrees: readonly Pick<GitWorktree, "path" | "branch" | "head">[],
  activeProject: string | null | undefined,
): FilesRoot {
  const worktree = worktrees.find((wt) => isSamePath(wt.path, activeProject));
  const root = worktree?.path ?? project.path;
  return { root, key: normalizePath(root), name: worktree ? worktreeRowName(worktree) : project.name };
}
