// How each local Laya state and each Jev key state reads: tables that the status bar item and the
// Settings status lines both use, so their words and colours agree.
import { formatDateTime } from "../../lib/dates.ts";
import type { JevKeyState, SystemOneLocal } from "./types.ts";

/** A state's colour: the status bar item's dot and the Settings status line's text. */
export type SystemOneTone = "green" | "amber" | "red" | "grey";

/** One local Laya state, for the port in use. */
export interface SystemOneStateView {
  tone: SystemOneTone;
  /** The status bar item's label, or null when the item is hidden. */
  barLabel: string | null;
  /** The status bar item's tooltip. */
  tooltip: string;
  /** The Settings › Connections › System One status line. */
  settingsLine: string;
}

/** How many restarts Quay tries before it gives up, as the Rust core's `RESTART_WAITS` holds them. */
export const RESTARTS_BEFORE_GIVING_UP = 3;

/** The hint a start shows from 60 s on. */
export const STILL_STARTING_HINT = "Still starting. A first run downloads models.";

type StateViews = {
  [K in SystemOneLocal["kind"]]: (local: Extract<SystemOneLocal, { kind: K }>, port: number) => SystemOneStateView;
};

const STATES: StateViews = {
  off: () => ({ tone: "grey", barLabel: null, tooltip: "", settingsLine: "Off." }),
  "checking-port": (_, port) => ({
    tone: "amber",
    barLabel: "System One · checking",
    tooltip: `Looking at port ${port} for laya-serve`,
    settingsLine: `Checking port ${port}…`,
  }),
  adopted: (_, port) => ({
    tone: "green",
    barLabel: "System One · Laya",
    tooltip: `laya-serve on port ${port}, started outside Quay. Quay won't restart or stop it.`,
    settingsLine: `Ready on port ${port}, started outside Quay. Quay won't restart or stop it.`,
  }),
  "adopted-needs-key": (_, port) => ({
    tone: "red",
    barLabel: "System One · unavailable",
    tooltip: `The laya-serve on port ${port} answers 401: this laya-serve needs a key, and Quay doesn't send one.`,
    settingsLine: `Unavailable: this laya-serve needs a key. It runs on port ${port}, started outside Quay, so Quay won't restart or stop it.`,
  }),
  "port-taken": (_, port) => ({
    tone: "red",
    barLabel: `System One · port ${port} taken`,
    tooltip: `A program that isn't laya-serve holds port ${port}. Quay won't stop it; pick another port in Settings.`,
    settingsLine: `Port ${port} taken by a program that isn't laya-serve. Quay won't stop it.`,
  }),
  starting: ({ elapsedSecs, stillStarting }, port) => {
    const line = `Starting on port ${port}, ${elapsedSecs} s so far.${stillStarting ? ` ${STILL_STARTING_HINT}` : ""}`;
    return { tone: "amber", barLabel: "System One · starting", tooltip: `laya-serve: ${line}`, settingsLine: line };
  },
  supervised: (_, port) => ({
    tone: "green",
    barLabel: "System One · Laya",
    tooltip: `laya-serve on port ${port}, started by Quay.`,
    settingsLine: `Ready on port ${port}, started by Quay.`,
  }),
  stopping: (_, port) => ({
    tone: "amber",
    barLabel: "System One · stopping",
    tooltip: `Stopping the laya-serve Quay started on port ${port}.`,
    settingsLine: `Stopping the laya-serve Quay started on port ${port}…`,
  }),
  restarting: ({ attempt, waitSecs }, port) => {
    const line = `Restarting laya-serve on port ${port} in ${waitSecs} s, attempt ${attempt} of ${RESTARTS_BEFORE_GIVING_UP}.`;
    return { tone: "amber", barLabel: "System One · restarting", tooltip: `laya-serve exited or stopped answering. ${line}`, settingsLine: line };
  },
  "gave-up": (_, port) => ({
    tone: "red",
    barLabel: "System One · Laya stopped",
    tooltip: `The laya-serve Quay started on port ${port} kept failing, so Quay stopped restarting it. Restart in Settings tries again.`,
    settingsLine: `Laya stopped: it failed after ${RESTARTS_BEFORE_GIVING_UP} restarts. Quay will use a laya-serve you start on port ${port}, or press Restart.`,
  }),
  "not-found": () => ({
    tone: "red",
    barLabel: "System One · Laya not found",
    tooltip: "Quay could not start laya-serve. Check the Command field in Settings.",
    settingsLine: "Laya not found: Quay could not start the command. Check the Command field.",
  }),
};

