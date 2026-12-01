// The Group chat tab's controls, worked out from the room alone: the room's status in words, Pause
// or Resume, Stop, the interject box and the phase a message joins, and the process trees Stop left
// alive. The room manager decides; these only say what to offer.
import { seatName } from "./roomLabels.ts";
import type { Phase, Room } from "./roomTypes.ts";
import { phaseHeading } from "./streamView.ts";

export interface ControlsView {
  status: "Running" | "Paused by you" | "Stopping…" | "Stopped" | "At the gate" | "Discarded";
  /** Which of Pause and Resume the tab offers, if either. */
  pause: "pause" | "resume" | null;
  /** Stop applies to a running or paused room, never at the gate. */
  canStop: boolean;
  interject: { enabled: boolean; hint: string };
  /** One line for each process tree still alive when the room was Stopped. */
  strays: string[];
}

const STATUS: Record<Room["status"], ControlsView["status"]> = {
  running: "Running",
  paused: "Paused by you",
  atTheGate: "At the gate",
  discarded: "Discarded",
  stopped: "Stopped",
};

/** The phase, and its round, that follows `phase` in `round`: the one a message sent now joins. */
function nextPhase(phase: Phase, round: number): [Phase, number] {
  switch (phase) {
    case "opening":
      return ["proposals", 0];
    case "proposals":
      return ["synthesis", 1];
    case "synthesis":
      return ["review", round];
    case "review":
      return ["synthesis", round + 1];
  }
}

export function controlsView(room: Room): ControlsView {
  const live = (room.status === "running" || room.status === "paused") && !room.stopping;
  const hint = live
    ? `Joins ${phaseHeading(...nextPhase(room.phase, room.round))}, at the start of every prompt.`
    : room.stopping
      ? "Off while the room stops."
      : room.status === "atTheGate"
        ? "Off at the gate."
        : "Off: the room is over.";
  return {
    status: room.stopping ? "Stopping…" : STATUS[room.status],
    pause: !live ? null : room.status === "paused" ? "resume" : "pause",
    canStop: live,
    interject: { enabled: live, hint },
    strays: room.strays.map(({ seatId, pid }) => `${seatName(room, seatId)}'s run, process id ${pid}, was still alive 5 seconds after Stop.`),
  };
}
