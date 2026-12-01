// The line that says, on Windows, which Windows sandbox mode Codex seats run under: on a Group chat
// stage tab for a room with a Codex seat, and in the New Group chat dialog once a Codex seat is
// chosen. The room manager reads the mode from the operator's own Codex configuration; Quay never
// picks one.
import type { Room, WindowsSandboxMode } from "./roomTypes.ts";
import type { SeatCli } from "./seatClis.ts";

/** What each mode lets a Codex seat do, beyond running reading and analysis commands. */
const AFTER_MODE = {
  elevated: "",
  mxc: "",
  unelevated: " It stops them writing to the project, but a command they run can reach the network.",
} as const;

/**
 * The line for seats on `clis` under `mode`, on the platform `userAgent` names, or null when no
 * seat is on Codex or Quay isn't on Windows, where a Codex seat runs with no Windows sandbox
 * override.
 */
export function codexSandboxChoiceLine(clis: readonly SeatCli[], mode: WindowsSandboxMode | null, userAgent: string): string | null {
  if (!/Windows/i.test(userAgent)) return null;
  if (!clis.includes("codex")) return null;
  if (mode === null) return "Codex seats can't run commands until a Windows sandbox is set up for Codex. They still answer from their prompt.";
  return `Codex seats run commands in Codex's ${mode} Windows sandbox, the mode set up for Codex on this computer.${AFTER_MODE[mode]}`;
}

/** The line for `room`, under the mode it saved when it started, on the platform `userAgent` names. */
export function codexSandboxLine(room: Room, userAgent: string): string | null {
  const clis = [...room.seats, room.synthesizer].map((seat) => seat.cli);
  return codexSandboxChoiceLine(clis, room.codexWindowsSandbox, userAgent);
}
