// The New Group chat dialog's form as pure functions: a new form, the seat count, the limits line in
// its footer, the setup Start sends, and a form filled in from a room's record. The room manager
// parses every value again against its ranges, whatever the form allowed.
import type { Room } from "./roomTypes.ts";
import { seatCliLabel, type SeatCli } from "./seatClis.ts";
import { parseBudgetText } from "./spendView.ts";

/** A seat's CLI in the form: the team CLI, or an override. */
export type SeatChoice = SeatCli | "team";

/** One participant seat's row. `key` names the row for React and never changes. */
export interface SeatRow {
  key: string;
  perspective: string;
  cli: SeatChoice;
  /** The override's own flags. A seat on the team CLI takes the team's flags. */
  flags: string;
}

export interface SetupForm {
  problem: string;
  teamCli: SeatCli;
  teamFlags: string;
  synthesizer: { cli: SeatChoice; flags: string };
  seats: SeatRow[];
  /** The number fields as typed, so a value out of range stays visible until it is fixed. */
  roundCap: string;
  turnTimeout: string;
  /** Empty means No budget. */
  budget: string;
  /** Whether the room runs a Debate between Proposals and Synthesis 1. Off by default. */
  debate: boolean;
}

/** The fewest and the most participant seats a room has. */
export const MIN_SEATS = 2;
export const MAX_SEATS = 9;
/** The longest perspective a seat takes, in characters, as the backend's `MAX_PERSPECTIVE_CHARS`. */
export const MAX_PERSPECTIVE_CHARS = 80;
/** The round cap's default and range. */
export const DEFAULT_ROUND_CAP = 3;
export const MIN_ROUND_CAP = 1;
export const MAX_ROUND_CAP = 5;
/** The turn timeout's default and range, in minutes. */
export const DEFAULT_TURN_TIMEOUT = 10;
/**
 * The turn timeout's default while any seat, the Synthesizer included, runs on Codex: the turn
 * watch's `CODEX_STALL_OUTLASTED_MINUTES`, which outlasted every stalled Codex run seen. The
 * dialog's turn timeout test reads that constant, and fails when the two drift apart.
 */
export const CODEX_TURN_TIMEOUT = 12;
export const MIN_TURN_TIMEOUT = 2;
export const MAX_TURN_TIMEOUT = 30;
/** The room budget's default, and the most it can be set to, in dollars. The least is anything above $0. */
export const DEFAULT_BUDGET = 10;
export const MAX_BUDGET = 10_000;
/** The most seat runs in progress across every room: the worker pool. */
export const POOL_SIZE = 5;

/** The CLIs that report dollars. A seat on any other is unpriced. */
const PRICED: ReadonlySet<SeatCli> = new Set(["claude", "pig", "opencode"]);

/** A new form: two generalist seats on the team CLI `teamCli`, and every limit at its default. `newKey` names each row. */
export function newForm(teamCli: SeatCli, newKey: () => string): SetupForm {
  const row = (): SeatRow => ({ key: newKey(), perspective: "", cli: "team", flags: "" });
  return {
    problem: "",
    teamCli,
    teamFlags: "",
    synthesizer: { cli: "team", flags: "" },
    seats: [row(), row()],
    roundCap: String(DEFAULT_ROUND_CAP),
    turnTimeout: String(DEFAULT_TURN_TIMEOUT),
    budget: String(DEFAULT_BUDGET),
    debate: false,
  };
}

/** `form` with `count` participant seats, held from 2 to 9: rows already set are kept, and new ones are generalists on the team CLI, keyed by `newKey` with their place. */
export function resizeSeats(form: SetupForm, count: number, newKey: (at: number) => string): SetupForm {
  const wanted = Math.min(MAX_SEATS, Math.max(MIN_SEATS, Math.trunc(count)));
  const seats = form.seats.slice(0, wanted);
  for (let at = seats.length; at < wanted; at++) seats.push({ key: newKey(at), perspective: "", cli: "team", flags: "" });
  return { ...form, seats };
}

/** The CLI a seat or the Synthesizer runs on: its override, or the team CLI. */
export function cliOf(form: SetupForm, choice: SeatChoice): SeatCli {
  return choice === "team" ? form.teamCli : choice;
}

