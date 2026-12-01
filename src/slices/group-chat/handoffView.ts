// What Approve and start work's picker offers, and the Handed off line a record shows, worked out
// from the room alone. The room manager decides and refuses again; these only say what to offer.
import { seatName } from "./roomLabels.ts";
import type { Room } from "./roomTypes.ts";
import { seatCliLabel, type SeatCli } from "./seatClis.ts";
import type { PermissionMode } from "../terminal/types.ts";
import { neverAsksBeforeTools, takesLaunchPrompt } from "../terminal/types.ts";

export interface HandoffTarget {
  key: "terminal" | "machina";
  label: string;
  description: string;
  enabled: boolean;
  selected: boolean;
  /** Why the target is off, when it is. */
  reason: string | null;
}

export interface HandoffSeat {
  id: string;
  /** The seat's name and its CLI. */
  label: string;
  cli: SeatCli;
  enabled: boolean;
  /** Whether it resumes the seat's session, or why the seat can't take the handoff. */
  note: string;
}

export interface HandoffPicker {
  targets: HandoffTarget[];
  /** The Synthesizer first, then the participants in seat order. */
  seats: HandoffSeat[];
  /** The Synthesizer, or the first seat that can take the handoff when it can't; null when none can. */
  defaultSeat: string | null;
}

/** Why Submit as Machina work orders is off. */
export const MACHINA_LATER = "Off: Submit as Machina work orders is not built yet.";
/**
 * Why a seat on Antigravity can't take the handoff, shown beside that seat: the room manager's refusal
 * without its "Pick a seat on another CLI.", since the picker already lists the other seats.
 */
export const NO_LAUNCH_PROMPT = "Antigravity takes no first message on its command line, so Quay can't give it the brief.";

const RESUMES = "Resumes its session from the deliberation";
const FRESH = "Has no session to resume: starts fresh with the transcript";

/** The picker Approve and start work opens for `room`. */
export function handoffPicker(room: Room): HandoffPicker {
  const seats = [room.synthesizer, ...room.seats].map((seat): HandoffSeat => {
    const enabled = takesLaunchPrompt(seat.cli);
    return {
      id: seat.id,
      label: `${seat.name} (${seatCliLabel(seat.cli)})`,
      cli: seat.cli,
      enabled,
      note: !enabled ? NO_LAUNCH_PROMPT : seat.sessionId ? RESUMES : FRESH,
    };
  });
  return {
    targets: [
      {
        key: "terminal",
        label: "Run in one terminal",
        description: "One terminal in the room's folder resumes a seat's session and gets the whole plan.",
        enabled: true,
        selected: true,
        reason: null,
      },
      {
        key: "machina",
        label: "Submit as Machina work orders",
        description: "The Work breakdown becomes work orders you review before they run in isolated worktrees.",
        enabled: false,
        selected: false,
        reason: MACHINA_LATER,
      },
    ],
    seats,
    defaultSeat: seats.find((seat) => seat.enabled)?.id ?? null,
  };
}

export interface PermissionModes {
  /** Quay's launch modes the terminal can take; none for a CLI that never asks before a tool call. */
  options: { mode: PermissionMode; label: string }[];
  /** What a new terminal of the CLI gets from a handoff: Interactive Approvals, never Skip. */
  defaultMode: PermissionMode;
  /** Why there is no choice, for a CLI that never asks. */
  note: string | null;
}

/** The permission modes a handoff terminal on `cli` offers. */
export function permissionModes(cli: SeatCli): PermissionModes {
  if (neverAsksBeforeTools(cli)) {
    return {
      options: [],
      defaultMode: "normal",
      note: `${seatCliLabel(cli)} never asks before a tool call, so it has no Interactive Approvals mode and no Skip to choose.`,
    };
  }
  return {
    options: [
      { mode: "normal", label: "Interactive Approvals" },
      { mode: "skip", label: "Skip Permissions" },
    ],
    defaultMode: "normal",
    note: null,
  };
}

export interface HandedOffLine {
  text: string;
  /** The terminal the line focuses, while it is open. */
  terminalId: string | null;
  note: string;
}

/** A Handed off room's line, given the name of each open terminal by id; null for any other room. */
export function handedOffLine(room: Room, terminalName: (id: string) => string | null): HandedOffLine | null {
  if (room.status !== "handedOff" || !room.handoff) return null;
  const { terminalId, seatId, resumed, transcriptPath } = room.handoff.target;
  const name = terminalName(terminalId);
  // The Synthesizer is named as a role, a participant by its own name
  const seat = seatId === room.synthesizer.id ? "the Synthesizer" : seatName(room, seatId);
  return {
    text: name !== null ? `Handed off to ${name}` : "Handed off to a terminal that has since closed",
    terminalId: name !== null ? terminalId : null,
    note: resumed
      ? `It resumed ${seat}'s session from the deliberation.`
      : `The deliberation's session was lost: ${seat}'s terminal started fresh, pointed at the transcript at ${transcriptPath ?? "the room's folder"}.`,
  };
}
