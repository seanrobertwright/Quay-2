// The Group chats section of the Agents panel: the selected folder's rooms, the live one on top and
// then the records newest first, and the rooms that couldn't be read. A project's rooms include
// those of its worktrees that were removed. Worked out from what the room manager reports; nothing
// here decides anything about a room.
import { formatRelative } from "../../lib/dates.ts";
import { isSamePath } from "../../utils/paths.ts";
import { cardTitle } from "./phaseCards.ts";
import { waitingWords } from "./roomAttention.ts";
import { STATUS_WORDS } from "./roomLabels.ts";
import { isLive, NO_SHOWN_FOLDERS, removedWorktreeOf, type ShownFolders } from "./roomFolders.ts";
import { unpricedCount, type Room, type UnreadableRoom } from "./roomTypes.ts";
import { formatUsd } from "./spendView.ts";

/** How many rows show before the section scrolls. */
export const GROUP_CHAT_ROWS_SHOWN = 5;

/** The most rooms of a folder the section lists, newest first, as Session history does for sessions. */
export const ROOMS_LOADED = 100;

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
      /** The folder of the removed worktree the room ran in, when it is listed under its project for that; otherwise null. */
      removedWorktree: string | null;
    }
  | {
      kind: "unreadable";
      key: string;
      roomId: string;
      folder: string;
      status: "Couldn't be read";
      reason: string;
      /**
       * "Project unknown" when the room's project folder couldn't be read, so its row shows under
       * every folder; otherwise null.
       */
      project: typeof PROJECT_UNKNOWN | null;
    };

/** What the row of a removed worktree's room says before the worktree's folder. */
export const WORKTREE_REMOVED = "Worktree removed";

/** What the row of a room that couldn't be read says when its project folder is unknown too. */
export const PROJECT_UNKNOWN = "Project unknown";

/** How a row marks a room in each status. */
const MARKS: Record<Room["status"], RowMark> = {
  running: "orb",
  paused: "muted",
  atTheGate: "waiting",
  planSaved: "none",
  discarded: "none",
  stopped: "none",
  handedOff: "none",
};

/** The name of the open terminal with an id, or null once it has closed. */
export type TerminalName = (terminalId: string) => string | null;

const NO_TERMINALS: TerminalName = () => null;

/**
 * What a row says of a Handed off room: "Handed off" and its target, the name of the terminal its
 * plan went to while that terminal is open, "a closed terminal" after, or "work orders".
 */
export function handedOffStatus(room: Room, terminalName: TerminalName): string {
  const target = room.handoff?.target;
  if (!target) return STATUS_WORDS.handedOff;
  if (target.kind === "workOrders") return `${STATUS_WORDS.handedOff} · work orders`;
  return `${STATUS_WORDS.handedOff} · ${terminalName(target.terminalId) ?? "a closed terminal"}`;
}

/** What a row says of `room`'s status, and how it marks it. A running room's row says where it is, a Handed off room's its target. */
function statusOf(room: Room, terminalName: TerminalName = NO_TERMINALS): { status: string; mark: RowMark } {
  if (room.stopping) return { status: "Stopping…", mark: "muted" };
  if (room.waiting) return { status: waitingWords(room.waiting.reason), mark: "waiting" };
  if (room.status === "handedOff") return { status: handedOffStatus(room, terminalName), mark: MARKS.handedOff };
  return { status: room.status === "running" ? whereItIs(room) : STATUS_WORDS[room.status], mark: MARKS[room.status] };
}

/** Where a running room is: "Proposals", or "Round 2 of 3 · Review". */
function whereItIs(room: Room): string {
  if (room.phase === "synthesis" || room.phase === "review") {
    return cardTitle(room.phase, room.round).replace(/^Round (\d+)/, `Round $1 of ${room.setup.roundCap}`);
  }
  return cardTitle(room.phase, 0);
}

/** What `room` has spent: its priced runs' dollars, and its unpriced tokens beside them. */
function spendOf(room: Room): string {
  const seats = [...room.seats, room.synthesizer];
  const dollars = formatUsd(seats.reduce((sum, seat) => sum + (seat.spend.costUsd ?? 0), 0));
  const unpriced = seats.reduce((sum, seat) => sum + unpricedCount(seat.spend), 0);
  return unpriced > 0 ? `${dollars} · ${unpriced.toLocaleString("en-US")} tokens unpriced` : dollars;
}

/**
 * The Group chats rows of `folder`, as of `now`: its live room on top, then its other rooms newest
 * first, at most `ROOMS_LOADED` of them, then the rooms that couldn't be read whose folder is
 * `folder` or unknown, a row whose folder is unknown saying so. When `folder` is a project, its
 * rooms include those of its worktrees that `shownFolders` no longer lists, each row naming the
 * worktree's folder. `terminalName` names the open terminals a Handed off room's row names.
 */
export function groupChatRows(
  rooms: Iterable<Room>,
  unreadable: readonly UnreadableRoom[],
  folder: string,
  now: number,
  terminalName: TerminalName = NO_TERMINALS,
  shownFolders: ShownFolders = NO_SHOWN_FOLDERS,
): GroupChatRow[] {
  // Each project's shown folders are worked out once, not once per room
  const shown = new Map<string, readonly string[] | null>();
  const shownOnce: ShownFolders = (project) => {
    if (!shown.has(project)) shown.set(project, shownFolders(project));
    return shown.get(project) ?? null;
  };
  const mine = [...rooms]
    .flatMap((room) => {
      const removedWorktree = removedWorktreeOf(room, folder, shownOnce);
      return isSamePath(room.folder, folder) || removedWorktree !== null ? [{ room, removedWorktree }] : [];
    })
    .sort((a, b) => Number(isLive(b.room)) - Number(isLive(a.room)) || b.room.createdAtMs - a.room.createdAtMs)
    .slice(0, ROOMS_LOADED);
  const rows: GroupChatRow[] = mine.map(({ room, removedWorktree }) => ({
    kind: "room",
    key: `room:${room.id}`,
    roomId: room.id,
    problem: room.setup.problem.replace(/\s+/g, " ").trim(),
    ...statusOf(room, terminalName),
    started: formatRelative(room.createdAtMs, now),
    spend: spendOf(room),
    removedWorktree,
  }));
  for (const room of unreadable) {
    if (room.projectFolder !== null && !isSamePath(room.projectFolder, folder)) continue;
    const project = room.projectFolder === null ? PROJECT_UNKNOWN : null;
    rows.push({ kind: "unreadable", key: `unreadable:${room.id}`, roomId: room.id, folder: room.folder, status: "Couldn't be read", reason: room.reason, project });
  }
  return rows;
}

/** A room tab's label: "Group chat", and for a record its status after it, such as "Group chat · Stopped". */
export function roomTabLabel(room: Room): string {
  if (isLive(room)) return "Group chat";
  return `Group chat · ${statusOf({ ...room, stopping: false, waiting: null, handoff: null }).status}`;
}
