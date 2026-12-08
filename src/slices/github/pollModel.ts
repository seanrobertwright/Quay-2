import { formatShortClock } from "../../lib/dates.ts";

/** How often the selected project is checked while Quay is in front, in ms. */
export const FOCUSED_POLL_MS = 15_000;
/** How often it is checked while Quay is visible but not in front, in ms. */
export const VISIBLE_POLL_MS = 60_000;

/** What the Polling marker's tooltip says about the cadence. */
export const POLL_TOOLTIP = "Checks GitHub every 15 s while Quay is in front, every 60 s otherwise, paused while minimized.";

/** Whether Quay's window is in front, visible behind another window, or minimized or hidden. */
export type WindowState = "focused" | "visible" | "hidden";

/** How the last probe went, as `probe_github_changes` reports it. */
export type PollHealth =
  | { kind: "healthy" }
  | { kind: "retrying" }
  | { kind: "rateLimited"; untilMs: number | null }
  | { kind: "stopped"; reason: string };

/** `probe_github_changes`'s answer: the project it answered for, and what it found. */
export interface ProbeAnswer {
  projectPath: string;
  changed: boolean;
  health: PollHealth;
}

export type PollEvent =
  /** The timer came due. */
  | { type: "tick" }
  /** A probe answered at `now` (epoch ms). */
  | { type: "answer"; answer: ProbeAnswer; now: number }
  | { type: "focus" }
  | { type: "blur" }
  /** The window was shown again; `focused` says whether it is also in front. */
  | { type: "show"; focused: boolean }
  | { type: "hide" }
  /** Another project was selected; an empty path means none. */
  | { type: "switch"; projectPath: string }
  /** The operator pressed a GitHub view's Refresh. */
  | { type: "refresh" };

export interface PollState {
  /** The selected project; empty when none is. */
  projectPath: string;
  window: WindowState;
  /** Whether a probe is running; no second one starts until it answers. */
  inFlight: boolean;
  /** Whether a switch asked for a probe while one for the earlier project was running. */
  probeWanted: boolean;
  /** Whether the next successful answer only records a baseline instead of reporting a change. */
  baseline: boolean;
  /** When the selected project's last successful probe answered (epoch ms), or null before one. */
  checkedAt: number | null;
}

export interface PollStep {
  state: PollState;
  /** Whether to start a probe of `state.projectPath` now. */
  probe: boolean;
  /** When the timer next comes due, in ms from now; null stops it; "keep" leaves it as it is. */
  delay: number | null | "keep";
  /** Whether to bump `githubChangeSeq`, so the views that follow it reload. */
  bump: boolean;
}

/** What the Polling marker shows. */
export type PollMarker = { kind: "checking" } | { kind: "checked"; at: number };

/** The poll before any project is selected. */
export function initialPollState(window: WindowState): PollState {
  return { projectPath: "", window, inFlight: false, probeWanted: false, baseline: true, checkedAt: null };
}

function cadence(window: WindowState): number | null {
  if (window === "focused") return FOCUSED_POLL_MS;
  if (window === "visible") return VISIBLE_POLL_MS;
  return null;
}

/**
 * Asks for a probe now. One running already answers for the same project, so the ask is dropped,
 * unless `queue` holds it until that probe answers, as a switch to another project does. Nothing is
 * probed while hidden or with no project selected.
 */
function probeNow(state: PollState, queue = false): { state: PollState; probe: boolean } {
  if (!state.projectPath || state.window === "hidden") return { state: { ...state, probeWanted: false }, probe: false };
  if (state.inFlight) return { state: { ...state, probeWanted: state.probeWanted || queue }, probe: false };
  return { state: { ...state, inFlight: true, probeWanted: false }, probe: true };
}

/**
 * The shared GitHub poll's next step after `event`: whether to probe, when the timer next comes
 * due and whether to bump the change counter. A tick that comes due while a probe runs is skipped,
 * not queued. A switch's first successful answer records a baseline and never bumps, and an answer
 * for a project that is no longer selected is dropped.
 */
export function pollStep(state: PollState, event: PollEvent): PollStep {
  const none = { probe: false, bump: false };
  switch (event.type) {
    case "tick": {
      const delay = cadence(state.window);
      if (!state.projectPath || delay === null || state.inFlight) return { state, ...none, delay };
      return { state: { ...state, inFlight: true }, probe: true, delay, bump: false };
    }
    case "answer": {
      const settled = { ...state, inFlight: false };
      const next = settled.probeWanted ? probeNow(settled) : { state: settled, probe: false };
      const { answer, now } = event;
      if (answer.projectPath !== state.projectPath) return { ...next, delay: "keep", bump: false };
      if (answer.health.kind !== "healthy") return { ...next, delay: "keep", bump: false };
      const bump = answer.changed && !state.baseline;
      return { state: { ...next.state, baseline: false, checkedAt: now }, probe: next.probe, delay: "keep", bump };
    }
    case "focus":
    case "show": {
      const window: WindowState = event.type === "focus" || event.focused ? "focused" : "visible";
      const next = probeNow({ ...state, window });
      return { ...next, delay: cadence(window), bump: false };
    }
    case "blur": {
      if (state.window === "hidden") return { state, ...none, delay: "keep" };
      return { state: { ...state, window: "visible" }, ...none, delay: VISIBLE_POLL_MS };
    }
    case "hide":
      return { state: { ...state, window: "hidden", probeWanted: false }, ...none, delay: null };
    case "switch": {
      if (event.projectPath === state.projectPath) return { state, ...none, delay: "keep" };
      const switched = { ...state, projectPath: event.projectPath, baseline: true, checkedAt: null };
      const next = probeNow(switched, true);
      return { ...next, delay: event.projectPath ? cadence(state.window) : null, bump: false };
    }
    case "refresh":
      return { state, ...none, delay: "keep" };
  }
}

/** The Polling marker for the selected project. */
export function pollMarker(state: PollState): PollMarker {
  return state.checkedAt === null ? { kind: "checking" } : { kind: "checked", at: state.checkedAt };
}

/** The marker's text, e.g. "Polling · checked 2:14 PM". */
export function markerText(marker: PollMarker): string {
  return marker.kind === "checking" ? "Polling · checking…" : `Polling · checked ${formatShortClock(marker.at)}`;
}
