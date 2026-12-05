import { isAgentRunKind, type TerminalInfo } from "../terminal/types.ts";
import type { RoomWaitingReason } from "../group-chat/roomTypes.ts";

/**
 * The attention queue: everything waiting on the user. Permission requests and asking surfaces
 * come from plain events; a terminal's own item comes from its status, so the queue lists an
 * agent exactly while its terminal reads Ready or Waiting. A Group chat room's item comes from its
 * room's status in the same way, so the queue lists a room exactly while it waits. It knows nothing of Tauri or React;
 * the hook that feeds it (`useAttentionQueue`) turns backend events into these events. The module
 * bar's Agents icon renders its count, the Agents panel's Waiting on you its rows, and the
 * companion's Activity view a terminal's permission requests. An asking surface's item says only
 * that it waits; the companion's Surface view or the surface's stage tab draws it from the
 * surface store.
 */

/** A permission request as the backend reports it: an agent is blocked until the user answers. */
export interface PendingPermission {
  requestId: string;
  /** The terminal that asked, or null when the request named none. */
  terminalId: string | null;
  /** The terminal's project, or null while the terminal is not known yet. */
  project: string | null;
  tool: string;
  /** The tool's arguments as the agent sent them, for the Activity view to show. */
  input?: unknown;
  /** Why the agent asks, when it said. */
  reason?: string;
}

/** A permission request an agent is blocked on until the user answers it. */
export interface PermissionItem extends PendingPermission {
  kind: "permission";
  /** When the item started waiting, in epoch milliseconds. */
  waitingSince: number;
}

/** An agent terminal that reads Ready: it sits at its prompt until the user gives it work. */
export interface ReadyItem {
  kind: "ready";
  terminalId: string;
  project: string;
  /** When the terminal went Ready, in epoch milliseconds. */
  waitingSince: number;
}

/**
 * An agent terminal that reads Waiting with no permission request or surface of its own in the
 * queue, such as one asking a question in the terminal itself.
 */
export interface BlockedItem {
  kind: "blocked";
  terminalId: string;
  project: string;
  /** The tool the agent is on, when its CLI said. */
  tool: string | null;
  /** When the terminal went Waiting, in epoch milliseconds. */
  waitingSince: number;
}

/** A live surface that asks the user for something. */
export interface AskingSurface {
  terminalId: string;
  /** The terminal's project, or null while the terminal is not known yet. */
  project: string | null;
  /** The surface's id, one among its terminal's. */
  surfaceId: string;
  /** The tool that showed it. */
  tool: string;
  /** Where it stands among the surfaces of every terminal: one shown later has a higher order. */
  order: number;
}

/** An asking surface that waits for the user's answer. Its terminal's own status says nothing of it. */
export interface SurfaceItem extends AskingSurface {
  kind: "surface";
  /** When the item started waiting, in epoch milliseconds. */
  waitingSince: number;
}

/**
 * A Group chat room that can't go on without the user: at its gate, or paused for any reason but
 * the user's own pause. It has no terminal: a seat runs headless.
 */
export interface RoomItem {
  kind: "room";
  roomId: string;
  /** The folder the room belongs to: a project, or a worktree of one. */
  folder: string;
  reason: RoomWaitingReason;
  /** When the room entered the state it waits in, in epoch milliseconds. */
  waitingSince: number;
}

/**
 * The day's spend alert: today's Claude spend (UTC) reached the daily spend limit, and the user
 * hasn't looked at it yet. It belongs to no terminal or folder; at most one is waiting, for today.
 */
export interface SpendItem {
  kind: "spend";
  /** The UTC day the spend is for, `YYYY-MM-DD`. */
  day: string;
  spentUsd: number;
  limitUsd: number;
  /** When the spend reached the limit, in epoch milliseconds. */
  waitingSince: number;
}

