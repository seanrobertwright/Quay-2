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
  if (room.status === "atTheGate") return draftingLine(room);
  if (room.status !== "running" && room.status !== "paused") return null;
  const working = turnsIn(room, "running");
  const queued = turnsIn(room, "queued");
  if (working === 0 && queued === 0) return null;
  const [doing, waiting] = room.status === "paused" ? ["finishing", "held"] : ["working", "queued"];
  return `${working} ${working === 1 ? "turn" : "turns"} ${doing} · ${queued} ${waiting}`;
}

/** The work order drafting turn of `room`, at its gate, as the pool line counts it, or null when it isn't under way. */
function draftingLine(room: Room): string | null {
  if (room.workOrders?.state !== "drafting") return null;
  return room.workOrders.runningSinceMs === null ? "0 turns working · 1 queued" : "1 turn working · 0 queued";
}

function turnsIn(room: Room, state: TurnState): number {
  return room.turns.filter((turn) => turn.state === state).length;
}
