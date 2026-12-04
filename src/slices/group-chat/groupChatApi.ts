// The room commands the Group chat tab sends, and the stream of room changes it draws from.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { formatDateStamp } from "../../lib/dates.ts";
import { parseRoom, parseWindowsSandboxMode, type Room, type UnreadableRoom, type WindowsSandboxMode } from "./roomTypes.ts";
import { SEAT_CLI_IDS, type SeatCli } from "./seatClis.ts";
import type { SetupPayload } from "./setupForm.ts";

/** The event each room change arrives on, with the room whole. */
export const ROOM_CHANGED_EVENT = "group-chat-room-changed";

/** Creates a room for `folder` from `setup` and starts it. The room manager parses every value against its range. */
export async function startRoom(folder: string, projectFolder: string | null, setup: SetupPayload): Promise<Room> {
  return parseRoom(await invoke("group_chat_start", { folder, projectFolder, setup }));
}

/** The longest reason a CLI is off that the dialog shows; a longer one is cut. */
const MAX_OFF_REASON_CHARS = 120;

/** The seat CLIs as the New Group chat dialog offers them for `folder`. */
export interface SeatCliStates {
  /** The CLIs whose program Quay finds on its PATH. */
  installed: ReadonlySet<SeatCli>;
  /** The CLIs that can't run a seat in `folder`, each with the reason the dialog shows beside it. */
  offReasons: ReadonlyMap<SeatCli, string>;
}

/** The seat CLIs whose program Quay finds on its PATH, and those that can't run a seat in `folder` and why. */
export async function seatCliStates(folder: string): Promise<SeatCliStates> {
  const listed = await invoke<unknown>("group_chat_seat_clis", { folder });
  const installed = new Set<SeatCli>();
  const offReasons = new Map<SeatCli, string>();
  if (!Array.isArray(listed)) return { installed, offReasons };
  for (const cli of listed) {
    const id = (SEAT_CLI_IDS as readonly unknown[]).find((known) => known === (cli as { id?: unknown })?.id) as SeatCli | undefined;
    if (!id) continue;
    if ((cli as { installed?: unknown }).installed === true) installed.add(id);
    const reason = (cli as { offReason?: unknown }).offReason;
    if (typeof reason === "string" && reason.trim()) offReasons.set(id, reason.trim().slice(0, MAX_OFF_REASON_CHARS));
  }
  return { installed, offReasons };
}

/** The Windows sandbox mode a room started now would run its Codex seats under, from the operator's Codex configuration; null for none. */
export async function codexWindowsSandbox(): Promise<WindowsSandboxMode | null> {
  return parseWindowsSandboxMode(await invoke("group_chat_codex_windows_sandbox"));
}

/** Every live room, and each folder's newest room records, oldest first: the room manager caps the records it sends. */
export async function listRooms(): Promise<Room[]> {
  const rooms = await invoke<unknown>("group_chat_rooms");
  return Array.isArray(rooms) ? rooms.map(parseRoom) : [];
}

/** Calls `onRoom` with each room as it changes, until the returned function is called. A change that doesn't parse goes to `onError`. */
export function followRooms(onRoom: (room: Room) => void, onError: (error: unknown) => void): () => void {
  let stopped = false;
  let stop: (() => void) | null = null;
  void listen<unknown>(ROOM_CHANGED_EVENT, ({ payload }) => {
    if (stopped) return;
    try {
      onRoom(parseRoom(payload));
    } catch (error) {
      onError(error);
    }
  }).then((unlisten) => {
    if (stopped) unlisten();
    else stop = unlisten;
  }, onError);
  return () => {
    stopped = true;
    stop?.();
  };
}

/** Discards the room `roomId` at its gate. The room manager reports the room as it changes. */
export async function discardRoom(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_discard", { roomId }));
}

/** Pauses the running room `roomId`: running turns finish and no new turn starts until Resume. */
export async function pauseRoom(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_pause", { roomId }));
}

/** Resumes the room `roomId`, which the operator paused. */
export async function resumeRoom(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_resume", { roomId }));
}

/** Whether the room manager finds room `roomId`'s folder there now. */
export async function folderFound(roomId: string): Promise<boolean> {
  const found = await invoke<unknown>("group_chat_folder_found", { roomId });
  if (typeof found !== "boolean") throw new Error("The room manager's answer about the room's folder wasn't a yes or no.");
  return found;
}

/** Stops the room `roomId`: running turns are killed and their partial replies thrown away. The room reports Stopped once its process trees have gone. */
export async function stopRoom(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_stop", { roomId }));
}

/** Sends `text` to the whole room `roomId`, for every prompt of its next phase. */
export async function interject(roomId: string, text: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_interject", { roomId, text }));
}

/** Sets the budget of the room `roomId` in dollars, or clears it to No budget when `budgetUsd` is null. The room manager checks its range. */
export async function setBudget(roomId: string, budgetUsd: number | null): Promise<Room> {
  return parseRoom(await invoke("group_chat_set_budget", { roomId, budget: budgetUsd }));
}

/** Raises the budget of the room `roomId` by 50%, as its budget pause offers. */
export async function raiseBudget(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_raise_budget", { roomId }));
}

