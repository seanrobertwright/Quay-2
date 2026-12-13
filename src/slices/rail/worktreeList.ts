// A project's Worktrees list in the Projects panel: when it is collapsed, which terminals it holds,
// and what the project's terminal count says. Pure functions, so the panel only draws them.
import { isSamePath } from "../../utils/paths.ts";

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
