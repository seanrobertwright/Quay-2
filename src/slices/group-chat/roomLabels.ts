// The words a Group chat tab uses for a room's seats and verdicts, shared by the stream and the gate.
import type { Room, Verdict } from "./roomTypes.ts";

/** A Review verdict, in words. */
export const VERDICT_WORDS: Record<Verdict, "Agree" | "Object"> = { agree: "Agree", object: "Object" };

/** The name of the seat `seatId` names in `room`, the Synthesizer included, or the id when no seat has it. */
export function seatName(room: Room, seatId: string): string {
  if (seatId === room.synthesizer.id) return room.synthesizer.name;
  return room.seats.find((seat) => seat.id === seatId)?.name ?? seatId;
}
