// The room item: what Waiting on you says of a Group chat room that can't go on without the
// operator, and when its attention chime plays. Both are worked out from the room's `waiting`,
// which the room manager reports from the room's status; nothing here is stored.
import { baseName } from "../workspace/openProjectPaths.ts";
import type { Room, RoomWaitingReason } from "./roomTypes.ts";

const WORDS: Record<RoomWaitingReason, string> = {
  consensusGate: "Consensus reached: approve the plan",
  noConsensusGate: "No consensus: choose an option",
  treeChange: "Paused: files changed in the project",
  budgetReached: "Paused: budget reached",
  tooFewAnswered: "Paused: too few seats answered",
  synthesizerFailed: "Paused: the Synthesizer failed",
  interrupted: "Paused: Quay stopped while it ran",
  saveFailed: "Paused: Quay couldn't save the room",
  folderNotFound: "Paused: folder not found",
};

/** The room item's second line: why the room waits, in the spec's fixed words. */
export function waitingWords(reason: RoomWaitingReason): string {
  return WORDS[reason];
}

/** The room item's first line: "Group chat" and the name of the room's folder. */
export function roomItemTitle(folder: string): string {
  return `Group chat · ${baseName(folder)}`;
}

/**
 * Whether a room's change from `before` to `after` plays the attention chime: once when the room
 * starts to wait, and once more when the reason it waits for changes. `before` is undefined for a
 * room not heard of until now. A room that doesn't wait never chimes, however its seats' turns go.
 */
export function chimes(before: Room["waiting"] | undefined, after: Room["waiting"]): boolean {
  return after !== null && after.reason !== before?.reason;
}

/**
 * How a room's stage tab looks: a thinking orb while the room is Running, and waiting while the
 * room waits on the operator, which pulses its icon while the tab isn't in front. Otherwise the
 * icon is still.
 */
export function roomTabLook(room: Room): { orb: boolean; waits: boolean } {
  return { orb: room.status === "running", waits: room.waiting !== null };
}
