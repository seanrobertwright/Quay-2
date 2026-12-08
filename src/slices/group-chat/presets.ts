// Group chat presets as pure functions: the built-in presets, a form filled in from a preset, the
// draft Save this team as a preset sends, and the parse of the operator's presets the store
// returns. Group chat presets are their own catalog: they share no store and no launcher with the
// swarm presets.
import { SEAT_CLI_IDS, type SeatCli } from "./seatClis.ts";
import {
  budgetOf,
  DEFAULT_BUDGET,
  DEFAULT_ROUND_CAP,
  DEFAULT_TURN_TIMEOUT,
  startBlocker,
  type SeatChoice,
  type SetupForm,
} from "./setupForm.ts";

/** The longest preset name, in characters, as the preset store's `MAX_TITLE_CHARS`; `length_limits_match_the_dialog` fails when they drift apart. */
export const MAX_PRESET_TITLE_CHARS = 80;
/** The longest preset description, in characters, as the preset store's `MAX_DESCRIPTION_CHARS`. */
export const MAX_PRESET_DESCRIPTION_CHARS = 200;

/** One participant seat of a preset: its perspective, blank for a generalist, and its CLI, the team default or an override with its own flags. */
export interface PresetSeat {
  perspective: string;
  cli: SeatChoice;
  flags: string;
}

/**
 * A Group chat preset: a title, a description, the seats with their perspectives, the CLI defaults,
 * the round cap, turn timeout and room budget, and the Debate round. It has no stage layout and no
 * role prompts.
 */
export interface GroupChatPreset {
  id: string;
  title: string;
  description: string;
  seats: PresetSeat[];
  /** The team CLI and its flags. A built-in preset has none, and keeps the team CLI the dialog has. */
  team: { cli: SeatCli; flags: string } | null;
  synthesizer: { cli: SeatChoice; flags: string };
  roundCap: number;
  turnTimeoutMinutes: number;
  /** Null for No budget. */
  budgetUsd: number | null;
  /** Whether the room runs a Debate between Proposals and Synthesis 1. */
  debate: boolean;
  builtIn: boolean;
}

/** A built-in preset: generalist CLIs, every seat on the team default, every limit at its default, and the Debate round off. */
function builtIn(id: string, title: string, description: string, perspectives: string[]): GroupChatPreset {
  return {
    id,
    title,
    description,
    seats: perspectives.map((perspective) => ({ perspective, cli: "team", flags: "" })),
    team: null,
    synthesizer: { cli: "team", flags: "" },
    roundCap: DEFAULT_ROUND_CAP,
    turnTimeoutMinutes: DEFAULT_TURN_TIMEOUT,
    budgetUsd: DEFAULT_BUDGET,
    debate: false,
    builtIn: true,
  };
}

/**
 * The built-in presets, from the spec's "Details fixed while assembling". The preset store refuses
 * each title for a preset of the operator's own; its `BUILTIN_PRESET_TITLES` test fails when the two
 * lists drift apart.
 */
export const BUILTIN_PRESETS: readonly GroupChatPreset[] = [
  builtIn("codebase-review", "Codebase Review", "Reviews one change from every side", [
    "Architecture",
    "Security",
    "Performance",
    "Testing",
    "Maintainability",
  ]),
  builtIn("architecture-review", "Architecture Review", "Weighs a design before it is built", [
    "Simplicity",
    "Scalability",
    "Failure modes",
    "Migration path",
  ]),
  builtIn("bug-triage", "Bug Triage", "Finds why a bug happens and what a fix risks", ["Reproduction", "Root cause", "Regression risk"]),
];

/**
 * `form` filled in from `preset`: its seats with their perspectives and CLIs, its Synthesizer, its
 * limits, its Debate round, and its team CLI and flags when it has them. The problem is kept, and
 * each seat row gets a new key from `newKey`.
 */
export function formFromPreset(form: SetupForm, preset: GroupChatPreset, newKey: () => string): SetupForm {
  return {
    ...form,
    teamCli: preset.team?.cli ?? form.teamCli,
    teamFlags: preset.team?.flags ?? form.teamFlags,
    synthesizer: { ...preset.synthesizer },
    seats: preset.seats.map((seat) => ({ key: newKey(), ...seat })),
    roundCap: String(preset.roundCap),
    turnTimeout: String(preset.turnTimeoutMinutes),
    budget: preset.budgetUsd === null ? "" : String(preset.budgetUsd),
    debate: preset.debate,
  };
}

