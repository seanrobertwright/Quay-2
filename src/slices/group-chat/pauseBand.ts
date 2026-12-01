// The band under a Group chat tab's control bar, worked out from the room alone: why the room isn't
// running, and the actions for it. A paused room's band says why it paused and offers the ways on;
// an ended room's band says how it ended and offers only what a room record can do. The room
// manager decides what each action does.
import { cardTitle } from "./phaseCards.ts";
import { controlsView } from "./controlsView.ts";
import { seatName } from "./roomLabels.ts";
import type { PauseReason, Room } from "./roomTypes.ts";
import { spendMeter } from "./spendMeter.ts";
import { formatUsd } from "./spendView.ts";
import { treeChangeView } from "./treeChangeView.ts";

export type BandActionKind =
  | "resume"
  | "resumeRoom"
  | "tryAgain"
  | "viewChange"
  | "raiseBudget"
  | "goToGate"
  | "stop"
  | "newFrom"
  | "deleteRecord";

export interface BandAction {
  kind: BandActionKind;
  label: string;
}

export interface PauseBand {
  /** Amber for a pause, red for what went wrong, muted for a room that is over. */
  tone: "amber" | "red" | "muted";
  title: string;
  says: string;
  /** The changed paths of a tree change, with a last line counting those not listed. */
  files: string[];
  /** One line for each process tree Stop left alive. */
  strays: string[];
  actions: BandAction[];
}

const LABELS: Record<BandActionKind, string> = {
  resume: "Resume",
  resumeRoom: "Resume the room",
  tryAgain: "Try again",
  viewChange: "View the change",
  raiseBudget: "Raise the budget by 50%",
  goToGate: "Go to the gate now",
  stop: "Stop",
  newFrom: "New Group chat from this record",
  deleteRecord: "Delete record",
};

const action = (kind: BandActionKind, label = LABELS[kind]): BandAction => ({ kind, label });

/** The highest room budget the room manager takes, in dollars. */
const MAX_BUDGET_USD = 10_000;

/** `budgetUsd` raised by 50%, to the cent, as the room manager raises it. */
const raised = (budgetUsd: number) => Math.min(Math.round(budgetUsd * 150) / 100, MAX_BUDGET_USD);

/** "A", "A and B", "A, B and C". */
function listed(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The names of the seats that sat out the room's current phase. */
function satOut(room: Room): string[] {
  const ids = room.transcript.flatMap((entry) => (entry.kind === "satOut" && entry.phase === room.phase && entry.round === room.round ? [entry.seatId] : []));
  return [...new Set(ids)].map((id) => seatName(room, id));
}

/** Why the Synthesizer's last run in the room's current phase failed, or null. */
function synthesizerFailure(room: Room): string | null {
  const failures = room.transcript.filter(
    (entry) => entry.kind === "failed" && entry.seatId === room.synthesizer.id && entry.phase === room.phase && entry.round === room.round,
  );
  const last = failures[failures.length - 1];
  return last?.kind === "failed" ? last.reason : null;
}

function pausedBand(room: Room, reason: PauseReason): PauseBand {
  const phase = cardTitle(room.phase, room.round);
  const band = (tone: PauseBand["tone"], title: string, says: string, actions: BandAction[], files: string[] = []): PauseBand => ({
    tone,
    title,
    says,
    files,
    strays: [],
    actions,
  });
  switch (reason) {
    case "operator":
      return band(
        "amber",
        "Paused by you.",
        "Running turns finish and their replies are kept. No new turn starts. A message you send joins the next phase.",
        [action("resume")],
      );
    case "treeChange": {
      const change = room.treeChange;
      const view = change && treeChangeView(change, cardTitle(change.phase, change.round), change.seatIds.map((id) => seatName(room, id)));
      return band(
        "red",
        "Paused: the working tree changed.",
        view?.says ?? "The working tree changed. Deliberation is read-only, so the room paused.",
        [action("viewChange"), action("resumeRoom"), action("stop")],
        view?.files ?? [],
      );
    }
    case "budget": {
      const { spent } = spendMeter(room);
      const budget = room.budgetUsd;
      const raise = budget === null ? [] : [action("raiseBudget", `${LABELS.raiseBudget}, to ${formatUsd(raised(budget))}`)];
      return band(
        "amber",
        `Paused: the room budget is reached, ${spent} of ${budget === null ? "no budget" : formatUsd(budget)}.`,
        "Turns that were already running finish and their replies are kept. No new turn starts.",
        [...raise, action("goToGate"), action("stop")],
      );
    }
    case "tooFewAnswers": {
      const out = satOut(room);
      return band(
        "red",
        "Paused: too few seats answered.",
        `Fewer than 2 participants answered ${phase}.${out.length > 0 ? ` Sat out: ${listed(out)}.` : ""} Resume runs their turns again.`,
        [action("resume"), action("stop")],
      );
    }
    case "synthesizerFailed": {
      const failure = synthesizerFailure(room);
      return band(
        "red",
        "Paused: the Synthesizer failed.",
        `The Synthesizer's turn in ${phase} failed twice${failure ? `: ${failure}` : "."} Resume runs it again.`,
        [action("resume"), action("stop")],
      );
    }
    case "interrupted": {
      const cut = room.cutOffSeatIds.map((id) => seatName(room, id));
      const says =
        cut.length > 0
          ? `Quay stopped while ${phase} ran. Cut off: ${listed(cut)}. Resume checks the working tree, then runs those turns again.`
          : `Quay stopped while ${phase} ran. No turn was cut off. Resume checks the working tree first.`;
      return band("red", "Paused: interrupted when Quay stopped.", says, [action("resume"), action("stop")]);
    }
    case "saveFailed":
      return band(
        "red",
        "Paused: Quay couldn't save the room.",
        `${room.saveError ?? "The save failed."} Replies that finish are held until Try again saves them; no new turn starts.`,
        [action("tryAgain"), action("stop")],
      );
    case "folderNotFound":
      return band("red", "Paused: folder not found.", `${room.folder} isn't there. Resume works once the folder is back; Stop works now.`, [
        action("resume"),
        action("stop"),
      ]);
  }
}

const ENDED: Partial<Record<Room["status"], [string, string]>> = {
  stopped: ["Stopped.", "Running turns were killed and their partial replies thrown away. The transcript is kept."],
  planSaved: ["Plan saved.", "The plan was saved where you chose. No work started."],
  discarded: ["Discarded.", "The plan was discarded. No work started. The record is kept."],
};

/** The band of `room`, or null while it runs, stops, or waits at its gate. */
export function pauseBand(room: Room): PauseBand | null {
  if (room.stopping) return null;
  if (room.status === "paused") return pausedBand(room, room.pauseReason ?? "operator");
  const ended = ENDED[room.status];
  if (!ended) return null;
  return {
    tone: "muted",
    title: ended[0],
    says: ended[1],
    files: [],
    strays: room.status === "stopped" ? controlsView(room).strays : [],
    actions: [action("newFrom"), action("deleteRecord")],
  };
}
