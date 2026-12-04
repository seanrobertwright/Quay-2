// Rooms and folders: a room belongs to the folder that was selected when it was created, a project
// or a worktree of one. These work out, from the rooms the room manager reports, what the shell says
// of a folder's rooms. The room manager alone decides what happens to a room.
import { isSamePath, isSubpathOf } from "../../utils/paths.ts";
import { listed } from "./roomLabels.ts";
import type { Room } from "./roomTypes.ts";

/** The notice for closing the tab of a Running room. */
export const STILL_RUNNING = "Still running. Reopen it from the Agents panel.";

/**
 * How many characters of its problem name a room, in its tab and in a removal's confirmation. The
 * room manager's refusal of a second room in a folder names the live room by as many.
 */
const NAME_CHARS = 80;

/** Whether `room` is live: Running, Paused or At the gate. */
export function isLive(room: Room): boolean {
  return room.status === "running" || room.status === "paused" || room.status === "atTheGate";
}

/** The notice for closing the tab of `room`: one for a Running room that isn't stopping, none otherwise. */
export function closeNotice(room: Room | undefined): string | null {
  return room && room.status === "running" && !room.stopping ? STILL_RUNNING : null;
}

/**
 * The folders the Projects panel shows for the project at `projectFolder`: the project and its
 * worktrees. Null when the panel shows no such project or hasn't listed its worktrees yet, so no
 * worktree of it can be said to be removed.
 */
export type ShownFolders = (projectFolder: string) => readonly string[] | null;

/** Knows of no project, so no room is a removed worktree's. */
export const NO_SHOWN_FOLDERS: ShownFolders = () => null;

/**
 * The worktree folder of `room` when the room is listed under `folder` because that worktree was
 * removed: the room has ended, as removing its worktree stops it, `folder` is the project the room
 * recorded, and the Projects panel lists that project's folders without the room's own. Null for
 * any other room, and for a room whose folder is `folder`. A live room is never a removed
 * worktree's, so one started in a worktree the panel hasn't listed yet isn't taken for one.
 */
export function removedWorktreeOf(room: Room, folder: string, shownFolders: ShownFolders): string | null {
  if (isLive(room) || room.projectFolder === null || isSamePath(room.folder, folder) || !isSamePath(room.projectFolder, folder)) return null;
  const shown = shownFolders(room.projectFolder);
  if (shown === null || shown.some((path) => isSamePath(path, room.folder))) return null;
  return room.folder;
}

/** Whether `room` is listed under `folder`: its own folder is `folder`, or it is a removed worktree's room of the project `folder`. */
export function isListedUnder(room: Room, folder: string, shownFolders: ShownFolders): boolean {
  return isSamePath(room.folder, folder) || removedWorktreeOf(room, folder, shownFolders) !== null;
}

/** The live rooms whose folder is one of `folders` or sits inside one, in the order of `rooms`. */
export function liveRoomsIn(rooms: Iterable<Room>, folders: readonly string[]): Room[] {
  return [...rooms].filter((room) => isLive(room) && folders.some((folder) => isSubpathOf(room.folder, folder)));
}

/** A room's name in its tab and in a confirmation: the start of its problem, on one line. */
export function roomName(room: Room): string {
  const problem = room.setup.problem.replace(/\s+/g, " ").trim();
  return problem.length > NAME_CHARS ? `${problem.slice(0, NAME_CHARS)}…` : problem;
}

/** What a removal's confirmation adds about the live rooms it stops: a sentence naming each, or nothing. */
export function removalWords(rooms: readonly Room[]): string {
  if (rooms.length === 0) return "";
  const names = rooms.map((room) => `"${roomName(room)}"`);
  return ` Its live Group chat${rooms.length === 1 ? "" : "s"} ${listed(names)} will be stopped.`;
}
