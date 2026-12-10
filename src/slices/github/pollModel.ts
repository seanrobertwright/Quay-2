import { formatShortClock } from "../../lib/dates.ts";
import { isSamePath } from "../../utils/paths.ts";
import { sameRepo } from "./repos.ts";

/** How often the selected project is checked while Quay is in front, in ms. */
export const FOCUSED_POLL_MS = 15_000;
/** How often it is checked while Quay is visible but not in front, in ms. */
export const VISIBLE_POLL_MS = 60_000;
/** How long to wait after each failed check in a row, in ms; the last repeats. */
const RETRY_WAITS_MS = [30_000, 60_000, 120_000, 300_000];
/** How long to wait after each rate limit in a row that states no wait, in ms; the last repeats. */
const RATE_LIMIT_WAITS_MS = [60_000, 120_000, 240_000, 300_000];
/** The longest delay `setTimeout` takes, in ms; a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/**
 * How many healthy checks in a row after a bump show that the views' reloads got through. One is too
 * few: a read may run for 20 s, so it can still fail after the next check, 15 s on, has answered.
 */
const RELOAD_PROVING_CHECKS = 2;

/** What the Polling marker's tooltip says about the cadence. */
export const POLL_TOOLTIP = "Checks GitHub every 15 s while Quay is in front, every 60 s otherwise, paused while minimized.";

/** Whether Quay's window is in front, visible behind another window, or minimized or hidden. */
export type WindowState = "focused" | "visible" | "hidden";

/** How the last probe went, as `probe_github_changes` reports it. A `reason` is GitHub's own message, where it sent one. */
export type PollHealth =
  | { kind: "healthy" }
  | { kind: "retrying"; reason: string | null }
  /** `untilMs` is when GitHub said to try again (epoch ms), or null when it did not say. */
  | { kind: "rateLimited"; untilMs: number | null; reason: string | null }
  | { kind: "stopped"; reason: string }
  /** The project's folder has no remote on a GitHub host `gh` knows, so GitHub was not asked. Nothing is wrong. */
  | { kind: "noRemote" };

/**
 * `probe_github_changes`'s answer: the project it answered for, and what it found. `changed` can be
 * true while `health` is not healthy, when a later request of the same probe failed.
 */
export interface ProbeAnswer {
  projectPath: string;
  changed: boolean;
  health: PollHealth;
}

/** The repository Quay's own action changed on GitHub. */
export interface ActedOn {
  /** The folder `gh` ran in. */
  repoPath: string;
  /** `owner/name`, or null for the repository at `repoPath`. */
  repo: string | null;
}

/** How a view that shows GitHub data follows the shared poll. */
export interface GithubFollow {
  /** `githubChangeSeq`: the view reloads in place on each bump. */
  changeSeq: number;
  /** Reports a change Quay made on GitHub, which bumps `changeSeq` so every view on screen reloads. */
  onActed: (on: ActedOn) => void;
  /** Reports that the operator pressed the view's Refresh or Retry, which restarts a stopped poll. */
  onOperatorRefresh: () => void;
}

export type PollEvent =
  /** The timer came due. */
  | { type: "tick" }
  /** A probe answered at `now` (epoch ms). */
  | { type: "answer"; answer: ProbeAnswer; now: number }
  /** A look for a GitHub remote in `projectPath`, which `lookForRemote` asked for, found one or found none. */
  | { type: "looked"; projectPath: string; hasRemote: boolean }
  | { type: "focus" }
  | { type: "blur" }
  /** The window was shown again; `focused` says whether it is also in front. */
  | { type: "show"; focused: boolean }
  | { type: "hide" }
  /** Another project was selected; an empty path means none. */
  | { type: "switch"; projectPath: string }
  /** The operator pressed a GitHub view's Refresh. */
  | { type: "refresh" }
  /** Quay itself changed something on GitHub; `selectedRepo` is the selected project's `owner/name`, or null while unknown. */
  | ({ type: "acted"; selectedRepo: string | null } & ActedOn);

