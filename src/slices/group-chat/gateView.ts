// What a Group chat room's gate shows, worked out from the room alone: the gate plan word for word
// and the facts panel Quay wrote, which no model touches: the result, the rounds run, each seat's
// final verdict, when any seat was benched the benched seats, and when Quay stopping cut off turns
// how many. At a No-consensus gate the plan is the leading draft, and the gate also shows the
// deadlock summary's competing options with the seats that back each, and the open objections word
// for word. The gate's approved layout and its other actions come later; a bare gate has one
// action, Discard.
import { seatName, VERDICT_WORDS } from "./roomLabels.ts";
import type { Room } from "./roomTypes.ts";

export interface GateFact {
  /** Unique within the facts. */
  key: string;
  label: string;
  value: string;
}

export interface GateOption {
  /** Unique within the options. */
  key: string;
  /** "Option N: <title>". */
  title: string;
  /** Drawn as plain text: the Synthesizer wrote it. */
  text: string;
  /** "Backed by <seat names>". */
  backers: string;
}

export interface GateObjection {
  /** Unique within the objections. */
  key: string;
  /** The name of the seat that objected. */
  seat: string;
  /** The objection word for word, drawn as plain text. */
  text: string;
}

export interface GateView {
  /** "At the gate", or how the room ended. */
  status: "At the gate" | "Discarded";
  result: "Consensus" | "No consensus";
  /** What the plan is: the agreed gate plan, or the leading draft at a No-consensus gate. */
  planLabel: "Gate plan" | "Leading draft";
  /** Drawn as plain text: the draft came from a model. */
  plan: string;
  facts: GateFact[];
  /** The deadlock summary's options and objections at a No-consensus gate, otherwise null. */
  deadlock: { options: GateOption[]; objections: GateObjection[] } | null;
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
    planLabel: gate.deadlock ? "Leading draft" : "Gate plan",
    plan: gate.plan,
    facts: [
      { key: "result", label: "Result", value: result },
      { key: "rounds", label: "Rounds run", value: String(gate.facts.roundsRun) },
      ...gate.facts.finalVerdicts.map(({ seatId, verdict }) => ({
        key: `verdict:${seatId}`,
        label: seatName(room, seatId),
        value: verdict ? VERDICT_WORDS[verdict] : "No answer",
      })),
      ...(gate.facts.benched.length > 0
        ? [{ key: "benched", label: "Benched", value: gate.facts.benched.map((seatId) => seatName(room, seatId)).join(", ") }]
        : []),
      ...(gate.facts.cutOffTurns > 0
        ? [{ key: "cutOff", label: "Cut off when Quay stopped", value: `${gate.facts.cutOffTurns} ${gate.facts.cutOffTurns === 1 ? "turn" : "turns"}` }]
        : []),
    ],
    deadlock: gate.deadlock && {
      options: gate.deadlock.options.map((option) => ({
        key: `option:${option.number}`,
        title: `Option ${option.number}: ${option.title}`,
        text: option.text,
        backers: `Backed by ${option.backers.map((seatId) => seatName(room, seatId)).join(", ")}`,
      })),
      objections: gate.deadlock.objections.map(({ seatId, text }) => ({ key: `objection:${seatId}`, seat: seatName(room, seatId), text })),
    },
    canDiscard: room.status === "atTheGate",
  };
}