/** One thing waiting on the user. A tagged union on `kind`, so more kinds can join later. */
export type AttentionItem = PermissionItem | SurfaceItem | BlockedItem | ReadyItem | RoomItem | SpendItem;

/** An item that belongs to a terminal: every kind but a room and the spend alert. */
export type TerminalAttentionItem = Exclude<AttentionItem, RoomItem | SpendItem>;

/**
 * How an item waits: `blocked` on a decision (a permission request, an asking surface, a
 * Waiting terminal, a waiting room or the spend alert), or `ready` for the next prompt. Blocked
 * items come first.
 */
export type AttentionLevel = "blocked" | "ready";

export function attentionLevel(item: AttentionItem): AttentionLevel {
  return item.kind === "ready" ? "ready" : "blocked";
}

/** A terminal as the queue reads it. */
export type QueuedTerminal = Pick<
  TerminalInfo,
  "id" | "project_path" | "run_kind" | "claude_status" | "status_since" | "current_tool"
>;

/**
 * A Group chat room as the queue reads it: whether it waits, why, and since when, as the room
 * manager reports it. A room that doesn't wait has no `waiting`.
 */
export interface QueuedRoom {
  id: string;
  folder: string;
  waiting: { reason: RoomWaitingReason; sinceMs: number } | null;
}

/**
 * An answer the user gave that reached no agent, because the agent had stopped waiting for it.
 * The app tells the user, so they do not take the request as answered.
 */
export interface UndeliveredAnswer {
  requestId: string;
  /** The terminal that asked, or null when the request named none or was no longer queued. */
  terminalId: string | null;
  /** The tool the request was for, or null when the request was no longer queued. */
  tool: string | null;
  /** Why the answer was not delivered, as the backend said it. */
  error: string;
}

/** A terminal and the project it belongs to. */
export interface KnownTerminal {
  terminalId: string;
  project: string | null;
}

export type AttentionEvent =
  | { type: "permissionRequested"; request: PendingPermission; at: number }
  /**
   * The requests the backend still holds, as it lists them when the webview (re)loads. The
   * backend gives no time a request was made, so a request not yet queued waits from `at`.
   */
  | { type: "pendingPermissionsLoaded"; requests: readonly PendingPermission[]; at: number }
  /** The request was answered, wherever it was answered. */
  | { type: "permissionResolved"; requestId: string }
  /**
   * The user answered the request, and the backend said no agent was waiting for the answer any
   * more. The request goes, and the queue keeps `error` to tell the user.
   */
  | { type: "permissionAnswerUndelivered"; requestId: string; error: string }
  /** The user closed the notice about the answer that reached nobody. */
  | { type: "undeliveredAnswerDismissed" }
  /**
   * Every surface that asks now. One that is no longer among them goes, one that still is keeps its
   * waiting time, and a new one waits from `at`.
   */
  | { type: "surfacesAsking"; surfaces: readonly AskingSurface[]; at: number }
  /**
   * The terminal closed, its process exited, or it was relaunched. Nothing it was waiting on can
   * be answered any more, so all its items go.
   */
  | { type: "terminalEnded"; terminalId: string }
  /**
   * The terminals the app knows now. An item queued before its terminal was known, such as a
   * permission rebuilt on a webview reload before the terminal list loads, takes its project.
   */
  | { type: "terminalsKnown"; terminals: readonly KnownTerminal[] };

/**
 * The most permission items one terminal keeps. Past it the oldest is dropped, so one runaway
 * agent cannot bury the other sessions. Requests that name no terminal share one such cap.
 */
export const PERMISSIONS_PER_TERMINAL = 20;

