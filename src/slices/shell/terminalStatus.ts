import type { TerminalInfo } from "../terminal/types.ts";
import type { Project } from "../workspace/types.ts";
import type { GitWorktree } from "../git/types.ts";
import { attentionLevel, type AttentionItem, type AttentionLevel } from "../attention/attentionQueue.ts";
import { WAITING_ON_YOU } from "../../lib/waiting.ts";
import { isSamePath, isSubpathOf } from "../../utils/paths.ts";
import { inHiddenProject, visibleProjects } from "../workspace/projectVisibility.ts";

/**
 * The five dots of the module bar's terminal status list. `waiting` and `ready` are the two levels
 * of an attention item waiting on the operator: blocked on a decision, or ready for the next prompt.
 */
export type DotStatus = "working" | "waiting" | "ready" | "idle" | "exited";

/** Each dot's status as a screen reader and the tooltip say it. */
export const DOT_STATUS_LABELS: Record<DotStatus, string> = {
  working: "working",
  waiting: WAITING_ON_YOU,
  ready: "ready",
  idle: "idle",
  exited: "exited",
};

/** Whether a dot marks a terminal waiting on the operator, at either level. */
export const waitsOnYou = (status: DotStatus): boolean => status === "waiting" || status === "ready";

/** The most rows the list shows, the +N row included, however tall the window. */
export const STATUS_ROW_CAP = 12;
/** A status row's height, in CSS px. */
export const STATUS_ROW_HEIGHT = 24;
/** The gap between one project's rows and the next's, in CSS px. */
export const PROJECT_GAP = 6;
/** The list's padding above and below its rows, together, in CSS px. */
export const STATUS_LIST_PADDING = 8;

/** The group name for terminals in no registered project, as the Projects panel heads them. */
export const OTHER_TERMINALS = "Other Terminals";

/** A starting terminal is busy, so it shows as working; a terminal with no status shows idle. */
export function dotStatus(terminal: Pick<TerminalInfo, "claude_status">): DotStatus {
  switch (terminal.claude_status) {
    case "working":
    case "starting":
      return "working";
    case "waiting":
      return "waiting";
    case "exited":
      return "exited";
    default:
      return "idle";
  }
}

/**
 * The terminals with anything waiting on the operator among `items`, each at its most urgent
 * level: `blocked` when any of its items is, else `ready`. A Group chat room's item and the spend
 * alert belong to no terminal, so they give none a dot.
 */
export function waitingTerminals(items: readonly AttentionItem[]): Map<string, AttentionLevel> {
  const levels = new Map<string, AttentionLevel>();
  for (const item of items) {
    if (item.kind === "room" || item.kind === "spend" || !item.terminalId || levels.get(item.terminalId) === "blocked") continue;
    levels.set(item.terminalId, attentionLevel(item));
  }
  return levels;
}

/**
 * A terminal's dot: `waiting` while an item in `asking` blocks it, `ready` while it waits only for
 * its next prompt, else its status.
 */
export function terminalDot(
  terminal: Pick<TerminalInfo, "id" | "claude_status">,
  asking: ReadonlyMap<string, AttentionLevel>,
): DotStatus {
  switch (asking.get(terminal.id)) {
    case "blocked":
      return "waiting";
    case "ready":
      return "ready";
    default:
      return dotStatus(terminal);
  }
}

/**
 * The worktrees of the project at `projectPath` that are listed under it as worktrees: not the main
 * one, and not the project's own folder. A project registered from a linked worktree lists that
 * folder in its own worktree list, and its terminals already belong to the project itself.
 */
export function secondaryWorktrees(projectPath: string, worktrees: readonly GitWorktree[]): GitWorktree[] {
  return worktrees.filter((wt) => !wt.is_main && !isSamePath(wt.path, projectPath));
}

