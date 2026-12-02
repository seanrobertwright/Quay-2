// The band under a Group chat tab's control bar, worked out from the room alone: why the room isn't
// running, and the actions for it. A paused room's band says why it paused and offers the ways on;
// an ended room's band says how it ended and offers only what a room record can do. The room
// manager decides what each action does.
import { cardTitle } from "./phaseCards.ts";
import { pausedTreeChange, strayLines } from "./controlsView.ts";
import { listed, seatName } from "./roomLabels.ts";
import type { PauseReason, Room } from "./roomTypes.ts";
import { MAX_BUDGET } from "./setupForm.ts";
import { spendMeter } from "./spendMeter.ts";
import { formatUsd } from "./spendView.ts";

export type BandActionKind =
  | "resume"
  | "resumeRoom"
  | "viewChange"
  | "raiseBudget"
  | "goToGate"
  | "stop"
  | "newFrom"
  | "deleteRecord";

export interface BandAction {
  kind: BandActionKind;
  label: string;
  /** Whether the action is shown but can't be taken yet: Folder not found's Resume, until the folder is back. */
  off: boolean;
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

/** The words of each band action's button. */
export const BAND_LABELS: Record<BandActionKind, string> = {
  resume: "Resume",
  resumeRoom: "Resume the room",
  viewChange: "View the change",
  raiseBudget: "Raise the budget by 50%",
  goToGate: "Go to the gate now",
  stop: "Stop",
  newFrom: "New Group chat from this record",
  deleteRecord: "Delete record",
};

const action = (kind: BandActionKind, label = BAND_LABELS[kind], off = false): BandAction => ({ kind, label, off });

/**
 * `budgetUsd` raised by 50%, to the cent and at most `MAX_BUDGET`: the amount Raise the budget
 * names. It mirrors the room manager's `raised` in `budget.rs`, which decides the amount; the
 * table tests of both pin the same cases.
 */
export const raised = (budgetUsd: number) => Math.min(Math.round(budgetUsd * 150) / 100, MAX_BUDGET);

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

function pausedBand(room: Room, reason: PauseReason, folderFound: boolean | null): PauseBand {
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
      const view = pausedTreeChange(room);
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
      const raise = budget === null ? [] : [action("raiseBudget", `${BAND_LABELS.raiseBudget}, to ${formatUsd(raised(budget))}`)];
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
        `${room.saveError ?? "The save failed."} Replies that finish are held until Resume saves them; no new turn starts.`,
        [action("resume"), action("stop")],
      );
    case "folderNotFound":
      return band(
        "red",
        "Paused: folder not found.",
        folderFound
          ? `${room.folder} is back. Resume takes the room on from where it was; Stop works now.`
          : `${room.folder} isn't there. Resume is off until the folder is back; Stop works now.`,
        [action("resume", BAND_LABELS.resume, folderFound !== true), action("stop")],
      );
  }
}

const ENDED: Partial<Record<Room["status"], [string, string]>> = {
  stopped: ["Stopped.", "Running turns were killed and their partial replies thrown away. The transcript is kept."],
  planSaved: ["Plan saved.", "The plan was saved where you chose. No work started."],
  discarded: ["Discarded.", "The plan was discarded. No work started. The record is kept."],
  handedOff: ["Handed off.", "The approved plan went to a terminal. The record is kept."],
};

/**
 * The band of `room`, or null while it runs, stops, or waits at its gate. `folderFound` is whether
 * the room manager last found the room's folder, or null before it has been asked; it turns on the
 * Resume of a room paused as Folder not found.
 */
export function pauseBand(room: Room, folderFound: boolean | null = null): PauseBand | null {
  if (room.stopping) return null;
  if (room.status === "paused") return pausedBand(room, room.pauseReason ?? "operator", folderFound);
  const ended = ENDED[room.status];
  if (!ended) return null;
  return {
    tone: "muted",
    title: ended[0],
    says: ended[1],
    files: [],
    strays: room.status === "stopped" ? strayLines(room) : [],
    actions: [action("newFrom"), action("deleteRecord")],
  };
}