export interface AttentionQueue {
  /** Permission items by request id, at most `PERMISSIONS_PER_TERMINAL` per terminal. */
  readonly permissions: ReadonlyMap<string, PermissionItem>;
  /** Asking surfaces by `surfaceKey`. */
  readonly surfaces: ReadonlyMap<string, SurfaceItem>;
  /** The keys of surfaces that were waiting when their terminal ended, while they are still said to ask. */
  readonly endedSurfaces: ReadonlySet<string>;
  /** By terminal id, how many permission items the cap dropped; a terminal with none is absent. */
  readonly droppedPermissions: ReadonlyMap<string | null, number>;
  /** The latest answer that reached nobody, until the user closes its notice. */
  readonly undeliveredAnswer: UndeliveredAnswer | null;
}

export const emptyAttentionQueue: AttentionQueue = {
  permissions: new Map(),
  surfaces: new Map(),
  endedSurfaces: new Set(),
  droppedPermissions: new Map(),
  undeliveredAnswer: null,
};

/** The queue after `event`. Returns a new queue and leaves `queue` as it was. */
export function applyAttentionEvent(queue: AttentionQueue, event: AttentionEvent): AttentionQueue {
  switch (event.type) {
    case "permissionRequested":
      return addPermissions(queue, [event.request], event.at);
    case "pendingPermissionsLoaded":
      return addPermissions(queue, event.requests, event.at);
    case "permissionResolved": {
      const permissions = new Map(queue.permissions);
      permissions.delete(event.requestId);
      return { ...queue, permissions };
    }
    case "permissionAnswerUndelivered": {
      const item = queue.permissions.get(event.requestId);
      const permissions = new Map(queue.permissions);
      permissions.delete(event.requestId);
      const undeliveredAnswer: UndeliveredAnswer = {
        requestId: event.requestId,
        terminalId: item?.terminalId ?? null,
        tool: item?.tool ?? null,
        error: event.error,
      };
      return { ...queue, permissions, undeliveredAnswer };
    }
    case "undeliveredAnswerDismissed":
      return queue.undeliveredAnswer ? { ...queue, undeliveredAnswer: null } : queue;
    case "surfacesAsking":
      return setSurfaces(queue, event.surfaces, event.at);
    case "terminalEnded":
      return endTerminal(queue, event.terminalId);
    case "terminalsKnown":
      return fillProjects(queue, event.terminals);
  }
}

/**
 * The queue with `requests` waiting from `at`. A request already queued keeps its item and its
 * original waiting time, so a request heard twice stays one item. A terminal pushed past
 * `PERMISSIONS_PER_TERMINAL` loses its oldest items, and the queue counts them as dropped.
 */
function addPermissions(
  queue: AttentionQueue,
  requests: readonly PendingPermission[],
  at: number
): AttentionQueue {
  const fresh = requests.filter((request) => !queue.permissions.has(request.requestId));
  if (fresh.length === 0) return queue;
  const permissions = new Map(queue.permissions);
  for (const request of fresh) {
    permissions.set(request.requestId, { kind: "permission", ...request, waitingSince: at });
  }
  let droppedPermissions = queue.droppedPermissions;
  for (const terminalId of new Set(fresh.map((request) => request.terminalId))) {
    // Oldest first; the sort is stable, so items that started waiting together keep arrival order
    const held = [...permissions.values()]
      .filter((item) => item.terminalId === terminalId)
      .sort((a, b) => a.waitingSince - b.waitingSince);
    const excess = held.length - PERMISSIONS_PER_TERMINAL;
    if (excess <= 0) continue;
    for (const item of held.slice(0, excess)) permissions.delete(item.requestId);
    const dropped = new Map(droppedPermissions);
    dropped.set(terminalId, (dropped.get(terminalId) ?? 0) + excess);
    droppedPermissions = dropped;
  }
  return { ...queue, permissions, droppedPermissions };
}

/** Names one asking of a surface: a terminal may use an id again, for a surface of a higher order. */
const surfaceKey = ({ terminalId, surfaceId, order }: AskingSurface): string => JSON.stringify([terminalId, surfaceId, order]);

