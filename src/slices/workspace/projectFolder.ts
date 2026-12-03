import type { Project } from "./types.ts";
import { isSamePath } from "../../utils/paths.ts";

/** Whether `project`'s folder could be used when the projects were last listed. A project with no state counts as usable. */
export function isUsable(project: Project): boolean {
  return project.folder_state !== "missing" && project.folder_state !== "invalid";
}

/** What the project list says beside a project whose folder can't be used, or null when it can. */
export function folderMark(project: Project): string | null {
  if (project.folder_state === "missing") return "Folder not found";
  if (project.folder_state === "invalid") return "Invalid path";
  return null;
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
