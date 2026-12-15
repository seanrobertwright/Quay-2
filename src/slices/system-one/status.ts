// How each local Laya state reads: one table that the status bar item and the Settings status
// line both use, so their words and colours agree.
import type { SystemOneLocal } from "./types.ts";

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

const STATES: Record<SystemOneLocal["kind"], (port: number) => SystemOneStateView> = {
  off: () => ({ tone: "grey", barLabel: null, tooltip: "", settingsLine: "Off." }),
  "checking-port": (port) => ({
    tone: "amber",
    barLabel: "System One · checking",
    tooltip: `Looking at port ${port} for laya-serve`,
    settingsLine: `Checking port ${port}…`,
  }),
  adopted: (port) => ({
    tone: "green",
    barLabel: "System One · Laya",
    tooltip: `laya-serve on port ${port}, started outside Quay. Quay won't restart or stop it.`,
    settingsLine: `Ready on port ${port}, started outside Quay. Quay won't restart or stop it.`,
  }),
  "port-taken": (port) => ({
    tone: "red",
    barLabel: `System One · port ${port} taken`,
    tooltip: `A program that isn't laya-serve holds port ${port}. Quay won't stop it; pick another port in Settings.`,
    settingsLine: `Port ${port} taken by a program that isn't laya-serve. Quay won't stop it.`,
  }),
  "not-running": (port) => ({
    tone: "red",
    barLabel: "System One · unavailable",
    tooltip: `Nothing is listening on port ${port}. Start laya-serve on that port and Quay will use it.`,
    settingsLine: `Not running on port ${port}. Start laya-serve on that port and Quay will use it.`,
  }),
};

/** How `local` reads on `port`. */
export function systemOneStateView(local: SystemOneLocal, port: number): SystemOneStateView {
  return STATES[local.kind](port);
}

/** The classes for each tone: `dot` for the status bar dot, `text` for the Settings line. */
export const SYSTEM_ONE_TONE_CLASS: Record<SystemOneTone, { dot: string; text: string }> = {
  green: { dot: "bg-[#3fb950] text-[#3fb950]", text: "text-[#3fb950]" },
  amber: { dot: "bg-[#d29922] text-[#d29922]", text: "text-[#d29922]" },
  red: { dot: "bg-[#f85149] text-[#f85149]", text: "text-[#f85149]" },
  grey: { dot: "bg-[#8b949e] text-[#8b949e]", text: "text-[#8b949e]" },
};
