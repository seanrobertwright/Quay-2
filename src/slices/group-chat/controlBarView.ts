// The control bar's progress chips and its round against the cap, worked out from the room alone.
// The room manager moves the room; these only say where it is.
import type { Room } from "./roomTypes.ts";

/** Where the room stands against one step of its progress. */
export type ChipState = "done" | "now" | "upcoming" | "unused" | "stopped";

export interface ProgressChip {
  /** Stable within the room: "opening", "proposals", "debate", "round-2", "gate". */
  key: string;
  label: string;
  state: ChipState;
  /** The state in words, so the chip's look is never the only signal. */
  stateText: string;
}

const STATE_TEXT: Record<ChipState, string> = { done: "done", now: "now", upcoming: "to come", unused: "not run", stopped: "stopped here" };

/** The last round the room can run: its round cap, or the extra round the operator granted at the gate. */
const lastRound = (room: Room) => Math.max(room.setup.roundCap, room.roundLimit ?? 0, room.round);

/** Where the room is, as a step: 0 Opening, 1 Proposals, 1.5 the Debate, 1 + n round n. */
function position(room: Room): number {
  if (room.phase === "opening") return 0;
  if (room.phase === "proposals") return 1;
  if (room.phase === "debate") return 1.5;
  return 1 + room.round;
}

/**
 * Opening, Proposals, the Debate in a debate room only, each round up to the cap (and any extra
 * round), and Gate, left to right. Rounds the room will never run are unused: those after the gate
 * it reached, after where it was stopped, or after the phase it leaves for its gate early.
 */
export function progressChips(room: Room): ProgressChip[] {
  const rounds = lastRound(room);
  const atGate = room.status === "atTheGate" || room.gate !== null;
  const ended = !atGate && room.status !== "running" && room.status !== "paused";
  // Nothing after the room's position will run: it reached its gate, ended, or is going to its gate now
  const closed = atGate || ended || room.goingToGate !== null;
  const here = position(room);
  const stepState = (step: number): ChipState => {
    if (step < here) return "done";
    if (step === here) return atGate ? "done" : ended ? "stopped" : "now";
    return closed ? "unused" : "upcoming";
  };
  const steps: { key: string; label: string; step: number }[] = [
    { key: "opening", label: "Opening", step: 0 },
    { key: "proposals", label: "Proposals", step: 1 },
    ...(room.setup.debate ? [{ key: "debate", label: "Debate", step: 1.5 }] : []),
    ...Array.from({ length: rounds }, (_, i) => ({ key: `round-${i + 1}`, label: `Round ${i + 1}`, step: 2 + i })),
  ];
  const chips = steps.map(({ key, label, step }) => {
    const state = stepState(step);
    return { key, label, state, stateText: STATE_TEXT[state] };
  });
  const gate: ChipState = room.status === "atTheGate" ? "now" : atGate ? "done" : ended ? "unused" : "upcoming";
  return [...chips, { key: "gate", label: "Gate", state: gate, stateText: STATE_TEXT[gate] }];
}

/** "Round 2 of 3", "Round 4 of 4, 1 extra" after an extra round, or "Round cap 3" before the first round. */
export function roundLine(room: Room): string {
  const limit = room.roundLimit ?? room.setup.roundCap;
  if (room.round === 0) return `Round cap ${limit}`;
  const extra = room.extraRounds > 0 ? `, ${room.extraRounds} extra` : "";
  return `Round ${room.round} of ${limit}${extra}`;
}
