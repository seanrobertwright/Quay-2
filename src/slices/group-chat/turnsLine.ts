// The line a Group chat stage tab shows while the room has turns in the worker pool: how many of
// its turns are working and how many are queued for a slot, or held while the room is paused.
import type { Room, TurnState } from "./roomTypes.ts";

/**
 * "N turns working · M queued", or null when none of the room's turns is working or queued. While
 * the room is paused its queued turns are held, as their tiles say: "N turns working · M held". A
 * room that is over has no turns line, whatever its saved turns say.
 */
export function turnsLine(room: Room): string | null {
  if (room.status !== "running" && room.status !== "paused") return null;
  const working = turnsIn(room, "running");
  const queued = turnsIn(room, "queued");
  if (working === 0 && queued === 0) return null;
  const waiting = room.status === "paused" ? "held" : "queued";
  return `${working} ${working === 1 ? "turn" : "turns"} working · ${queued} ${waiting}`;
}

function turnsIn(room: Room, state: TurnState): number {
  return room.turns.filter((turn) => turn.state === state).length;
}