/** Takes the room `roomId`, paused at its budget, to a No-consensus gate through one closing Synthesizer turn. */
export async function goToGateNow(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_go_to_gate_now", { roomId }));
}

/** The live room of `folder`, or null when it has none. */
export async function liveRoomIn(folder: string): Promise<Room | null> {
  const room = await invoke<unknown>("group_chat_live_room", { folder });
  return room == null ? null : parseRoom(room);
}

/**
 * Stops every live room in `folders` or inside one, because they are being removed, and resolves
 * once each shows Stopped, or after a bounded wait. Each room's record is kept.
 */
export async function stopRoomsIn(folders: readonly string[]): Promise<void> {
  await invoke("group_chat_stop_rooms_in", { folders });
}

/** What a room export makes: the room's plan, or its whole transcript. */
export type ExportKind = "plan" | "transcript";

/**
 * Exports the room `roomId`'s plan or transcript as Markdown. The room manager opens the save
 * dialog and writes the file the operator confirms, suggesting a name that starts with the
 * operator's local day. Resolves to the file's path and the room as it now is, or null when the
 * operator cancelled the dialog.
 */
export async function exportRoom(roomId: string, kind: ExportKind): Promise<{ path: string; room: Room } | null> {
  const saved = await invoke<unknown>("group_chat_export", { roomId, kind, localDay: formatDateStamp(Date.now()) });
  if (saved == null) return null;
  const { path, room } = saved as { path?: unknown; room?: unknown };
  if (typeof path !== "string") throw new Error("The export didn't say where it saved the file.");
  return { path, room: parseRoom(room) };
}

/** The event a room's removal arrives on, by Delete record or a prune, with the room's id. */
export const ROOM_REMOVED_EVENT = "group-chat-room-removed";

/**
 * Deletes the record of the room `roomId`, or a room that couldn't be read: the room manager
 * removes its folder in Quay's storage folder, and refuses a live room. Ask the operator first.
 */
export async function deleteRoomRecord(roomId: string): Promise<void> {
  await invoke("group_chat_delete_room_record", { roomId });
}

/** The rooms Quay found in its storage folder but couldn't read. A value that isn't one is left out. */
export async function unreadableRooms(): Promise<UnreadableRoom[]> {
  const listed = await invoke<unknown>("group_chat_unreadable_rooms");
  if (!Array.isArray(listed)) return [];
  return listed.flatMap((value): UnreadableRoom[] => {
    const { id, folder, projectFolder, reason } = (value ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || typeof folder !== "string" || typeof reason !== "string") return [];
    return [{ id, folder, reason, projectFolder: typeof projectFolder === "string" ? projectFolder : null }];
  });
}

/** Calls `onRemoved` with the id of each room the room manager removes, until the returned function is called. */
export function followRemovedRooms(onRemoved: (roomId: string) => void, onError: (error: unknown) => void): () => void {
  let stopped = false;
  let stop: (() => void) | null = null;
  void listen<unknown>(ROOM_REMOVED_EVENT, ({ payload }) => {
    if (stopped) return;
    if (typeof payload === "string") onRemoved(payload);
    else onError(new Error("A removed Group chat room came without its id."));
  }).then((unlisten) => {
    if (stopped) unlisten();
    else stop = unlisten;
  }, onError);
  return () => {
    stopped = true;
    stop?.();
  };
}

/** What the operator can pick at a No-consensus gate: the leading draft, or competing option `number`. */
export type PlanChoice = { kind: "leadingDraft" } | { kind: "option"; number: number };

/** Picks, at the No-consensus gate of the room `roomId`, the plan the gate's actions apply to. */
export async function choosePlan(roomId: string, choice: PlanChoice): Promise<Room> {
  return parseRoom(await invoke("group_chat_choose_plan", { roomId, choice }));
}

/** Keeps `text` as the operator's unfinished edit of the plan of the room `roomId`. The plan itself is untouched. */
export async function savePlanEdit(roomId: string, text: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_save_plan_edit", { roomId, text }));
}

/** Throws away the unfinished edit of the plan of the room `roomId`. */
export async function throwAwayPlanEdit(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_throw_away_plan_edit", { roomId }));
}

/** Sends the edit of the plan of the room `roomId` straight into a Review, for one extra round. */
export async function sendToReview(roomId: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_send_to_review", { roomId }));
}

/** Another round for the room `roomId`: `text`, the answer to "What should change?", becomes an interjection. */
export async function anotherRound(roomId: string, text: string): Promise<Room> {
  return parseRoom(await invoke("group_chat_another_round", { roomId, text }));
}

/**
 * Save plan: the room manager opens the save dialog, suggesting a name that starts with the
 * operator's local day, writes the plan the operator confirms, and ends the room as Plan saved. Resolves to the file's path and the room, or null when the operator
 * cancelled the dialog, and the room stays at its gate.
 */
export async function savePlan(roomId: string): Promise<{ path: string; room: Room } | null> {
  const saved = await invoke<unknown>("group_chat_save_plan", { roomId, localDay: formatDateStamp(Date.now()) });
  if (saved == null) return null;
  const { path, room } = saved as { path?: unknown; room?: unknown };
  if (typeof path !== "string") throw new Error("Save plan didn't say where it saved the file.");
  return { path, room: parseRoom(room) };
}
