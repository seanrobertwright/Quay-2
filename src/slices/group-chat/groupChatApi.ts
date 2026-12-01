// The room commands the Group chat tab sends, and the stream of room changes it draws from.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { parseRoom, type Room } from "./roomTypes.ts";
import type { SeatCli } from "./seatClis.ts";

/** The event each room change arrives on, with the room whole. */
export const ROOM_CHANGED_EVENT = "group-chat-room-changed";

/** The New Group chat dialog's default team, before a seat's CLI is changed: two participant seats on Claude. */
export const TEAM: readonly SeatCli[] = ["claude", "claude"];

/** Creates a room for `folder` on `problem`, with one participant seat on each of `clis`, and starts it. */
export async function startRoom(folder: string, problem: string, clis: readonly SeatCli[]): Promise<Room> {
  const participants = clis.map((cli) => ({ cli }));
  return parseRoom(await invoke("group_chat_start", { folder, setup: { problem, participants } }));
}

/** Every open room. */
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