export interface PollState {
  /** The selected project; empty when none is. */
  projectPath: string;
  window: WindowState;
  /** Whether a probe is running; no second one starts until it answers. */
  inFlight: boolean;
  /** Whether a switch asked for a probe while one for the earlier project was running. */
  probeWanted: boolean;
  /** Whether the next answer that is healthy or tells a change only records the baseline instead of reporting a change. */
  baseline: boolean;
  /** Whether Quay acted while the probe in flight ran, so the probe after it records the baseline too. */
  actedInFlight: boolean;
  /** How many more healthy checks until the last bump's reloads count as done; trouble before then means they may have failed. */
  reloadUnproven: number;
  /** When the selected project's last successful probe answered (epoch ms), or null before one. */
  checkedAt: number | null;
  /** What is wrong with polling, until a probe succeeds; null while nothing is. */
  trouble: PollTrouble | null;
  /** Whether the selected project was last found to have no GitHub remote, so there is nothing to poll. */
  noRemote: boolean;
  /** Whether a backoff wait is running. Only its timer ends it, so focus cannot cut it short. */
  waiting: boolean;
  /** The trouble last announced, until polling resumes; it outlives a switch, so the same trouble is told once. */
  announced: string | null;
}

/** Why polling is unhealthy. `failures` counts the answers of this kind in a row whose wait Quay chose. */
type PollTrouble =
  | { kind: "retrying"; reason: string | null; failures: number }
  /** `until` is when the wait ends (epoch ms); `stated` says whether GitHub named it. */
  | { kind: "paused"; until: number; stated: boolean; reason: string | null; failures: number }
  | { kind: "stopped"; reason: string };

export interface PollStep {
  state: PollState;
  /** Whether to start a probe of `state.projectPath` now. */
  probe: boolean;
  /**
   * Whether to look for a GitHub remote in `state.projectPath` now, which asks GitHub nothing. Only
   * while a rate limit is waited out, when no probe may tell.
   */
  lookForRemote: boolean;
  /** When the timer next comes due, in ms from now; null stops it; "keep" leaves it as it is. */
  delay: number | null | "keep";
  /** Whether to bump `githubChangeSeq`, so the views that follow it reload. */
  bump: boolean;
  /** What to tell a screen reader; null for nothing new, or empty to clear what was told last. Only a change of state is told: never a healthy check or a change found. */
  announce: string | null;
  /**
   * Whether this is the first success after trouble or after there was no GitHub remote, so a read
   * that failed meanwhile may be tried again. False when it also bumps, since every view then reads
   * again anyway.
   */
  recovered: boolean;
}

/** What the Polling marker shows. */
export type PollMarker =
  | { kind: "checking" }
  | { kind: "checked"; at: number }
  /** `checkedAt` is null when no check has succeeded yet. */
  | { kind: "retrying"; checkedAt: number | null; reason: string | null }
  /** A rate limit, waited out until `until`; `stated` says whether GitHub named that time or Quay chose it. */
  | { kind: "paused"; until: number; stated: boolean; checkedAt: number | null; reason: string | null }
  /** A permission or sign-in error, which polling cannot fix itself. */
  | { kind: "stopped"; checkedAt: number | null; reason: string };

