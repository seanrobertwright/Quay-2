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
