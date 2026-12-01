// The Group chats section of the Agents panel: the selected folder's rooms, the live one on top and
// then the records newest first, and the rooms that couldn't be read. Worked out from what the room
// manager reports; nothing here decides anything about a room.
import { formatRelative } from "../../lib/dates.ts";
import { isSamePath } from "../../utils/paths.ts";
import { cardTitle } from "./phaseCards.ts";
import { waitingWords } from "./roomAttention.ts";
import { isLive } from "./roomFolders.ts";
import type { Room } from "./roomTypes.ts";
import { formatUsd } from "./spendView.ts";

/** How many rows show before the section scrolls. */
export const GROUP_CHAT_ROWS_SHOWN = 5;

/** The most rooms of a folder the section lists, newest first, as Session history does for sessions. */
export const ROOMS_LOADED = 100;

/** A room in Quay's storage folder that couldn't be read, as the room manager reports it. */
export interface UnreadableRoom {
  id: string;
  /** The room's own folder in Quay's storage folder, which Open folder opens. */
  folder: string;
  /** The folder the room belonged to, when its state file still says; null when it can't. */
  projectFolder: string | null;
  /** Why it couldn't be read. */
  reason: string;
}

/**
 * How a row marks its status: a thinking orb while the room is Running, the haloed amber dot while
 * it waits on the operator, a muted dot while it is paused by the operator or stopping, and nothing
 * once it has ended, when its status word is muted.
 */
export type RowMark = "orb" | "waiting" | "muted" | "none";

export type GroupChatRow =
  | {
      kind: "room";
      key: string;
      roomId: string;
      /** The problem statement on one line. */
      problem: string;
      status: string;
      mark: RowMark;
      /** When the room started, relative to now. */
      started: string;
      spend: string;
    }
  | { kind: "unreadable"; key: string; roomId: string; folder: string; status: "Couldn't be read"; reason: string };

/** What a row says of `room`'s status, and how it marks it. */
function statusOf(room: Room): { status: string; mark: RowMark } {
  if (room.stopping) return { status: "Stopping…", mark: "muted" };
  if (room.waiting) return { status: waitingWords(room.waiting.reason), mark: "waiting" };
  switch (room.status) {
    case "running":
      return { status: whereItIs(room), mark: "orb" };
    case "paused":
      return { status: "Paused by you", mark: "muted" };
    case "atTheGate":
      return { status: "At the gate", mark: "waiting" };
    case "discarded":
      return { status: "Discarded", mark: "none" };
    case "stopped":
      return { status: "Stopped", mark: "none" };
  }
}

/** Where a running room is: "Proposals", or "Round 2 of 3 · Review". */
function whereItIs(room: Room): string {
  if (room.phase === "synthesis" || room.phase === "review") {
    return cardTitle(room.phase, room.round).replace(/^Round (\d+)/, `Round $1 of ${room.setup.roundCap}`);
  }
  return cardTitle(room.phase, 0);
}

/** What `room` has spent: its priced seats' dollars, and its unpriced seats' tokens beside them. */
function spendOf(room: Room): string {
  const seats = [...room.seats, room.synthesizer];
  const dollars = formatUsd(seats.reduce((sum, seat) => sum + (seat.spend.costUsd ?? 0), 0));
  const unpriced = seats
    .filter((seat) => seat.spend.costUsd === null)
    .reduce((sum, seat) => sum + seat.spend.inputTokens + seat.spend.outputTokens, 0);
  return unpriced > 0 ? `${dollars} · ${unpriced.toLocaleString("en-US")} tokens unpriced` : dollars;
}

/**
 * The Group chats rows of `folder`, as of `now`: its live room on top, then its other rooms newest
 * first, at most `ROOMS_LOADED` of them, then the rooms that couldn't be read whose folder is
 * `folder` or unknown.
 */
export function groupChatRows(
  rooms: Iterable<Room>,
  unreadable: readonly UnreadableRoom[],
  folder: string,
  now: number,
): GroupChatRow[] {
  const mine = [...rooms]
    .filter((room) => isSamePath(room.folder, folder))
    .sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || b.createdAtMs - a.createdAtMs)
    .slice(0, ROOMS_LOADED);
  const rows: GroupChatRow[] = mine.map((room) => ({
    kind: "room",
    key: `room:${room.id}`,
    roomId: room.id,
    problem: room.setup.problem.replace(/\s+/g, " ").trim(),
    ...statusOf(room),
    started: formatRelative(room.createdAtMs, now),
    spend: spendOf(room),
  }));
  for (const room of unreadable) {
    if (room.projectFolder !== null && !isSamePath(room.projectFolder, folder)) continue;
    rows.push({ kind: "unreadable", key: `unreadable:${room.id}`, roomId: room.id, folder: room.folder, status: "Couldn't be read", reason: room.reason });
  }
  return rows;
}

/** A room tab's label: "Group chat", and for a record its status after it, such as "Group chat · Stopped". */
export function roomTabLabel(room: Room): string {
  if (isLive(room)) return "Group chat";
  return `Group chat · ${statusOf({ ...room, stopping: false, waiting: null }).status}`;
}
