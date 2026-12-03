import type { GitWorktree } from "../git/types.ts";
import { askToConfirm } from "../overlay/confirmPrompt.tsx";
import { secondaryWorktrees } from "../shell/terminalStatus.ts";

/**
 * The folders removing the project at `projectPath` removes from Quay: the project and each of its
 * worktrees other than the main one. Its confirmation names the live Group chats in these, and its
 * removal stops them.
 */
export function projectFolders(projectPath: string, worktrees: readonly GitWorktree[]): string[] {
  return [projectPath, ...secondaryWorktrees(projectPath, worktrees).map((wt) => wt.path)];
}

/**
 * Asks the operator before the project `name` is removed, from the Projects panel or the notice for
 * a project the stage would not open. `note` names the live Group chats the removal stops. Resolves
 * to true only when the operator confirms.
 */
export function confirmProjectRemoval(name: string, note: string): Promise<boolean> {
  return askToConfirm({
    question: `Remove project "${name}"? Any active terminals in this project will be closed.${note}`,
    confirmLabel: "Remove project",
    destructive: true,
  });
}

/** What the operator is told when the project `name` could not be removed. */
export function projectRemovalFailure(name: string): string {
  return `Couldn't remove ${name}. It and its terminals are as they were.`;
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
