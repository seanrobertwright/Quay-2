// The Group chat tab's controls, worked out from the room alone: the room's status in words, Pause
// or Resume, Stop, the interject box and the phase a message joins, and the process trees Stop left
// alive. The room manager decides; these only say what to offer.
import { seatName, STATUS_WORDS } from "./roomLabels.ts";
import type { PauseReason, Phase, Room } from "./roomTypes.ts";
import { cardTitle } from "./phaseCards.ts";
import { treeChangeView, type TreeChangeView } from "./treeChangeView.ts";

export interface ControlsView {
  status:
    | "Running"
    | "Paused by you"
    | "Paused: budget reached"
    | "Paused: the working tree changed"
    | "Paused: too few answers"
    | "Paused: the Synthesizer failed"
    | "Paused: interrupted when Quay stopped"
    | "Paused: folder not found"
    | "Paused: a save failed"
    | "Stopping…"
    | "Stopped"
    | "At the gate"
    | "Handed off"
    | "Plan saved"
    | "Discarded";
  /** Which of Pause and Resume applies, if either. A room paused at its budget goes on through the budget's own actions. The control bar offers Resume only for a pause by the operator; any other pause goes on from its band. */
  pause: "pause" | "resume" | null;
  /** Stop applies to a running or paused room, never at the gate. */
  canStop: boolean;
  interject: { enabled: boolean; hint: string };
  /** One line for each process tree still alive when the room was Stopped. */
  strays: string[];
  /** While the room is paused for a tree change: what changed, with View the change beside Resume and Stop. */
  treeChange: TreeChangeView | null;
}

/** A paused room's status, by why it paused. */
const PAUSED: Record<PauseReason, ControlsView["status"]> = {
  operator: "Paused by you",
  budget: "Paused: budget reached",
  treeChange: "Paused: the working tree changed",
  tooFewAnswers: "Paused: too few answers",
  synthesizerFailed: "Paused: the Synthesizer failed",
  interrupted: "Paused: interrupted when Quay stopped",
  folderNotFound: "Paused: folder not found",
  saveFailed: "Paused: a save failed",
};

/**
 * The phase, and its round, that follows `phase` in `round` in a room whose last round is
 * `lastRound`, its round cap or the extra round the operator granted at the gate, and that runs a
 * Debate when `debate` is set: the one a message sent now joins. Proposals goes to the Debate in a
 * debate room. After the Review of the last round that is the deadlock summary. Null during the
 * deadlock summary, which only the gate follows.
 */
function nextPhase(phase: Phase, round: number, lastRound: number, debate: boolean): [Phase, number] | null {
  switch (phase) {
    case "opening":
      return ["proposals", 0];
    case "proposals":
      return debate ? ["debate", 0] : ["synthesis", 1];
    case "debate":
      return ["synthesis", 1];
    case "synthesis":
      return ["review", round];
    case "review":
      return round >= lastRound ? ["deadlock", round] : ["synthesis", round + 1];
    case "deadlock":
      return null;
  }
}

export function controlsView(room: Room): ControlsView {
  // Pause, Resume, Stop and interjections apply to a running or paused room that isn't stopping
  const controllable = (room.status === "running" || room.status === "paused") && !room.stopping;
  const budgetPaused = room.status === "paused" && room.pauseReason === "budget";
  const joins = nextPhase(room.phase, room.round, room.roundLimit ?? room.setup.roundCap, room.setup.debate);
  // After a Review the room may go to its gate instead, and then the message joins no phase
  const unlessGate = room.phase === "review" ? ", if the room goes on. If it goes to its gate instead, no seat gets it." : ".";
  const hint = controllable
    ? room.goingToGate !== null
      ? "Off while the room goes to its gate."
      : joins
      ? `Joins ${cardTitle(...joins)}, at the start of every prompt${unlessGate}`
      : "Off during the deadlock summary: the room goes to its gate next."
    : room.stopping
      ? "Off while the room stops."
      : room.status === "atTheGate"
        ? "Off at the gate. To send the room feedback, use Another round."
        : "Off: the room is over.";
  return {
    status: room.stopping ? "Stopping…" : room.status === "paused" ? PAUSED[room.pauseReason ?? "operator"] : STATUS_WORDS[room.status],
    pause: !controllable || budgetPaused ? null : room.status === "paused" ? "resume" : "pause",
    canStop: controllable,
    interject: { enabled: controllable && joins !== null && room.goingToGate === null, hint },
    strays: strayLines(room),
    treeChange: pausedTreeChange(room),
  };
}

/** One line for each process tree Stop left alive in `room`. */
export function strayLines(room: Room): string[] {
  return room.strays.map(({ seatId, pid }) => `${seatName(room, seatId)}'s run, process id ${pid}, was still alive when the room stopped waiting for it after Stop.`);
}

/** What the working-tree check found, in words, while `room` is paused for it and not stopping; otherwise null. */
export function pausedTreeChange(room: Room): TreeChangeView | null {
  const change = room.status === "paused" && room.pauseReason === "treeChange" && !room.stopping ? room.treeChange : null;
  return change === null ? null : treeChangeView(change, cardTitle(change.phase, change.round), change.seatIds.map((id) => seatName(room, id)));
}
