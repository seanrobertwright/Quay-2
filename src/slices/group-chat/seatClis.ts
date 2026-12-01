// The CLIs a Group chat seat can run on, as the tab offers them. The ids are the ones the room
// manager accepts and saves; the backend parses every seat's CLI again, whatever the tab sent.

/** Each CLI a seat can run on, in the order the tab offers them. */
export const SEAT_CLIS = [
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "pig", label: "PiG" },
  { id: "opencode", label: "OpenCode" },
  { id: "antigravity", label: "Antigravity" },
] as const;

export type SeatCli = (typeof SEAT_CLIS)[number]["id"];

/** Every seat CLI's id, for the parse of a room at the boundary. */
export const SEAT_CLI_IDS = SEAT_CLIS.map((cli) => cli.id) as [SeatCli, ...SeatCli[]];

/** The name a seat CLI is shown by. */
export function seatCliLabel(id: SeatCli): string {
  return SEAT_CLIS.find((cli) => cli.id === id)?.label ?? id;
}
