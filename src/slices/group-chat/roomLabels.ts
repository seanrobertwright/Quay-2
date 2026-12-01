// The words a Group chat tab uses for a room's seats and verdicts, shared by the stream and the gate.
import type { Room, Verdict } from "./roomTypes.ts";

/** A Review verdict, in words. */
export const VERDICT_WORDS: Record<Verdict, "Agree" | "Object"> = { agree: "Agree", object: "Object" };

/** The id a draft the operator edited and sent to Review is written under. */
export const OPERATOR_ID = "operator";

/** The name of the seat `seatId` names in `room`, the Synthesizer included, "The operator" for a draft the operator wrote, or the id when no seat has it. */
export function seatName(room: Room, seatId: string): string {
  if (seatId === room.synthesizer.id) return room.synthesizer.name;
  if (seatId === OPERATOR_ID) return "The operator";
  return room.seats.find((seat) => seat.id === seatId)?.name ?? seatId;
}