/** The queue with `asking` as its surfaces, except those that were waiting when their terminal ended. */
function setSurfaces(queue: AttentionQueue, asking: readonly AskingSurface[], at: number): AttentionQueue {
  const surfaces = new Map<string, SurfaceItem>();
  const endedSurfaces = new Set<string>();
  for (const surface of asking) {
    const key = surfaceKey(surface);
    if (queue.endedSurfaces.has(key)) endedSurfaces.add(key);
    else surfaces.set(key, queue.surfaces.get(key) ?? { kind: "surface", ...surface, waitingSince: at });
  }
  const sameKeys = surfaces.size === queue.surfaces.size && [...surfaces.keys()].every((key) => queue.surfaces.has(key));
  if (sameKeys && endedSurfaces.size === queue.endedSurfaces.size) return queue;
  return { ...queue, surfaces, endedSurfaces };
}

/** The queue with each item that has no project given its terminal's project from `terminals`. */
function fillProjects(queue: AttentionQueue, terminals: readonly KnownTerminal[]): AttentionQueue {
  const projects = new Map(terminals.map((t) => [t.terminalId, t.project]));
  const fill = <T extends PermissionItem | SurfaceItem>(items: ReadonlyMap<string, T>): ReadonlyMap<string, T> => {
    let filled: Map<string, T> | null = null;
    for (const [key, item] of items) {
      if (item.project !== null || item.terminalId === null) continue;
      const project = projects.get(item.terminalId);
      if (!project) continue;
      filled ??= new Map(items);
      filled.set(key, { ...item, project });
    }
    return filled ?? items;
  };
  const permissions = fill(queue.permissions);
  const surfaces = fill(queue.surfaces);
  if (permissions === queue.permissions && surfaces === queue.surfaces) return queue;
  return { ...queue, permissions, surfaces };
}

/** The queue without any of `terminalId`'s items, and with its dropped count back at zero. */
function endTerminal(queue: AttentionQueue, terminalId: string): AttentionQueue {
  const permissions = new Map(
    [...queue.permissions].filter(([, item]) => item.terminalId !== terminalId)
  );
  const droppedPermissions = new Map(queue.droppedPermissions);
  droppedPermissions.delete(terminalId);
  const surfaces = new Map(queue.surfaces);
  const endedSurfaces = new Set(queue.endedSurfaces);
  for (const [key, item] of queue.surfaces) {
    if (item.terminalId !== terminalId) continue;
    surfaces.delete(key);
    endedSurfaces.add(key);
  }
  return { ...queue, permissions, surfaces, endedSurfaces, droppedPermissions };
}

/** The ids of every permission request still waiting, oldest first. */
export function pendingPermissionIds(queue: AttentionQueue): string[] {
  return [...queue.permissions.values()]
    .sort((a, b) => a.waitingSince - b.waitingSince)
    .map((item) => item.requestId);
}

/**
 * Every waiting item: the blocked ones, then the ready ones (see `attentionLevel`), each oldest
 * first by when it started waiting. Surfaces that started waiting together are in the order they
 * were shown.
 *
 * Each agent terminal in `terminals` that reads Ready has a ready item, and one that reads
 * Waiting a blocked item, unless the queue holds a permission request or an asking surface of its
 * own, which stands for it instead. No other terminal has a status item: not a shell, nor one
 * that is starting, working, exited or Unknown.
 *
 * Each room in `rooms` that waits has one room item, at the blocked level, waiting from when the
 * room entered the state it waits in. A room that doesn't wait has none.
 *
 * The day's spend alert, `spend`, is one more item at the blocked level when it is given.
 */
export function attentionItems(
  queue: AttentionQueue,
  terminals: readonly QueuedTerminal[],
  rooms: readonly QueuedRoom[] = [],
  spend: SpendItem | null = null
): AttentionItem[] {
  const surfaces = [...queue.surfaces.values()].sort((a, b) => a.order - b.order);
  const held = [...queue.permissions.values(), ...surfaces];
  const holding = new Set(held.map((item) => item.terminalId));
  const fromStatus = terminals.flatMap((t) => (holding.has(t.id) ? [] : statusItem(t)));
  const fromRooms = rooms.flatMap(roomItem);
  const all = [...held, ...fromStatus, ...fromRooms, ...(spend ? [spend] : [])].sort((a, b) => a.waitingSince - b.waitingSince);
  return [...all.filter((item) => attentionLevel(item) === "blocked"), ...all.filter((item) => attentionLevel(item) === "ready")];
}

