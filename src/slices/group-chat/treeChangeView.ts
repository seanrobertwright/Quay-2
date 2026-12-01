// What a room paused for a tree change says, worked out from the room alone: the phase, the seats
// whose turns ran in it and the changed files, or why the working tree couldn't be checked.
import { cardTitle } from "./phaseCards.ts";
import { seatName } from "./roomLabels.ts";
import type { Room } from "./roomTypes.ts";

export interface TreeChangeView {
  says: string;
  /** The changed paths, relative to the room's folder, and a last line counting those not listed. */
  files: string[];
}

/** "A", "A and B", "A, B and C". */
function listed(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What the pause of `room` says about the tree change that caused it, or null when it isn't paused for one. */
export function treeChangeView(room: Room): TreeChangeView | null {
  const change = room.treeChange;
  if (room.status !== "paused" || room.pauseReason !== "treeChange" || change === null) return null;
  const title = cardTitle(change.phase, change.round);
  const seats = change.seatIds.map((id) => seatName(room, id));
  const turns = seats.length === 0 ? "" : `, in which ${listed(seats)} took ${seats.length === 1 ? "a turn" : "turns"}`;
  const files = change.moreFiles > 0 ? [...change.files, `and ${change.moreFiles} more`] : change.files;
  if (change.error !== null) {
    return { says: `Quay couldn't check the working tree after ${title}${turns}: ${change.error}. The room paused.`, files };
  }
  return { says: `The working tree changed during ${title}${turns}. Deliberation is read-only, so the room paused.`, files };
}