/** The poll before any project is selected. */
export function initialPollState(window: WindowState): PollState {
  return {
    projectPath: "",
    window,
    inFlight: false,
    probeWanted: false,
    baseline: true,
    actedInFlight: false,
    reloadUnproven: 0,
    checkedAt: null,
    trouble: null,
    noRemote: false,
    waiting: false,
    announced: null,
  };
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

/** Whether polling is stopped with no probe running, and no wait to sit out first, to restart it. */
const isStopped = (state: PollState) => (state.noRemote || state.trouble?.kind === "stopped") && !state.inFlight && !state.waiting;

/** Whether a rate limit, which is the account's and so outlives a switch, is being waited out. */
const isPaused = (state: PollState) => state.waiting && state.trouble?.kind === "paused";

/** The wait after `failures` in a row, from `waits`, whose last one repeats. */
const backoff = (waits: readonly number[], failures: number) => waits[Math.min(failures, waits.length) - 1];

/**
 * The trouble an unhealthy answer at `now` leaves polling in after `before`, and how long to wait
 * before the next probe, or null to stop. A stated wait that is already over, as when this
 * machine's clock runs ahead, or that is longer than a timer can run counts as none stated, so it
 * never probes at once.
 */
function troubleAfter(before: PollTrouble | null, health: Exclude<PollHealth, { kind: "healthy" | "noRemote" }>, now: number): { trouble: PollTrouble; wait: number | null } {
  if (health.kind === "stopped") return { trouble: health, wait: null };
  const { reason } = health;
  if (health.kind === "rateLimited") {
    const asked = health.untilMs === null ? 0 : health.untilMs - now;
    const stated = asked > 0 && asked <= MAX_TIMER_MS;
    const earlier = before?.kind === "paused" ? before.failures : 0;
    const failures = stated ? earlier : earlier + 1;
    const wait = stated ? asked : backoff(RATE_LIMIT_WAITS_MS, failures);
    return { trouble: { kind: "paused", until: now + wait, stated, reason, failures }, wait };
  }
  const failures = before?.kind === "retrying" ? before.failures + 1 : 1;
  return { trouble: { kind: "retrying", reason, failures }, wait: backoff(RETRY_WAITS_MS, failures) };
}

/** What tells one trouble from another to a screen reader: its kind, and a stop's reason, but not a wait's time. */
const troubleKey = (trouble: PollTrouble) => (trouble.kind === "stopped" ? `stopped ${trouble.reason}` : trouble.kind);

/**
 * The shared GitHub poll's next step after `event`: whether to probe, when the timer next comes
 * due and whether to bump the change counter. A tick that comes due while a probe runs is skipped,
 * not queued. An answer for a project that is no longer selected is dropped. After a switch, the
 * first answer that is healthy or tells a change records the baseline, so what it found never
 * bumps. Quay's own action bumps at once, and the next such answer to a probe started after it
 * records the baseline, so Quay's own write does not bump again. An action on another repository,
 * or on one that cannot be told apart from another, leaves the baseline alone, so no change to the
 * selected project is missed.
 *
 * An unhealthy answer starts a backoff wait, which only its timer ends, or stops the poll when
 * polling cannot fix itself. An answer that the project has no GitHub remote stops it too, but is
 * no trouble: it clears any there was. A stopped poll probes again on Refresh, a switch, focus or
 * show. A switch ends a failed check's wait, which may be the old project's own, but not a rate
 * limit's, which is the account's. While one is waited out, a switch, focus, show or Refresh only
 * looks for a GitHub remote, since a project without one shows no pause. The success that ends
 * trouble bumps again when the trouble came soon after a bump, since GitHub reports each change
 * once and the views' reloads may have failed. An answer can tell a change and trouble together,
 * when a later request of the same probe failed. Unless it records the baseline, it then bumps at
 * once as well, except on a rate limit, when the bump waits for that success.
 */
export function pollStep(state: PollState, event: PollEvent): PollStep {
  const quiet = { bump: false, announce: null, recovered: false, lookForRemote: false };
  const none = { ...quiet, probe: false };
  switch (event.type) {
    case "tick": {
      const ticked = { ...state, waiting: false };
      const delay = cadence(state.window);
      if (!state.projectPath || delay === null || state.inFlight) return { state: ticked, ...none, delay };
      return { state: { ...ticked, inFlight: true }, ...quiet, probe: true, delay };
    }
    case "answer": {
      const settled = { ...state, inFlight: false, actedInFlight: false };
      const next = settled.probeWanted ? probeNow(settled) : { state: settled, probe: false };
      const { answer, now } = event;
      if (answer.projectPath !== state.projectPath) return { ...quiet, ...next, delay: "keep" };
      if (answer.health.kind === "noRemote") {
        const off = { ...settled, probeWanted: false, checkedAt: null, trouble: null, noRemote: true, waiting: false, announced: null };
        return { ...none, state: off, delay: null, announce: state.announced === null ? null : "" };
      }
      if (answer.health.kind !== "healthy") {
        const { trouble, wait } = troubleAfter(state.trouble, answer.health, now);
        const key = troubleKey(trouble);
        // A change found before the probe failed is told only this once: it is owed to the views, or is the baseline.
        const found = answer.changed && !state.baseline;
        const baseline = answer.changed ? state.actedInFlight : state.baseline;
        const reloadUnproven = found ? RELOAD_PROVING_CHECKS : state.reloadUnproven;
        const troubled = { ...settled, probeWanted: false, baseline, reloadUnproven, trouble, noRemote: false, waiting: wait !== null, announced: key };
        const announce = key === state.announced ? null : troubleText(pollMarker(troubled));
        return { ...none, state: troubled, delay: wait, bump: found && trouble.kind !== "paused", announce };
      }
      const resumed = state.announced !== null;
      const back = resumed || state.noRemote;
      const bump = (answer.changed && !state.baseline) || (back && state.reloadUnproven > 0);
      const reloadUnproven = bump ? RELOAD_PROVING_CHECKS : Math.max(0, state.reloadUnproven - 1);
      const healthy = { ...next.state, baseline: state.actedInFlight, reloadUnproven, checkedAt: now, trouble: null, noRemote: false, announced: null };
      const announce = resumed ? "GitHub polling resumed" : null;
      return { ...quiet, state: healthy, probe: next.probe, delay: "keep", bump, announce, recovered: back && !bump };
    }
    case "looked": {
      const current = event.projectPath === state.projectPath && isPaused(state);
      return { state: current ? { ...state, noRemote: !event.hasRemote } : state, ...none, delay: "keep" };
    }
    case "focus":
    case "show": {
      const window: WindowState = event.type === "focus" || event.focused ? "focused" : "visible";
      if (state.waiting) return { state: { ...state, window }, ...none, delay: "keep", lookForRemote: isPaused(state) };
      const next = probeNow({ ...state, window });
      return { ...quiet, ...next, delay: cadence(window) };
    }
    case "blur": {
      if (state.window === "hidden") return { state, ...none, delay: "keep" };
      const blurred: PollState = { ...state, window: "visible" };
      if (state.waiting || isStopped(state)) return { state: blurred, ...none, delay: "keep" };
      return { state: blurred, ...none, delay: VISIBLE_POLL_MS };
    }
    case "hide":
      return { state: { ...state, window: "hidden", probeWanted: false }, ...none, delay: state.waiting ? "keep" : null };
    case "switch": {
      if (event.projectPath === state.projectPath) return { state, ...none, delay: "keep" };
      const switched = { ...state, projectPath: event.projectPath, baseline: true, checkedAt: null, noRemote: false };
      if (isPaused(state)) return { state: switched, ...none, delay: "keep", lookForRemote: event.projectPath !== "" };
      const next = probeNow({ ...switched, trouble: null, waiting: false }, true);
      return { ...quiet, ...next, delay: event.projectPath ? cadence(state.window) : null };
    }
    case "refresh":
      // The view that was refreshed reads GitHub itself, so only a stopped poll has something to do.
      if (!isStopped(state)) return { state, ...none, delay: "keep", lookForRemote: isPaused(state) };
      return { ...quiet, ...probeNow(state), delay: cadence(state.window) };
    case "acted": {
      const onSelected =
        event.repo === null ? isSamePath(event.repoPath, state.projectPath) : event.selectedRepo !== null && sameRepo(event.repo, event.selectedRepo);
      const next = onSelected ? { ...state, baseline: true, actedInFlight: state.inFlight } : state;
      return { state: { ...next, reloadUnproven: RELOAD_PROVING_CHECKS }, ...none, delay: "keep", bump: true };
    }
  }
}

/** The Polling marker for the selected project: `checking` with none selected, and null, for no marker, when it has no GitHub remote. */
export function pollMarker(state: PollState): PollMarker | null {
  if (state.noRemote) return null;
  const { trouble, checkedAt, projectPath } = state;
  if (trouble && projectPath) {
    const { reason } = trouble;
    if (trouble.kind === "retrying") return { kind: "retrying", checkedAt, reason };
    if (trouble.kind === "stopped") return { kind: "stopped", checkedAt, reason: trouble.reason };
    return { kind: "paused", until: trouble.until, stated: trouble.stated, checkedAt, reason };
  }
  return checkedAt === null ? { kind: "checking" } : { kind: "checked", at: checkedAt };
}

/** The most characters of a reason the marker shows. */
const SHORT_REASON_LENGTH = 60;

/** A reason's first sentence, cut short when it is long; the tooltip has the whole reason. */
function shortReason(reason: string): string {
  const first = reason.trim().split(/[.!?](?:\s|$)/, 1)[0];
  return first.length <= SHORT_REASON_LENGTH ? first : `${first.slice(0, SHORT_REASON_LENGTH - 1)}…`;
}

/** The marker's text, e.g. "Polling · checked 2:14 PM". */
export function markerText(marker: PollMarker): string {
  switch (marker.kind) {
    case "checking":
      return "Polling · checking…";
    case "checked":
      return `Polling · checked ${formatShortClock(marker.at)}`;
    case "retrying":
      return marker.checkedAt === null ? "Polling · retrying" : `Polling · checked ${formatShortClock(marker.checkedAt)} · retrying`;
    case "paused":
      return `Paused by GitHub rate limit · ${marker.stated ? "until" : "retrying"} ${formatShortClock(marker.until)}`;
    case "stopped":
      return `Polling stopped · ${shortReason(marker.reason)}`;
  }
}

/** The marker's tooltip: the cadence while polling is healthy, else the whole reason and the last checked time. */
export function markerTooltip(marker: PollMarker): string {
  if (marker.kind === "checking" || marker.kind === "checked") return POLL_TOOLTIP;
  const reason =
    marker.reason?.trim() ||
    (marker.kind === "paused" ? "GitHub refused the last check because of its rate limit." : "The last check failed or timed out.");
  const checked = marker.checkedAt === null ? "Not checked yet." : `Last checked ${formatShortClock(marker.checkedAt)}.`;
  return `${/[.!?]$/.test(reason) ? reason : `${reason}.`} ${checked}`;
}

/** A trouble state as a sentence for a screen reader, or null while polling is healthy or shows no marker. */
function troubleText(marker: PollMarker | null): string | null {
  switch (marker?.kind) {
    case undefined:
    case "checking":
    case "checked":
      return null;
    case "retrying":
      return "GitHub polling retrying";
    case "paused":
      return `GitHub polling paused by rate limit until ${formatShortClock(marker.until)}`;
    case "stopped":
      return `GitHub polling stopped: ${shortReason(marker.reason)}`;
  }
}

/** The Polling dot's color, in the marker and the status bar: green once checked, amber while retrying or paused, red once stopped. */
export const POLL_DOT: Record<PollMarker["kind"], string> = {
  checking: "bg-[#6e7681]",
  checked: "bg-[#3fb950]",
  retrying: "bg-[#d29922]",
  paused: "bg-[#d29922]",
  stopped: "bg-[#f85149]",
};

/** What the status bar's GitHub item shows while polling is in trouble: its dot's class, the state in words, and the marker's text. */
export interface PollTroubleItem {
  dotClass: string;
  text: string;
  tooltip: string;
}

/** The status bar's GitHub item, or null while polling is healthy or shows no marker, when none shows. */
export function pollTrouble(marker: PollMarker | null): PollTroubleItem | null {
  const text = troubleText(marker);
  return marker === null || text === null ? null : { dotClass: POLL_DOT[marker.kind], text, tooltip: markerText(marker) };
}
