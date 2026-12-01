// The line a Group chat stage tab shows for a room with a Codex seat on Windows: which Windows
// sandbox mode its Codex seats run under. The room manager read the mode from the operator's own
// Codex configuration when the room started; Quay never picks one.
import type { Room } from "./roomTypes.ts";

/** What each mode lets a Codex seat do, beyond running reading and analysis commands. */
const AFTER_MODE = {
  elevated: "",
  mxc: "",
  unelevated: " It stops them writing to the project, but a command they run can reach the network.",
} as const;

/**
 * The line for `room` on the platform `userAgent` names, or null when the room has no Codex seat
 * or Quay isn't on Windows, where a Codex seat runs with no Windows sandbox override.
 */
export function codexSandboxLine(room: Room, userAgent: string): string | null {
  if (!/Windows/i.test(userAgent)) return null;
  if (![...room.seats, room.synthesizer].some((seat) => seat.cli === "codex")) return null;
  const mode = room.codexWindowsSandbox;
  if (mode === null) return "Codex seats can't run commands until a Windows sandbox is set up for Codex. They still answer from their prompt.";
  return `Codex seats run commands in Codex's ${mode} Windows sandbox, the mode set up for Codex on this computer.${AFTER_MODE[mode]}`;
}
