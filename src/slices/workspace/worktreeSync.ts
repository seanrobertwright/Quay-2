import { isSamePath, isSubpathOf } from "../../utils/paths.ts";
import type { GitWorktree } from "../git/types";
import { visibleProjects } from "./projectVisibility.ts";
import type { Project } from "./types.ts";

/**
 * Checks whether two lists of git worktrees hold identical worktrees in the same order.
 * Compares paths using `isSamePath` so Windows slashes and case variations do not count as changes.
 */
export function areWorktreesEqual(a?: GitWorktree[], b?: GitWorktree[]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  return a.every(
    (item, i) =>
      isSamePath(item.path, b[i].path) &&
      item.branch === b[i].branch &&
      item.head === b[i].head &&
      item.is_main === b[i].is_main &&
      item.is_locked === b[i].is_locked &&
      item.is_bare === b[i].is_bare
  );
}

/**
 * Checks if an open terminal sits inside a project's tree at a subpath that is not yet known
 * as a git worktree, and has not already been checked.
 */
export function shouldRefreshWorktreesForTerminal(
  terminalPath: string,
  projectPath: string,
  knownWorktrees: { path: string }[],
  checkedPaths: Set<string>
): boolean {
  if (!isSubpathOf(terminalPath, projectPath)) return false;
  if (isSamePath(terminalPath, projectPath)) return false;
  if (knownWorktrees.some((wt) => isSamePath(wt.path, terminalPath))) return false;
  if (checkedPaths.has(terminalPath)) return false;
  return true;
}

/**
 * The paths of the projects whose git worktrees Quay lists: every visible project, in project
 * order. A hidden project's worktrees are not listed until it is shown again.
 */
export function projectsToListWorktrees(projects: readonly Pick<Project, "path" | "hidden">[]): string[] {
  return visibleProjects(projects).map((p) => p.path);
}

/**
 * Finds which visible project paths need a worktree refresh based on current terminals, and marks
 * any discovered subpaths as checked in `checkedPaths` to prevent runaway polling loops. A hidden
 * project is skipped, and its terminals' subpaths stay unchecked, so it is refreshed once shown.
 */
export function findProjectsNeedingWorktreeRefresh(
  projects: Pick<Project, "path" | "hidden">[],
  terminals: { project_path: string }[],
  projectWorktrees: Record<string, { path: string }[]>,
  checkedPaths: Set<string>
): string[] {
  const needingRefresh: string[] = [];

  for (const p of visibleProjects(projects)) {
    const knownWts = projectWorktrees[p.path] || [];
    let projectNeedsRefresh = false;

    for (const t of terminals) {
      if (shouldRefreshWorktreesForTerminal(t.project_path, p.path, knownWts, checkedPaths)) {
        projectNeedsRefresh = true;
        checkedPaths.add(t.project_path);
      }
    }

    if (projectNeedsRefresh) {
      needingRefresh.push(p.path);
    }
  }

  return needingRefresh;
}
