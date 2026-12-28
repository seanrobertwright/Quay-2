// What Approve and start work's picker offers, and the Handed off line a record shows, worked out
// from the room alone. The room manager decides and refuses again; these only say what to offer.
import { seatName } from "./roomLabels.ts";
import type { Room } from "./roomTypes.ts";
import { seatCliLabel, type SeatCli } from "./seatClis.ts";
import type { PermissionMode } from "../terminal/types.ts";
import { neverAsksBeforeTools, takesLaunchPrompt } from "../terminal/types.ts";
import { FACTORY_CHECKING, type FactoryReadiness } from "./workOrdersView.ts";

export interface HandoffTarget {
  key: "terminal" | "machina";
  label: string;
  description: string;
  enabled: boolean;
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
  /**
   * The first seat, the Synthesizer first, that can take the handoff and whose CLI has an
   * Interactive Approvals mode; the first that can take it when none has one; null when none can.
   */
  defaultSeat: string | null;
}

/** Why Submit as Machina work orders is off while the repository's factory config is being checked. */
export const MACHINA_CHECKING = "Off until Quay has checked this repository's factory config.";
/**
 * Why a seat on Antigravity can't take the handoff, shown beside that seat: the room manager's refusal
 * without its "Pick a seat on another CLI.", since the picker already lists the other seats.
 */
export const NO_LAUNCH_PROMPT = "Antigravity takes no first message on its command line, so Quay can't give it the brief.";

const RESUMES = "Resumes its session from the deliberation";
const FRESH = "Has no session to resume: starts fresh with the transcript";

/**
 * The picker Approve and start work opens for `room`, whose repository's factory config is as
 * `factory` says: the Machina target is on only once it is approved.
 */
export function handoffPicker(room: Room, factory: FactoryReadiness = FACTORY_CHECKING): HandoffPicker {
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
        reason: null,
      },
      {
        key: "machina",
        label: "Submit as Machina work orders",
        description: "The Work breakdown becomes work orders you review before they run in isolated worktrees.",
        enabled: factory.state === "ready",
        reason: factory.state === "ready" ? null : factory.state === "off" ? factory.reason : MACHINA_CHECKING,
      },
    ],
    seats,
    // A CLI that never asks before a tool call would start the handoff with no approvals, as Skip would
    defaultSeat: (seats.find((seat) => seat.enabled && !neverAsksBeforeTools(seat.cli)) ?? seats.find((seat) => seat.enabled))?.id ?? null,
  };
}

/**
 * The seat CLIs that may ask whether to trust a folder before their session starts, and that a
 * handoff terminal can run: the same CLIs as Rust's `TrustQuestion::of` in
 * `src-tauri/src/slices/pty/trust_question.rs`. Antigravity also asks, but an Antigravity seat
 * can't take the handoff.
 */
const ASKS_TRUST: readonly SeatCli[] = ["claude", "codex", "pig"];

/**
 * The note under the seat choice for a handoff terminal on `cli`: its CLI may first ask whether to
 * trust the room's folder, which the operator answers in the terminal, since Quay never does. Null
 * for a CLI that asks no such question.
 */
export function trustQuestionNote(cli: SeatCli): string | null {
  return ASKS_TRUST.includes(cli) ? `${seatCliLabel(cli)} may first ask whether to trust the room's folder. Answer it in the terminal.` : null;
}

export interface PermissionModes {
  /** Quay's launch modes the terminal can take; none for a CLI that never asks before a tool call. */
  options: { mode: PermissionMode; label: string }[];
  /** What a handoff terminal of the CLI gets when its project remembers no other: Interactive Approvals. */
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
  /** The work orders the line opens in the Workflows panel, for a room handed off to them. */
  workOrderIds: string[] | null;
  note: string;
}

/** A Handed off room's line, given the name of each open terminal by id; null for any other room. */
export function handedOffLine(room: Room, terminalName: (id: string) => string | null): HandedOffLine | null {
  if (room.status !== "handedOff" || !room.handoff) return null;
  const { target } = room.handoff;
  if (target.kind === "workOrders") {
    const count = target.workOrderIds.length;
    return {
      text: `Handed off to ${count} Machina work order${count === 1 ? "" : "s"}`,
      terminalId: null,
      workOrderIds: target.workOrderIds,
      note: "Their progress is in the Workflows panel and the Run view, not here.",
    };
  }
  const { terminalId, seatId, resumed, transcriptPath } = target;
  const name = terminalName(terminalId);
  // The Synthesizer is named as a role, a participant by its own name
  const seat = seatId === room.synthesizer.id ? "the Synthesizer" : seatName(room, seatId);
  return {
    text: name !== null ? `Handed off to ${name}` : "Handed off to a terminal that has since closed",
    terminalId: name !== null ? terminalId : null,
    workOrderIds: null,
    note: resumed
      ? `It resumed ${seat}'s session from the deliberation.`
      : `The deliberation's session was lost: ${seat}'s terminal started fresh, pointed at the transcript at ${transcriptPath ?? "the room's folder"}.`,
  };
}