/** How `local` reads on `port`. */
export function systemOneStateView(local: SystemOneLocal, port: number): SystemOneStateView {
  const view = STATES[local.kind] as (local: SystemOneLocal, port: number) => SystemOneStateView;
  return view(local, port);
}

/** One Jev key state: the status bar item while the choice allows hosted, and the Hosted Jev status line. */
export interface JevKeyView {
  tone: SystemOneTone;
  /** The status bar item's label, or null when the key is fine and the answering backend shows instead. */
  barLabel: string | null;
  tooltip: string;
  /** The Settings › Connections › System One › Hosted Jev status line. */
  settingsLine: string;
  /** Whether Quay knows a key is stored, so the key field offers to replace it. */
  stored: boolean;
}

const KEY_STATES: { [K in JevKeyState["kind"]]: (key: Extract<JevKeyState, { kind: K }>) => JevKeyView } = {
  "not-read": () => ({
    tone: "grey",
    barLabel: null,
    tooltip: "",
    settingsLine: "System One is local only, so Quay doesn't read or check the key.",
    stored: false,
  }),
  saved: () => ({
    tone: "grey",
    barLabel: null,
    tooltip: "",
    settingsLine: "Key saved. System One is local only, so Quay doesn't check it.",
    stored: true,
  }),
  checking: () => ({
    tone: "amber",
    // The approved status table has no checking row; until the check settles, the key reads as
    // its "not checked yet" row.
    barLabel: "System One · Jev key not checked",
    tooltip: "Checking the Jev key with api.typesafe.ai.",
    settingsLine: "Checking the key…",
    stored: false,
  }),
  "not-set": () => ({
    tone: "red",
    barLabel: "System One · no Jev key",
    tooltip: "The System One choice lets Jev answer, but no Jev key is stored. Add one in Settings.",
    settingsLine: "No key set.",
    stored: false,
  }),
  valid: (key) => ({
    tone: "green",
    barLabel: null,
    tooltip: "",
    settingsLine: `Valid, checked ${formatDateTime(key.checkedAt)}.`,
    stored: true,
  }),
  rejected: () => ({
    tone: "red",
    barLabel: "System One · Jev key rejected",
    tooltip: "Jev refused the stored key (401). Replace it in Settings.",
    settingsLine: "Rejected: Jev refused this key. Type a new one to replace it.",
    stored: true,
  }),
  "not-checked": () => ({
    tone: "amber",
    barLabel: "System One · Jev key not checked",
    tooltip: "Quay couldn't reach Jev to check the key. Check now in Settings tries again.",
    settingsLine: "Not checked: Quay couldn't reach Jev. Check now tries again.",
    stored: true,
  }),
};

/** How `key` reads. */
export function jevKeyView(key: JevKeyState): JevKeyView {
  return (KEY_STATES[key.kind] as (key: JevKeyState) => JevKeyView)(key);
}

/** The classes for each tone: `dot` for the status bar dot, `text` for the Settings line. */
export const SYSTEM_ONE_TONE_CLASS: Record<SystemOneTone, { dot: string; text: string }> = {
  green: { dot: "bg-[#3fb950] text-[#3fb950]", text: "text-[#3fb950]" },
  amber: { dot: "bg-[#d29922] text-[#d29922]", text: "text-[#d29922]" },
  red: { dot: "bg-[#f85149] text-[#f85149]", text: "text-[#f85149]" },
  grey: { dot: "bg-[#8b949e] text-[#8b949e]", text: "text-[#8b949e]" },
};