/** The item `terminal`'s status alone makes, if any (see `attentionItems`). */
function statusItem(terminal: QueuedTerminal): (ReadyItem | BlockedItem)[] {
  if (!isAgentRunKind(terminal.run_kind)) return [];
  const waiting = { terminalId: terminal.id, project: terminal.project_path, waitingSince: terminal.status_since ?? 0 };
  switch (terminal.claude_status) {
    case "idle":
      return [{ kind: "ready", ...waiting }];
    case "waiting":
      return [{ kind: "blocked", ...waiting, tool: terminal.current_tool ?? null }];
    default:
      return [];
  }
}

/** The item `room`'s status makes: one while it waits, none otherwise. */
function roomItem({ id, folder, waiting }: QueuedRoom): RoomItem[] {
  return waiting ? [{ kind: "room", roomId: id, folder, reason: waiting.reason, waitingSince: waiting.sinceMs }] : [];
}

/**
 * A key for `item` that names the thing waiting, never its place in the list: the request id
 * for a permission, the terminal for a ready or blocked item (a terminal has at most one), and
 * the terminal, id and order of a surface, the room for a room item (a room has at most one),
 * and the day for the spend alert (a day has at most one).
 */
export function attentionItemKey(item: AttentionItem): string {
  switch (item.kind) {
    case "permission":
      return `permission:${item.requestId}`;
    case "ready":
      return `ready:${item.terminalId}`;
    case "blocked":
      return `blocked:${item.terminalId}`;
    case "surface":
      return `surface:${surfaceKey(item)}`;
    case "room":
      return `room:${item.roomId}`;
    case "spend":
      return `spend:${item.day}`;
  }
}

/**
 * How long an item that started waiting at `waitingSince` has waited by `now`, both in epoch
 * milliseconds, in its two largest units: "45s", "3m", "1h 5m", "1d 2h". A `now` before
 * `waitingSince` reads "0s".
 */
export function waitedLabel(waitingSince: number, now: number): string {
  const seconds = Math.floor(Math.max(0, now - waitingSince) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const pair = (big: number, bigUnit: string, small: number, smallUnit: string) =>
    small === 0 ? `${big}${bigUnit}` : `${big}${bigUnit} ${small}${smallUnit}`;
  if (hours < 24) return pair(hours, "h", minutes % 60, "m");
  return pair(Math.floor(hours / 24), "d", hours % 24, "h");
}

/**
 * How many of `terminalId`'s permission requests the queue dropped to stay within
 * `PERMISSIONS_PER_TERMINAL`, since the terminal was launched. Null counts the requests that
 * named no terminal.
 */
export function droppedPermissionCount(queue: AttentionQueue, terminalId: string | null): number {
  return queue.droppedPermissions.get(terminalId) ?? 0;
}

/** The latest answer the user gave that reached no agent, or null when there is none to show. */
export function undeliveredAnswer(queue: AttentionQueue): UndeliveredAnswer | null {
  return queue.undeliveredAnswer;
}

/**
 * The newest permission request `terminalId` has waiting among `items`, or null
 * when it waits on none. The lens reply strip shows it as the terminal's last question.
 */
export function latestPermission(items: readonly AttentionItem[], terminalId: string): PermissionItem | null {
  let last: PermissionItem | null = null;
  for (const item of items) {
    if (item.kind !== "permission" || item.terminalId !== terminalId) continue;
    if (!last || item.waitingSince >= last.waitingSince) last = item;
  }
  return last;
}