/** One terminal's row: the terminal, its dot and the project group it sits in. */
export interface StatusRow {
  terminal: TerminalInfo;
  status: DotStatus;
  projectName: string;
  /** Rows of one project share a group; the list puts its gap between groups. */
  group: string;
}

/**
 * One row per terminal, in the Projects panel's order: for each project its own terminals, then
 * each worktree's terminals; then every terminal in no project, under "Other Terminals".
 *
 * A terminal in a folder inside a project that is neither a registered project nor a known
 * worktree (such as a worktree created a moment ago) is listed at the end of the deepest
 * project that holds it. The Projects panel does not list such a terminal yet; the bar still
 * gives every terminal a row.
 *
 * A terminal in `asking`, the terminals with an attention item waiting on the operator, shows
 * that item's dot (see `terminalDot`) whatever its status.
 *
 * A hidden project's terminals, in its folder, inside it or in its worktrees, get no row, and are
 * not listed under "Other Terminals" either.
 */
export function statusRows(
  terminals: readonly TerminalInfo[],
  projects: readonly Project[],
  projectWorktrees: Readonly<Record<string, readonly GitWorktree[]>>,
  asking: ReadonlyMap<string, AttentionLevel> = new Map(),
): StatusRow[] {
  // Each terminal's project: an exact project or worktree folder first, so a project nested
  // inside another keeps its own terminals, then the deepest project folder that holds it.
  const owner = new Map<string, { project: Project; nested: boolean }>();
  for (const t of terminals) {
    const exact = projects.find(
      (p) =>
        isSamePath(t.project_path, p.path) ||
        secondaryWorktrees(p.path, projectWorktrees[p.path] ?? []).some((wt) => isSamePath(t.project_path, wt.path)),
    );
    if (exact) {
      owner.set(t.id, { project: exact, nested: false });
      continue;
    }
    const holders = projects.filter((p) => isSubpathOf(t.project_path, p.path));
    const deepest = holders.sort((a, b) => b.path.length - a.path.length)[0];
    if (deepest) owner.set(t.id, { project: deepest, nested: true });
  }

  const rows: StatusRow[] = [];
  const row = (terminal: TerminalInfo, projectName: string, group: string): StatusRow => ({
    terminal,
    status: terminalDot(terminal, asking),
    projectName,
    group,
  });
  for (const project of visibleProjects(projects)) {
    const mine = terminals.filter((t) => owner.get(t.id)?.project === project);
    const inFolder = (path: string) => mine.filter((t) => !owner.get(t.id)?.nested && isSamePath(t.project_path, path));
    for (const t of inFolder(project.path)) rows.push(row(t, project.name, project.path));
    for (const wt of secondaryWorktrees(project.path, projectWorktrees[project.path] ?? [])) {
      for (const t of inFolder(wt.path)) rows.push(row(t, project.name, project.path));
    }
    for (const t of mine) if (owner.get(t.id)?.nested) rows.push(row(t, project.name, project.path));
  }
  const foldersOf = (p: Project) => [p.path, ...secondaryWorktrees(p.path, projectWorktrees[p.path] ?? []).map((wt) => wt.path)];
  for (const t of terminals) {
    if (!owner.has(t.id) && !inHiddenProject(t.project_path, projects, foldersOf)) rows.push(row(t, OTHER_TERMINALS, ""));
  }
  return rows;
}

/**
 * The order `Ctrl+Shift+B q` and the pie's Next wait visit terminals in: the waiting (blocked)
 * rows in list order, then the ready rows in list order.
 */
function waitingOrder(rows: readonly StatusRow[]): string[] {
  const ids = (status: DotStatus) => rows.filter((r) => r.status === status).map((r) => r.terminal.id);
  return [...ids("waiting"), ...ids("ready")];
}

/**
 * The waiting terminal one step from the selected one, `dir` 1 forward or -1 back. A waiting
 * selected terminal steps through the waiting order, wrapping. Any other selection goes to the
 * most urgent waiting group (blocked if any terminal is, else ready): the first row of it after
 * the selected row, or before it, in list order and wrapping; from no row, the group's first or
 * last. Null when no terminal waits.
 */
