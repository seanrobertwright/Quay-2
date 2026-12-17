// Pure domain and display helpers for the full-width status bar along the bottom edge of Quay's
// window: active project and branch resolution, Archon server health state, waiting count wording,
// and today's spend formatting against the daily spend limit (P5).
import { isSamePath } from "../../utils/paths.ts";
import type { ArchonHealth } from "../archon/types.ts";
import { jevKeyView, systemOneStateView, type SystemOneTone } from "../system-one/status.ts";
import type { SystemOneSnapshot } from "../system-one/types.ts";
import type { GitWorktree } from "../git/types.ts";
import type { Project } from "../workspace/types.ts";
import { spendText } from "./barBadges.ts";

/** The status bar's height, in CSS px. */
export const STATUS_BAR_HEIGHT = 26;

/** How the status bar represents Archon server health. */
export type ArchonHealthState =
  | { kind: "unknown" }
  | { kind: "not-installed" }
  | { kind: "offline"; port: number }
  | { kind: "online"; port: number };

/** Converts a backend `archon_check_health` reply into the status bar's health union. */
export function archonHealthFrom(raw: ArchonHealth | null): ArchonHealthState {
  if (!raw) return { kind: "unknown" };
  if (raw.running) return { kind: "online", port: raw.port };
  if (raw.installed) return { kind: "offline", port: raw.port };
  return { kind: "not-installed" };
}

/**
 * Reconciles the status bar's own health poll with a newer online/offline reading from the
 * Workflows panel (`workflows.data.archon.online`), so toggling Archon while the panel is open
 * updates the status bar immediately without waiting for the next background tick.
 */
export function mergeArchonHealth(
  polled: ArchonHealthState,
  workflowsOnline: boolean | null,
): ArchonHealthState {
  if (workflowsOnline === null) return polled;
  if (workflowsOnline) {
    if (polled.kind === "online") return polled;
    return { kind: "online", port: polled.kind === "offline" ? polled.port : 3090 };
  }
  if (polled.kind === "online") {
    return { kind: "offline", port: polled.port };
  }
  return polled;
}

/** The System One item as the status bar shows it: the label, the dot's colour and the tooltip. */
export interface SystemOneStatus {
  label: string;
  dot: SystemOneTone;
  tooltip: string;
}

/**
 * The System One item for `snapshot`, or null while it is hidden: hidden only while the choice is
 * local only and running the local Laya is off. While the choice allows hosted, a key that needs
 * the operator shows first; with a usable key, the backend that answers shows: the one the choice
 * puts first while it can answer, else the other, else busy (when one of them is) or unavailable.
 * For a Local-only project (`projectMarked`) under a choice that allows hosted, only the local
 * Laya may answer, so the key never shows: the local Laya's state does, as "Laya (local-only
 * project)" while it answers under hosted first, else busy or unavailable.
 */
export function systemOneStatusFrom(snapshot: SystemOneSnapshot | null, projectMarked = false): SystemOneStatus | null {
  if (!snapshot) return null;
  // The local Laya is up whether someone else started it or Quay did; a 503 makes it busy.
  const layaUp = snapshot.local.kind === "adopted" || snapshot.local.kind === "supervised";
  const layaBusy = layaUp && snapshot.layaBusy;
  if (snapshot.choice === "local-only") {
    if (!snapshot.runLocalLaya) return null;
    return layaBusy ? BUSY : localStatus(snapshot);
  }
  if (projectMarked) {
    if (layaBusy) return BUSY;
    if (layaUp && snapshot.choice === "hosted-first") return localOnlyProjectStatus(snapshot);
    return localStatus(snapshot) ?? UNAVAILABLE;
  }
  const key = jevKeyView(snapshot.jevKey);
  if (key.barLabel !== null) return { label: key.barLabel, dot: key.tone, tooltip: key.tooltip };
  const layaAnswers = layaUp && !layaBusy;
  const jevAnswers = snapshot.jevReach === "unknown" || snapshot.jevReach === "answers";
  if (snapshot.choice === "hosted-first") {
    if (jevAnswers) return { label: "System One · Jev", dot: "green", tooltip: "Jev at api.typesafe.ai answers System One." };
    if (layaAnswers) return localStatus(snapshot);
  } else {
    if (layaAnswers) return localStatus(snapshot);
    if (jevAnswers) {
      return {
        label: "System One · Jev (Laya down)",
        dot: "amber",
        tooltip: "The local Laya isn't answering, so Jev at api.typesafe.ai answers until it is back.",
      };
    }
  }
  return layaBusy || snapshot.jevReach === "busy" ? BUSY : UNAVAILABLE;
}

/** The item while every backend that may answer is unavailable and one of them is busy. */
const BUSY: SystemOneStatus = {
  label: "System One · busy",
  dot: "amber",
  tooltip: "System One is busy: no backend that may answer can take a question right now. Callers try again later.",
};

/** The item while no backend the choice allows can answer, and none of them is busy. */
const UNAVAILABLE: SystemOneStatus = {
  label: "System One · unavailable",
  dot: "red",
  tooltip: "Neither the local Laya nor Jev at api.typesafe.ai can answer right now.",
};