/** The turn timeout `form` defaults to, in minutes: `CODEX_TURN_TIMEOUT` when any seat or the Synthesizer runs on Codex, else `DEFAULT_TURN_TIMEOUT`. */
export function defaultTurnTimeout(form: SetupForm): number {
  const clis = [...form.seats.map((s) => cliOf(form, s.cli)), cliOf(form, form.synthesizer.cli)];
  return clis.includes("codex") ? CODEX_TURN_TIMEOUT : DEFAULT_TURN_TIMEOUT;
}

/** `text` read as a whole number from `min` to `max`, or null. */
function wholeIn(text: string, min: number, max: number): number | null {
  if (!/^\s*\d+\s*$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

/**
 * The room budget `text` sets, read by the tab's budget editor's rule, `parseBudgetText`: null
 * for No budget when it is empty, or a dollar amount above $0 and at most `MAX_BUDGET`. Any other
 * text is refused with the reason to show.
 */
function readBudget(text: string): { ok: true; usd: number | null } | { ok: false; reason: string } {
  if (text.trim() === "") return { ok: true, usd: null };
  const parsed = parseBudgetText(text);
  if (!parsed.ok) return parsed;
  if (parsed.usd > 0 && parsed.usd <= MAX_BUDGET) return parsed;
  return {
    ok: false,
    reason: `The room budget is more than $0 and at most $${MAX_BUDGET.toLocaleString("en-US")}, or empty for No budget.`,
  };
}

/** The budget `text` sets: null for No budget, a number in its range, or undefined when `readBudget` refuses it. */
export function budgetOf(text: string): number | null | undefined {
  const read = readBudget(text);
  return read.ok ? read.usd : undefined;
}

function dollars(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

/**
 * The most turns a room of `p` participants with a round cap of `rounds` runs before its gate: the
 * Proposals, a Synthesis and `p` Reviews per round, then one deadlock summary, and with the Debate
 * round on, one Debate turn per participant.
 */
export function mostTurns(p: number, rounds: number, debate: boolean): number {
  return (debate ? 2 * p : p) + rounds * (p + 1) + 1;
}

/**
 * The limits line in the dialog's footer: the most turns the room can run before its gate, the
 * rounds, whether the debate is on, the worker pool, the budget, and how many of its seats, the
 * Synthesizer included, are unpriced. A limit not set within its range is left out. It never
 * estimates dollars or time.
 */
export function limitsLine(form: SetupForm): string {
  const p = form.seats.length;
  const rounds = wholeIn(form.roundCap, MIN_ROUND_CAP, MAX_ROUND_CAP);
  const budget = budgetOf(form.budget);
  const clis = [...form.seats.map((s) => cliOf(form, s.cli)), cliOf(form, form.synthesizer.cli)];
  const unpriced = clis.filter((cli) => !PRICED.has(cli)).length;
  const parts: string[] = [];
  if (rounds !== null) {
    parts.push(`Up to ${mostTurns(p, rounds, form.debate)} turns`, `${rounds} ${rounds === 1 ? "round" : "rounds"}`);
  }
  if (form.debate) parts.push("debate on");
  parts.push(`${POOL_SIZE} runs at a time`);
  if (budget === null) parts.push("no budget");
  else if (budget !== undefined) parts.push(`${dollars(budget)} budget`);
  parts.push(`${unpriced} of ${clis.length} seats unpriced`);
  return parts.join(" · ");
}

/** The setup Start sends, which the room manager parses: every seat on its own CLI and flags, the team's where it takes the team default. */
export interface SetupPayload {
  problem: string;
  participants: { cli: SeatCli; perspective: string; flags: string }[];
  synthesizer: { cli: SeatCli; flags: string };
  roundCap: number;
  turnTimeoutMinutes: number;
  /** Null for No budget. */
  budget: number | null;
  debate: boolean;
}

/** `form` as the setup Start sends. Call it once `startBlocker` finds nothing in the way. */
export function setupOf(form: SetupForm): SetupPayload {
  const resolve = (choice: SeatChoice, flags: string) =>
    choice === "team" ? { cli: form.teamCli, flags: form.teamFlags.trim() } : { cli: choice, flags: flags.trim() };
  return {
    problem: form.problem.trim(),
    participants: form.seats.map((s) => ({ ...resolve(s.cli, s.flags), perspective: s.perspective.trim() })),
    synthesizer: resolve(form.synthesizer.cli, form.synthesizer.flags),
    roundCap: Number(form.roundCap),
    turnTimeoutMinutes: Number(form.turnTimeout),
    budget: budgetOf(form.budget) ?? null,
    debate: form.debate,
  };
}

/** The CLIs that can't run a seat in the dialog's folder, each with why the backend gave. */
export type OffReasons = ReadonlyMap<SeatCli, string>;

/** No CLI off: before the backend has said, or with no folder. */
export const NO_OFF_REASONS: OffReasons = new Map();

/**
 * Why Start can't go yet, or null when it can: a missing problem, a limit out of its range, or a CLI
 * that isn't in `installed` or is in `offReasons`, which can't run a seat in the dialog's folder. The
 * team CLI is checked first, then each seat in order, then the Synthesizer.
 */
export function startBlocker(
  form: SetupForm,
  installed: ReadonlySet<SeatCli>,
  offReasons: OffReasons = NO_OFF_REASONS,
): string | null {
  if (!form.problem.trim()) return "Write the problem for the room to work on.";
  if (wholeIn(form.roundCap, MIN_ROUND_CAP, MAX_ROUND_CAP) === null)
    return `The round cap is a whole number of rounds from ${MIN_ROUND_CAP} to ${MAX_ROUND_CAP}.`;
  if (wholeIn(form.turnTimeout, MIN_TURN_TIMEOUT, MAX_TURN_TIMEOUT) === null)
    return `The turn timeout is a whole number of minutes from ${MIN_TURN_TIMEOUT} to ${MAX_TURN_TIMEOUT}.`;
  const budget = readBudget(form.budget);
  if (!budget.ok) return budget.reason;
  const choices: [SeatCli, string][] = [
    [form.teamCli, "team CLI"],
    ...form.seats.map((s, i): [SeatCli, string] => [cliOf(form, s.cli), `CLI for seat ${i + 1}`]),
    [cliOf(form, form.synthesizer.cli), "CLI for the Synthesizer"],
  ];
  for (const [cli, where] of choices) {
    if (!installed.has(cli)) return `${seatCliLabel(cli)} isn't installed: pick another ${where}.`;
    const off = offReasons.get(cli);
    if (off !== undefined) return `${seatCliLabel(cli)} can't run a seat in this folder (${off}): pick another ${where}.`;
  }
  return null;
}

type RoomSeat = Room["seats"][number];

/**
 * A form filled in from `room`'s record, for New Group chat from this record: its problem, its seats
 * with their perspectives, CLIs and flags, and its limits, with the budget as the room last had it.
 * The team CLI is the CLI and flags most participants ran on, the first seat's on a tie, and every
 * seat on it, the Synthesizer included, takes the team default. Nothing else of the room is carried
 * over, so the new room starts with new CLI sessions.
 */
export function formFromRoom(room: Room, newKey: () => string): SetupForm {
  const flagsOf = (seat: RoomSeat) => seat.flags.join(" ");
  const choiceKey = (seat: RoomSeat) => `${seat.cli} ${flagsOf(seat)}`;
  const counts = new Map<string, number>();
  for (const seat of room.seats) counts.set(choiceKey(seat), (counts.get(choiceKey(seat)) ?? 0) + 1);
  const count = (seat: RoomSeat) => counts.get(choiceKey(seat)) ?? 0;
  const team: RoomSeat | undefined = room.seats.reduce<RoomSeat | undefined>(
    (best, seat) => (best === undefined || count(seat) > count(best) ? seat : best),
    undefined,
  );
  const teamKey = team ? choiceKey(team) : null;
  const choice = (seat: RoomSeat): { cli: SeatChoice; flags: string } =>
    choiceKey(seat) === teamKey ? { cli: "team", flags: "" } : { cli: seat.cli, flags: flagsOf(seat) };
  return {
    problem: room.setup.problem,
    teamCli: team?.cli ?? room.synthesizer.cli,
    teamFlags: team ? flagsOf(team) : "",
    synthesizer: choice(room.synthesizer),
    seats: room.seats.map((seat) => ({ key: newKey(), perspective: seat.perspective ?? "", ...choice(seat) })),
    roundCap: String(room.setup.roundCap),
    turnTimeout: String(room.setup.turnTimeoutMinutes),
    budget: room.budgetUsd === null ? "" : String(room.budgetUsd),
    debate: room.setup.debate,
  };
}
