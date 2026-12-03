import type { FolderState, Project } from "./types.ts";
import { isSamePath } from "../../utils/paths.ts";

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

/** Why the stage is empty at launch when there are projects but none can be opened. */
export const NO_USABLE_PROJECT =
  "None of your projects can be opened: each one's folder is missing, can't be read, or has an invalid path. Remove them from the Projects panel, or reconnect the drive they are on.";

/**
 * The project the stage opens at launch: the saved active project when its folder can be used,
 * otherwise the first project whose folder can. With none, `path` is "" and `reason` says why,
 * unless there are no projects at all. A saved path the list doesn't hold opens as it is.
 */
export function launchProject(projects: readonly Project[], saved: string | null): { path: string; reason: string | null } {
  const savedProject = saved ? projects.find((p) => isSamePath(p.path, saved)) : undefined;
  if (saved && (!savedProject || isUsable(savedProject))) return { path: saved, reason: null };
  const first = projects.find(isUsable);
  if (first) return { path: first.path, reason: null };
  return { path: "", reason: projects.length > 0 ? NO_USABLE_PROJECT : null };
}
