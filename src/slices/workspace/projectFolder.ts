import { isSamePath } from "../../utils/paths.ts";
import type { GitWorktree } from "../git/types.ts";
import type { FolderState, Project } from "./types.ts";

/** What the project list says beside a project in each folder state: null for a folder that can be used. */
const FOLDER_MARKS: Record<FolderState, string | null> = {
  ok: null,
  missing: "Folder not found",
  invalid: "Invalid path",
};

/** What the project list says beside a project whose folder can't be used, or null when it can. A project with no state counts as usable. */
export function folderMark(project: Project): string | null {
  return project.folder_state ? FOLDER_MARKS[project.folder_state] : null;
}

/** Whether `project`'s folder could be used when the projects were last listed. A project with no state counts as usable. */
export function isUsable(project: Project): boolean {
  return folderMark(project) === null;
}

/**
 * The worktrees of the project at `projectPath` that are listed under it as worktrees: not the main
 * one, and not the project's own folder. A project registered from a linked worktree lists that
 * folder in its own worktree list, and its terminals already belong to the project itself.
 */
export function secondaryWorktrees(projectPath: string, worktrees: readonly GitWorktree[]): GitWorktree[] {
  return worktrees.filter((wt) => !wt.is_main && !isSamePath(wt.path, projectPath));
}

/**
 * The folders that belong to the project at `projectPath`: its own and each of its worktrees other
 * than the main one. Removing the project removes these from Quay and stops their live Group chats,
 * and hiding it takes the terminals in them out of the palette and the status list.
 */
export function projectFolders(projectPath: string, worktrees: readonly GitWorktree[]): string[] {
  return [projectPath, ...secondaryWorktrees(projectPath, worktrees).map((wt) => wt.path)];
}