/** The item for a Local-only project under hosted first while the local Laya answers. */
function localOnlyProjectStatus(snapshot: SystemOneSnapshot): SystemOneStatus {
  return {
    label: "System One · Laya (local-only project)",
    dot: "green",
    tooltip: `This is a Local-only project, so the local Laya on port ${snapshot.port} answers for it and Jev is never asked, whatever the hosted-first choice says.`,
  };
}

/** The System One item for the local Laya's state alone. */
function localStatus(snapshot: SystemOneSnapshot): SystemOneStatus | null {
  const view = systemOneStateView(snapshot.local, snapshot.port);
  return view.barLabel === null ? null : { label: view.barLabel, dot: view.tone, tooltip: view.tooltip };
}

/** The active project and its checked-out git branch, for the left side of the status bar. */
export interface ActiveBranchInfo {
  /** Root project name as shown in the Projects panel, even when a linked worktree is selected. */
  projectName: string;
  /** The selected folder path (root project or linked worktree), for tooltips. */
  projectPath: string;
  /** Checked-out branch name, `detached @ <short-sha>`, or null when not a git repository. */
  branchLabel: string | null;
  /** True when `activeProject` is a linked worktree of the root project. */
  isWorktree: boolean;
}

function formatWorktreeBranch(worktree: GitWorktree | undefined): string | null {
  if (!worktree || !worktree.branch) return null;
  if (worktree.branch === "detached") {
    const shortSha = worktree.head.trim().slice(0, 7);
    return shortSha ? `detached @ ${shortSha}` : "detached";
  }
  return worktree.branch;
}

/**
 * Resolves the active project name and checked-out branch from the selected folder path, registered
 * projects, and known git worktrees. Returns null when no project is selected.
 */
export function activeProjectBranch(
  activeProject: string,
  projects: readonly Project[],
  projectWorktrees: Readonly<Record<string, readonly GitWorktree[]>>,
): ActiveBranchInfo | null {
  if (!activeProject) return null;

  for (const project of projects) {
    const worktrees = projectWorktrees[project.path] ?? [];
    if (isSamePath(project.path, activeProject)) {
      const wt =
        worktrees.find((w) => isSamePath(w.path, project.path)) ??
        worktrees.find((w) => w.is_main);
      return {
        projectName: project.name,
        projectPath: activeProject,
        branchLabel: formatWorktreeBranch(wt),
        isWorktree: false,
      };
    }
    const matchingWorktree = worktrees.find((w) => isSamePath(w.path, activeProject));
    if (matchingWorktree) {
      return {
        projectName: project.name,
        projectPath: activeProject,
        branchLabel: formatWorktreeBranch(matchingWorktree),
        isWorktree: !matchingWorktree.is_main,
      };
    }
  }

  const fallbackName = activeProject.split(/[\\/]/).filter(Boolean).pop() ?? activeProject;
  return {
    projectName: fallbackName,
    projectPath: activeProject,
    branchLabel: null,
    isWorktree: false,
  };
}

/** Visual tone for today's spend against an optional daily spend limit (P5). */
export type SpendTone = "normal" | "warning" | "over";

export interface SpendDisplay {
  text: string;
  tone: SpendTone;
  /** Today's spend divided by `dailyLimitUsd`, or null when no limit or spend is known. */
  ratio: number | null;
  accessibleName: string;
}

const SPEND_WARNING_RATIO = 0.8;

/**
 * Formats today's spend for the status bar and classifies it against an optional daily limit
 * (amber from 80%, red at or above 100%).
 */
export function spendDisplay(
  spendTodayUsd: number | null,
  dailyLimitUsd: number | null = null,
): SpendDisplay {
  const hasSpend =
    spendTodayUsd !== null && Number.isFinite(spendTodayUsd) && spendTodayUsd >= 0;
  const text = hasSpend ? spendText(spendTodayUsd) : "$–";
  const hasLimit =
    hasSpend &&
    dailyLimitUsd !== null &&
    Number.isFinite(dailyLimitUsd) &&
    dailyLimitUsd > 0;

  let tone: SpendTone = "normal";
  let ratio: number | null = null;
  if (hasLimit) {
    ratio = spendTodayUsd / dailyLimitUsd;
    if (ratio >= 1) tone = "over";
    else if (ratio >= SPEND_WARNING_RATIO) tone = "warning";
  }

  const accessibleName = !hasSpend
    ? "Today's spend: unknown"
    : hasLimit
      ? `Today's spend: ${text} of ${spendText(dailyLimitUsd)} daily limit`
      : `Today's spend: ${text}`;

  return { text, tone, ratio, accessibleName };
}

export interface WaitingSummary {
  count: number;
  active: boolean;
  accessibleName: string;
  tooltip: string;
}

/** Normalizes the Waiting on you count and builds its labels for the status bar. */
export function waitingSummary(rawCount: number): WaitingSummary {
  const count = Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0;
  const active = count > 0;
  const accessibleName = `Waiting on you: ${count}`;
  const tooltip = active
    ? `${count} ${count === 1 ? "item" : "items"} waiting on you — open Agents panel`
    : "Nothing waiting on you — open Agents panel";
  return { count, active, accessibleName, tooltip };
}
