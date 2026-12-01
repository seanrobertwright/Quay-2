// What a Group chat room's gate shows, worked out from the room alone: the gate plan word for word
// and the facts panel Quay wrote, which no model touches: the result, the rounds run, each seat's
// final verdict, when any seat was benched the benched seats, and when Quay stopping cut off turns
// how many. At a No-consensus gate the plan is the leading draft, and the gate also shows the
// deadlock summary's competing options with the seats that back each, and the open objections word
// for word. Both gates offer the same actions, as plain buttons until the gate's approved layout
// lands; at a No-consensus gate the operator first picks the leading draft or an option, and the
// actions apply to that pick.
import { seatName, VERDICT_WORDS } from "./roomLabels.ts";
import type { PlanSource, Room } from "./roomTypes.ts";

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

/** One thing the operator can pick at a No-consensus gate: the leading draft or a competing option. */
export interface GateChoice {
  /** Unique within the choices. */
  key: string;
  label: string;
  /** What the tab sends to pick it. */
  choice: { kind: "leadingDraft" } | { kind: "option"; number: number };
  picked: boolean;
}

/** One gate action: whether it is on, and why not when it is off. */
export interface GateAction {
  enabled: boolean;
  reason: string | null;
}

/** The gate's actions, in the order the action bar shows them, then the two that end an edit. */
export interface GateActions {
  approve: GateAction;
  edit: GateAction;
  anotherRound: GateAction;
  savePlan: GateAction;
  discard: GateAction;
  sendToReview: GateAction;
  approveEdited: GateAction;
}

export interface GateView {
  /** "At the gate", or how the room ended. */
  status: "At the gate" | "Plan saved" | "Discarded";
  result: "Consensus" | "No consensus";
  /** What the plan is: the agreed gate plan, the leading draft, or the operator's pick or edit. */
  planLabel: string;
  /** The plan the actions apply to, drawn as plain text: the draft came from a model. */
  plan: string;
  facts: GateFact[];
  /** The deadlock summary's options and objections at a No-consensus gate, otherwise null. */
  deadlock: { options: GateOption[]; objections: GateObjection[] } | null;
  /** What the operator can pick at a No-consensus gate while the room waits there, otherwise null. */
  pick: GateChoice[] | null;
  /** The actions, while the room waits at the gate; null once it has ended. */
  actions: GateActions | null;
  /** The operator's unfinished edit of the plan, kept with the room, or null. */
  planEdit: string | null;
}

/** Why an action is off at a No-consensus gate before the operator picks. */
export const PICK_FIRST = "Pick the leading draft or one of the competing options first.";
/** Why Approve and start work and Approve as edited are off. */
export const HANDOFF_LATER = "Off until handoff is built: starting work comes with Run in one terminal.";
/** Why Another round and Send to Review are off while the budget is reached. */
export const BUDGET_REACHED = "Off: the room has reached its budget. Raise or clear the budget first.";

const STATUSES = { atTheGate: "At the gate", planSaved: "Plan saved", discarded: "Discarded" } as const;

/** Where the plan came from, as the facts say it. */
function planWords(source: PlanSource | null, result: GateView["result"]): string {
  switch (source?.kind) {
    case "leadingDraft":
      return "Chosen: the leading draft";
    case "option":
      return `Chosen from option ${source.number}`;
    case "editedByOperator":
      return "Edited by the operator";
    case "asAgreed":
      return "As agreed";
    default:
      return result === "Consensus" ? "As agreed" : "Not picked yet";
  }
}

/** What the plan shown is. */
function planLabel(source: PlanSource | null, result: GateView["result"]): string {
  switch (source?.kind) {
    case "option":
      return `Option ${source.number}, written into the leading draft`;
    case "editedByOperator":
      return "Gate plan, edited by the operator";
    case "leadingDraft":
      return "Leading draft";
    default:
      return result === "Consensus" ? "Gate plan" : "Leading draft";
  }
}

/** Whether the room's priced spend has reached its budget. The room manager refuses the actions that run turns then, whatever the tab shows. */
function budgetReached(room: Room): boolean {
  if (room.budgetUsd === null) return false;
  const dollars = [...room.seats, room.synthesizer].reduce((sum, seat) => sum + (seat.spend.costUsd ?? 0), 0);
  return dollars >= room.budgetUsd;
}

const RESULTS = { consensus: "Consensus", noConsensus: "No consensus" } as const;

/** The gate of `room`, or null while it has none. */
export function gateView(room: Room): GateView | null {
  const { gate } = room;
  if (!gate) return null;
  const result = RESULTS[gate.facts.result];
  const source = gate.facts.plan;
  const waits = room.status === "atTheGate";
  const off = (reason: string): GateAction => ({ enabled: false, reason });
  const on: GateAction = { enabled: true, reason: null };
  const unpicked = gate.facts.result === "noConsensus" && source === null;
  const gated = unpicked ? off(PICK_FIRST) : on;
  const spending = unpicked ? off(PICK_FIRST) : budgetReached(room) ? off(BUDGET_REACHED) : on;
  return {
    status: room.status === "planSaved" || room.status === "discarded" ? STATUSES[room.status] : "At the gate",
    result,
    planLabel: planLabel(source, result),
    plan: room.chosenPlan ?? gate.plan,
    facts: [
      { key: "result", label: "Result", value: result },
      { key: "rounds", label: "Rounds run", value: String(gate.facts.roundsRun) },
      { key: "plan", label: "Plan", value: planWords(source, result) },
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
    pick:
      waits && gate.deadlock
        ? [
            { key: "leadingDraft", label: "The leading draft", choice: { kind: "leadingDraft" }, picked: source?.kind === "leadingDraft" },
            ...gate.deadlock.options.map((option): GateChoice => ({
              key: `option:${option.number}`,
              label: `Option ${option.number}: ${option.title}`,
              choice: { kind: "option", number: option.number },
              picked: source?.kind === "option" && source.number === option.number,
            })),
          ]
        : null,
    actions: waits
      ? {
          approve: off(HANDOFF_LATER),
          edit: gated,
          anotherRound: spending,
          savePlan: gated,
          discard: gated,
          sendToReview: spending,
          approveEdited: off(HANDOFF_LATER),
        }
      : null,
    planEdit: room.planEdit,
  };
}
