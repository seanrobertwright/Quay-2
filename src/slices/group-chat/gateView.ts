// What a Group chat room's gate shows, worked out from the room alone: the gate plan word for word
// and the facts panel Quay wrote, which no model touches. The gate's approved layout and its other
// actions come later; a bare gate has one action, Discard.
import { seatName, VERDICT_WORDS } from "./roomLabels.ts";
import type { Room } from "./roomTypes.ts";

export interface GateFact {
  /** Unique within the facts. */
  key: string;
  label: string;
  value: string;
}

export interface GateView {
  /** "At the gate", or how the room ended. */
  status: "At the gate" | "Discarded";
  result: "Consensus" | "No consensus";
  /** Drawn as plain text: the draft came from a model. */
  plan: string;
  facts: GateFact[];
  /** Discard is offered only while the room waits at the gate. */
  canDiscard: boolean;
}

const RESULTS = { consensus: "Consensus", noConsensus: "No consensus" } as const;

/** The gate of `room`, or null while it has none. */
export function gateView(room: Room): GateView | null {
  const { gate } = room;
  if (!gate) return null;
  const result = RESULTS[gate.facts.result];
  return {
    status: room.status === "discarded" ? "Discarded" : "At the gate",
    result,
    plan: gate.plan,
    facts: [
      { key: "result", label: "Result", value: result },
      { key: "rounds", label: "Rounds run", value: String(gate.facts.roundsRun) },
      ...gate.facts.finalVerdicts.map(({ seatId, verdict }) => ({
        key: `verdict:${seatId}`,
        label: seatName(room, seatId),
        value: verdict ? VERDICT_WORDS[verdict] : "No answer",
      })),
    ],
    canDiscard: room.status === "atTheGate",
  };
}
