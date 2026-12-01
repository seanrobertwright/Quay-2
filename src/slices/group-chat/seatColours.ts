// Each Group chat seat's colour, so a seat reads the same in every card. The colour is never the only
// sign of a seat: its name is always drawn beside it.
import type { Room } from "./roomTypes.ts";

/** The participants' colours, in seat order, from the palette the dark theme already uses. */
const PARTICIPANT_COLOURS = ["#58a6ff", "#3fb950", "#d29922", "#bc8cff", "#ff7b72", "#39c5cf", "#f778ba", "#e3b341", "#79c0ff"] as const;

/** The Synthesizer's colour, apart from every participant's. */
const SYNTHESIZER_COLOUR = "#8b949e";

/** The colour of the participant seat at place `at` in its room, from 0, which the New Group chat dialog shows beside its row. */
export function participantColour(at: number): string {
  return PARTICIPANT_COLOURS[at % PARTICIPANT_COLOURS.length];
}

/** The colour of the seat `seatId` in `room`: the Synthesizer's own, or a participant's by its place in the room. */
export function seatColour(room: Room, seatId: string): string {
  if (seatId === room.synthesizer.id) return SYNTHESIZER_COLOUR;
  const at = room.seats.findIndex((seat) => seat.id === seatId);
  return at < 0 ? SYNTHESIZER_COLOUR : participantColour(at);
}
