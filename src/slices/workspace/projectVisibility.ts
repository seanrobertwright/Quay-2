// Every rule about hidden projects (P21). A hidden project stays in Quay, with its views and its
// place in the project order, but out of the Projects panel until the operator shows it again.
// Only the orphan check and the order code see every project; everything else takes
// `visibleProjects`, so no part of Quay drops hidden projects in its own way.
import { isSamePath, isSubpathOf, normalizePath } from "../../utils/paths.ts";
import type { TerminalInfo } from "../terminal/types.ts";
import type { GitWorktree } from "../git/types.ts";
import { isUsable, projectFolders } from "./projectFolder.ts";
import type { Project } from "./types.ts";

/** What the hidden-project rules need from a project: its folder, whether it is hidden, and the worktree folders saved when it was hidden. */
export type ListedProject = Pick<Project, "path" | "hidden" | "hidden_worktrees">;

/** Whether `project` is hidden. A project from an older backend has no flag, and is visible. */
export function isHidden(project: Pick<Project, "hidden">): boolean {
  return project.hidden === true;
}

/** The projects the Projects panel shows, in the project order. */
export function visibleProjects<P extends Pick<Project, "hidden">>(projects: readonly P[]): P[] {
  return projects.filter((p) => !isHidden(p));
}

/** The hidden projects, in the project order. */
export function hiddenProjects<P extends Pick<Project, "hidden">>(projects: readonly P[]): P[] {
  return projects.filter(isHidden);
}

/**
 * The full project order for `visibleOrder`, a new order of the visible projects: each hidden
 * project kept directly after the visible project it followed, and those before the first visible
 * project kept at the top. A hidden project whose anchor is hidden too follows that anchor, so a
 * run of hidden projects moves together. Names every project once, for `reorder_projects`. Null
 * when `visibleOrder` is not exactly the visible projects' paths.
 */
export function anchoredOrder(projects: readonly ListedProject[], visibleOrder: readonly string[]): string[] | null {
  const visible = visibleProjects(projects).map((p) => p.path);
  if (visibleOrder.length !== visible.length || new Set(visibleOrder).size !== visibleOrder.length) return null;
  if (!visibleOrder.every((path) => visible.includes(path))) return null;

  const top: string[] = [];
  const following = new Map<string, string[]>();
  let anchor: string | null = null;
  for (const p of projects) {
    if (!isHidden(p)) {
      anchor = p.path;
      following.set(anchor, []);
    } else if (anchor === null) {
      top.push(p.path);
    } else {
      following.get(anchor)?.push(p.path);
    }
  }
  return [...top, ...visibleOrder.flatMap((path) => [path, ...(following.get(path) ?? [])])];
}

/**
 * Whether `folder` belongs to a hidden project. A project's folders are its own and its worktrees'
 * (see `projectFolders`), with `projectWorktrees` keyed by project path; a hidden project's are also
 * the worktrees saved when it was hidden, since Quay lists none while it is. Of every project's folders,
 * the deepest that is `folder` or holds it decides, so a visible project registered inside a hidden
 * one keeps its own folder.
 */
export function inHiddenProject(
  folder: string,
  projects: readonly ListedProject[],
  projectWorktrees: Readonly<Record<string, readonly GitWorktree[]>>,
): boolean {
  let owner: { project: ListedProject; depth: number } | null = null;
  for (const project of projects) {
    const saved = isHidden(project) ? (project.hidden_worktrees ?? []) : [];
    for (const f of [...projectFolders(project.path, projectWorktrees[project.path] ?? []), ...saved]) {
      if (!isSubpathOf(folder, f)) continue;
      const depth = normalizePath(f).length;
      // Two projects can claim one folder, as when a hidden repo's worktree is also a project of its
      // own; the visible claim wins, so hiding never takes a shown project's terminals away.
      if (owner === null || depth > owner.depth || (depth === owner.depth && !isHidden(project))) owner = { project, depth };
    }
  }
  return owner !== null && isHidden(owner.project);
}

/** Whether the project at `path` is first, and last, among the visible projects. */
export function visibleEnds(projects: readonly ListedProject[], path: string): { first: boolean; last: boolean } {
  const visible = visibleProjects(projects);
  return { first: visible[0]?.path === path, last: visible[visible.length - 1]?.path === path };
}

/** The backend event that says the project list changed, for example when work starting in a
 * hidden project showed it again. The Rust side defines the same name as `PROJECT_LIST_CHANGED_EVENT`. */
export const PROJECT_LIST_CHANGED_EVENT = "project-list-changed";

/** Why the stage is empty when there are projects but none can be opened. */
export const NO_USABLE_PROJECT =
  "None of your projects can be opened: each one's folder is missing, can't be read, or has an invalid path. Remove them from the Projects panel, or reconnect the drive they are on.";

/** Why the stage is empty when every project is hidden. */
export const EVERY_PROJECT_HIDDEN = "Every project is hidden. Show one from the bottom of the Projects panel, or add a project.";

/**
 * The project the stage opens when it must pick one, after the selected project is hidden or
 * removed: the first visible project whose folder can be used. With none, `path` is "" and
 * `reason` says why, unless there are no projects at all.
 */
export function projectToOpen(projects: readonly Project[]): { path: string; reason: string | null } {
  const visible = visibleProjects(projects);
  const first = visible.find(isUsable);
  if (first) return { path: first.path, reason: null };
  if (projects.length === 0) return { path: "", reason: null };
  return { path: "", reason: visible.length === 0 ? EVERY_PROJECT_HIDDEN : NO_USABLE_PROJECT };
}

/**
 * What the empty stage says now, given the `reason` it was left empty with. Showing a project, by
 * **Show** or by work starting in it, doesn't open it, so the reason is worked out again from the
 * projects as they are: it changes once any project is visible, and goes once a visible project's
 * folder can be used.
 */
export function emptyStageReason(reason: string | null, projects: readonly Project[]): string | null {
  return reason === null ? null : projectToOpen(projects).reason;
}

/**
 * The project the stage opens at launch: the saved active project when it is visible and its
 * folder can be used, otherwise `projectToOpen`. A saved path the list doesn't hold, such as a
 * worktree, opens as it is, unless it sits inside a hidden project.
 */
export function launchProject(projects: readonly Project[], saved: string | null): { path: string; reason: string | null } {
  if (saved) {
    const savedProject = projects.find((p) => isSamePath(p.path, saved));
    const inHidden = hiddenProjects(projects).some((p) => isSubpathOf(saved, p.path));
    if (!inHidden && (!savedProject || isUsable(savedProject))) return { path: saved, reason: null };
  }
  return projectToOpen(projects);
}

/** What runs in a project's folders: running terminals and live rooms (Running, Paused or At the gate). */
export interface RunningWork {
  terminals: number;
  rooms: number;
}

/** How many of `terminals` run in one of `folders` or inside one. A dormant or exited terminal shows as exited, and does not run. */
export function runningTerminalsIn(folders: readonly string[], terminals: readonly Pick<TerminalInfo, "project_path" | "claude_status">[]): number {
  return terminals.filter((t) => t.claude_status !== "exited" && folders.some((f) => isSubpathOf(t.project_path, f))).length;
}

/** What runs, in words, as the reason Hide project is off: "2 running terminals, 1 live Group chat". Empty when nothing runs. */
export function runningWorkWords({ terminals, rooms }: RunningWork): string {
  const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  return [terminals > 0 ? counted(terminals, "running terminal") : "", rooms > 0 ? counted(rooms, "live Group chat") : ""]
    .filter(Boolean)
    .join(", ");
}
