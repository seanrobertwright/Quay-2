import type { GitWorktree } from "../git/types.ts";
import { secondaryWorktrees } from "../shell/terminalStatus.ts";

/**
 * The folders removing the project at `projectPath` removes from Quay: the project and each of its
 * worktrees other than the main one. Its confirmation names the live Group chats in these, and its
 * removal stops them.
 */
export function projectFolders(projectPath: string, worktrees: readonly GitWorktree[]): string[] {
  return [projectPath, ...secondaryWorktrees(projectPath, worktrees).map((wt) => wt.path)];
}

export interface ProjectRemovalSteps<T> {
  /** Stops the live Group chats of the project and its worktrees, and resolves once each shows Stopped or a bounded wait ends. */
  stopRooms: () => Promise<unknown>;
  /** Saves the removal, resolving to what it saved. */
  save: () => Promise<T>;
}

/**
 * Removes a project from Quay, stopping its live Group chats first. When they can't be stopped, the
 * removal is not saved. Errors from either step are thrown.
 */
export async function removeProjectSafely<T>(steps: ProjectRemovalSteps<T>): Promise<T> {
  await steps.stopRooms();
  return steps.save();
}
