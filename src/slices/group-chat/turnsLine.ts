// The pool line of a Group chat stage tab's control bar, while the room has turns in the worker
// pool: how many of its turns are working and how many are queued for a slot, or, while the room is
// paused, how many are finishing and how many are held. At the gate, the Synthesizer's work order
// drafting turn is the room's one turn in the pool.
import type { Room, TurnState } from "./roomTypes.ts";

/**
 * "N turns working · M queued", or "N turns finishing · M held" while the room is paused, or null
 * when none of the room's turns is working or queued. A room at its gate counts its work order
 * drafting turn while it is under way. A room that is over has no turns line, whatever its saved
 * turns say.
 */
export function turnsLine(room: Room): string | null {
  if (room.status === "atTheGate") return poolLine(draftingCounts(room), "working", "queued");
  if (room.status !== "running" && room.status !== "paused") return null;
  const counts = { working: turnsIn(room, "running"), queued: turnsIn(room, "queued") };
  return room.status === "paused" ? poolLine(counts, "finishing", "held") : poolLine(counts, "working", "queued");
}

interface PoolCounts {
  working: number;
  queued: number;
}

/** "N turns <doing> · M <waiting>", or null when no turn is working or queued. */
function poolLine({ working, queued }: PoolCounts, doing: string, waiting: string): string | null {
  if (working === 0 && queued === 0) return null;
  return `${working} ${working === 1 ? "turn" : "turns"} ${doing} · ${queued} ${waiting}`;
}

/** The work order drafting turn of `room`, at its gate: working once its run has a slot, queued before. */
function draftingCounts(room: Room): PoolCounts {
  if (room.workOrders?.state !== "drafting") return { working: 0, queued: 0 };
  return room.workOrders.runningSinceMs === null ? { working: 0, queued: 1 } : { working: 1, queued: 0 };
}

function turnsIn(room: Room, state: TurnState): number {
  return room.turns.filter((turn) => turn.state === state).length;
}
