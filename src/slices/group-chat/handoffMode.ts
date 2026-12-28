// The permission mode a handoff terminal starts in, remembered for each project: a project whose
// last handoff used Skip starts its next one on Skip, and any other starts on Interactive Approvals.
// Only the projects on Skip are stored, in the WebView's `localStorage`, so per machine.
import { normalizePath } from "../../utils/paths.ts";
import { parseStoredList } from "../../utils/storedList.ts";
import type { PrefsStorage } from "../companion/companionPrefs.ts";
import type { PermissionMode } from "../terminal/types.ts";
import type { Room } from "./roomTypes.ts";

export const HANDOFF_SKIP_KEY = "quay_group_chat_handoff_skip";

/** The most projects kept on Skip. The one longest without a Skip handoff is dropped first, back to Interactive Approvals. */
export const MAX_SKIP_PROJECTS = 100;

/** The project a room belongs to, which every worktree of it shares, or else the room's own folder. */
const projectOf = (room: Pick<Room, "folder" | "projectFolder">): string => normalizePath(room.projectFolder ?? room.folder);

/** The projects on Skip, the latest last. What isn't a path in the stored list is dropped. */
const skipProjects = (storage: PrefsStorage): string[] =>
  parseStoredList(storage.getItem(HANDOFF_SKIP_KEY), (item): item is string => typeof item === "string");

const listeners = new Set<() => void>();

/** Calls `listener` whenever a handoff records its mode, so a picker open in another room's tab can leave Skip. Returns the way to stop. */
export function onHandoffModeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The mode the last handoff in the room's project used; Interactive Approvals when there is none on record. */
export function rememberedHandoffMode(storage: PrefsStorage, room: Pick<Room, "folder" | "projectFolder">): PermissionMode {
  return skipProjects(storage).includes(projectOf(room)) ? "skip" : "normal";
}

/** Records the mode a handoff in the room's project used. The handoff is done by then, so a failed write is dropped. */
export function rememberHandoffMode(storage: PrefsStorage, room: Pick<Room, "folder" | "projectFolder">, mode: PermissionMode): void {
  const project = projectOf(room);
  const others = skipProjects(storage).filter((path) => path !== project);
  try {
    storage.setItem(HANDOFF_SKIP_KEY, JSON.stringify(mode === "skip" ? [...others, project].slice(-MAX_SKIP_PROJECTS) : others));
  } catch {
    // The next handoff then starts on what was stored before.
  }
  for (const listener of listeners) listener();
}