function stepWaiting(rows: readonly StatusRow[], selectedId: string | null, dir: 1 | -1): string | null {
  const order = waitingOrder(rows);
  if (order.length === 0) return null;
  const at = order.indexOf(selectedId ?? "");
  if (at !== -1) return order[(at + dir + order.length) % order.length];
  const group: DotStatus = rows.some((r) => r.status === "waiting") ? "waiting" : "ready";
  const found = rows.findIndex((r) => r.terminal.id === selectedId);
  const from = found !== -1 ? found : dir === 1 ? -1 : rows.length;
  for (let step = 1; step <= rows.length; step++) {
    const row = rows[(((from + dir * step) % rows.length) + rows.length) % rows.length];
    if (row.status === group) return row.terminal.id;
  }
  return null;
}

/** The terminal `Ctrl+Shift+B q` selects: the next one waiting (see `stepWaiting`). */
export function nextWaitingTerminal(rows: readonly StatusRow[], selectedId: string | null): string | null {
  return stepWaiting(rows, selectedId, 1);
}

/** The terminal the pie's Next wait › Prev slice selects: the previous one waiting (see `stepWaiting`). */
export function prevWaitingTerminal(rows: readonly StatusRow[], selectedId: string | null): string | null {
  return stepWaiting(rows, selectedId, -1);
}

const urgent = (row: StatusRow) => row.status === "waiting" || row.status === "exited";

/**
 * The rows that show when `cap` rows fit. At or below the cap every row shows in order, so rows
 * never reorder. Past it one row goes to +N: waiting and exited terminals take the rest first,
 * then ready ones (the first ones, if there are more than fit), the others fill what is left in
 * order, and the shown rows keep their order. `hidden` is the N.
 */
export function capStatusRows(rows: readonly StatusRow[], cap = STATUS_ROW_CAP): { rows: StatusRow[]; hidden: number } {
  if (rows.length <= cap) return { rows: [...rows], hidden: 0 };
  const slots = Math.max(cap - 1, 0);
  const urgentRows = rows.filter(urgent).slice(0, slots);
  const readyRows = rows.filter((r) => r.status === "ready").slice(0, slots - urgentRows.length);
  const taken = urgentRows.length + readyRows.length;
  const fill = rows.filter((r) => !urgent(r) && r.status !== "ready").slice(0, slots - taken);
  const shown = new Set([...urgentRows, ...readyRows, ...fill]);
  const kept = rows.filter((r) => shown.has(r));
  return { rows: kept, hidden: rows.length - kept.length };
}

/** How tall the list is with `rows` shown and `hidden` behind a +N row, in CSS px. */
export function statusListHeight(rows: readonly StatusRow[], hidden: number): number {
  const gaps = rows.filter((r, i) => i > 0 && rows[i - 1].group !== r.group).length;
  return STATUS_LIST_PADDING + (rows.length + (hidden > 0 ? 1 : 0)) * STATUS_ROW_HEIGHT + gaps * PROJECT_GAP;
}

/**
 * The capped rows that fit in `maxHeight` px: up to {@link STATUS_ROW_CAP} rows, fewer on a
 * short window, with the same priority as {@link capStatusRows}. When not even one row fits, the
 * list is the +N row alone. A null `maxHeight` (not measured yet) applies the cap only.
 */
export function fitStatusRows(rows: readonly StatusRow[], maxHeight: number | null): { rows: StatusRow[]; hidden: number } {
  for (let cap = STATUS_ROW_CAP; cap > 1; cap--) {
    const capped = capStatusRows(rows, cap);
    if (maxHeight === null || statusListHeight(capped.rows, capped.hidden) <= maxHeight) return capped;
  }
  return capStatusRows(rows, 1);
}