/** What Save this team as a preset sends, which the preset store parses again: a preset without an id. A seat or Synthesizer with no CLI takes the team default. */
export interface PresetDraft {
  title: string;
  description: string;
  seats: { perspective: string; cli: SeatCli | null; flags: string }[];
  teamCli: SeatCli;
  teamFlags: string;
  synthesizer: { cli: SeatCli | null; flags: string };
  roundCap: number;
  turnTimeoutMinutes: number;
  /** Null for No budget. */
  budgetUsd: number | null;
  debate: boolean;
}

/** The team in `form` as a preset named `title`: its seats, its CLI defaults, its limits and its Debate round. The problem isn't saved. Call it once `saveBlocker` finds nothing in the way. */
export function presetDraftOf(form: SetupForm, title: string, description: string): PresetDraft {
  const own = (choice: SeatChoice, flags: string) => (choice === "team" ? { cli: null, flags: "" } : { cli: choice, flags: flags.trim() });
  return {
    title: title.trim(),
    description: description.trim(),
    seats: form.seats.map((seat) => ({ perspective: seat.perspective.trim(), ...own(seat.cli, seat.flags) })),
    teamCli: form.teamCli,
    teamFlags: form.teamFlags.trim(),
    synthesizer: own(form.synthesizer.cli, form.synthesizer.flags),
    roundCap: Number(form.roundCap),
    turnTimeoutMinutes: Number(form.turnTimeout),
    budgetUsd: budgetOf(form.budget) ?? null,
    debate: form.debate,
  };
}

/** Whether `title` names a built-in preset, ignoring case and surrounding spaces, as the preset store compares names. */
export function isBuiltInTitle(title: string): boolean {
  const key = title.trim().toLowerCase();
  return BUILTIN_PRESETS.some((preset) => preset.title.toLowerCase() === key);
}

/** Why the team in `form` can't be saved as `title` yet, or null when it can: a blank or built-in name, or a limit out of its range. The preset store checks every value again. */
export function saveBlocker(form: SetupForm, title: string): string | null {
  if (!title.trim()) return "Give the preset a name.";
  if (isBuiltInTitle(title)) return `"${title.trim()}" is a built-in preset. Choose another name.`;
  // The limits are checked as Start checks them; the problem and the installed CLIs aren't part of a preset
  return startBlocker({ ...form, problem: "-" }, new Set(SEAT_CLI_IDS));
}

function malformed(what: string): never {
  throw new Error(`A Group chat preset from the store is malformed: ${what}.`);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function cliOrTeam(value: unknown): SeatChoice {
  if (value === null || value === undefined) return "team";
  return (SEAT_CLI_IDS as readonly unknown[]).includes(value) ? (value as SeatCli) : malformed("an unknown CLI");
}

function text(value: unknown, what: string): string {
  return typeof value === "string" ? value : malformed(what);
}

function whole(value: unknown, what: string): number {
  return typeof value === "number" && Number.isInteger(value) ? value : malformed(what);
}

/** The operator's presets as the preset store returns them, parsed at the boundary. A preset saved before the Debate round has it off. */
export function parsePresets(raw: unknown): GroupChatPreset[] {
  if (!Array.isArray(raw)) throw new Error("The Group chat presets from the store aren't a list.");
  return raw.map((item: unknown): GroupChatPreset => {
    if (!isRecord(item)) malformed("not an object");
    if (!Array.isArray(item.seats)) malformed("no seats");
    const synthesizer = isRecord(item.synthesizer) ? item.synthesizer : malformed("no Synthesizer");
    const teamCli = cliOrTeam(item.teamCli);
    if (teamCli === "team") malformed("no team CLI");
    const budget = item.budgetUsd;
    if (budget !== null && !(typeof budget === "number" && Number.isFinite(budget))) malformed("a budget that isn't a number");
    const debate = item.debate ?? false;
    if (typeof debate !== "boolean") malformed("a Debate round that isn't true or false");
    return {
      id: text(item.id, "no id"),
      title: text(item.title, "no title"),
      description: text(item.description ?? "", "a description that isn't text"),
      seats: item.seats.map((seat: unknown) => {
        if (!isRecord(seat)) malformed("a seat that isn't an object");
        return { perspective: text(seat.perspective ?? "", "a perspective that isn't text"), cli: cliOrTeam(seat.cli), flags: text(seat.flags ?? "", "flags that aren't text") };
      }),
      team: { cli: teamCli, flags: text(item.teamFlags ?? "", "team flags that aren't text") },
      synthesizer: { cli: cliOrTeam(synthesizer.cli), flags: text(synthesizer.flags ?? "", "Synthesizer flags that aren't text") },
      roundCap: whole(item.roundCap, "a round cap that isn't a whole number"),
      turnTimeoutMinutes: whole(item.turnTimeoutMinutes, "a turn timeout that isn't a whole number"),
      budgetUsd: budget as number | null,
      debate,
      builtIn: false,
    };
  });
}
