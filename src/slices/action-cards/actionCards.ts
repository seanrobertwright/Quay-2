// The action card model (#1109): which action cards the Projects panel shows, worked out from one
// snapshot of what the panel has read, so every rule is in one pure function.

import type { GithubIssue } from "../github/types.ts";
import { isAgentRunKind, type TerminalInfo } from "../terminal/types.ts";
import { formatTimeAgo } from "../../lib/dates.ts";

/** What the model reads about one project. */
export interface ProjectSnapshot {
  projectPath: string;
  /**
   * The project's Ready to start as the pipeline last read it, every ticket and not only the rows
   * shown, with when that read started in epoch ms; null while the project's tickets are unread.
   */
  readyToStart: { tickets: readonly GithubIssue[]; readAt: number } | null;
  /** The terminals working in the project or one of its worktrees, in the order Quay lists them, each with its link as Quay holds it; none when absent. */
  terminals?: readonly CardTerminal[];
}

/** What the model reads about a terminal. */
export type CardTerminal = Pick<TerminalInfo, "id" | "name" | "project_path" | "run_kind" | "claude_status" | "link">;

/** An existing terminal an Implement card can send to. */
export interface IdleTerminal {
  id: string;
  name: string;
  /** The terminal's project path when the card was drawn: the folder the card names. */
  folder: string;
}

/** Everything `actionCards` reads. */
export interface CardSnapshot {
  projects: readonly ProjectSnapshot[];
  now: number;
}

/** An Implement ticket card: start a ticket on Ready to start that an agent can take. */
export interface ImplementCard {
  type: "implement";
  projectPath: string;
  /** `owner/name` of the ticket's repository, read from its URL. */
  repo: string;
  number: number;
  /** The ticket's title as GitHub gave it: untrusted text. */
  title: string;
  url: string;
  /** When the data the card was drawn from was read, in epoch ms. */
  readAt: number;
  /** Why the card appeared, in one line. */
  why: string;
  /** The branch the work goes on unless the operator edits it: `feat/<N>-<slug>`. */
  branch: string;
  /**
   * The existing terminals the Send to list offers after the new worktree: each idle agent
   * terminal of the project with no ticket slot and no pull request slot, in the order Quay lists them.
   */
  idleTerminals: readonly IdleTerminal[];
}

/**
 * What `card` was drawn from: every field but `readAt` and `idleTerminals`, so a field added to
 * `ImplementCard` counts without anyone listing it. Two draws that give the same value say the same
 * thing; a draw that gives another value is a redraw, which drops prompt edits. The terminals on
 * offer come and go as they work, which changes the Send to list but is not a redraw.
 */
export function drawnFrom(card: ImplementCard): string {
  const { readAt: _readAt, idleTerminals: _idleTerminals, ...drawn } = card;
  return JSON.stringify(drawn);
}

/** An action card. Only the Implement ticket card exists so far. */
export type ActionCard = ImplementCard;

/** What `actionCards` works out. */
export interface ActionCards {
  /** Each project's cards, in project order. */
  cards: ActionCard[];
}

/** A GitHub issue URL, `https://<host>/<owner>/<name>/issues/<number>`. */
const ISSUE_URL = /^https:\/\/[A-Za-z0-9.-]+\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/issues\/([1-9][0-9]*)$/;

/** `owner/name` of `issue`'s repository, from its URL, or null when the URL is not an issue URL for its number. */
function repoOf(issue: GithubIssue): string | null {
  const match = ISSUE_URL.exec(issue.url);
  if (!match || Number(match[3]) !== issue.number) return null;
  return `${match[1]}/${match[2]}`;
}

/** The most characters a branch slug keeps from a title. */
const SLUG_MAX = 40;

/**
 * `title` as a branch slug: lower case, accents dropped, each run of other characters a single
 * `-`, at most `SLUG_MAX` characters, cut at a word where it can be. Empty when nothing is left.
 */
function slugOf(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= SLUG_MAX) return slug;
  const cut = slug.slice(0, SLUG_MAX + 1).lastIndexOf("-");
  return cut > 0 ? slug.slice(0, cut) : slug.slice(0, SLUG_MAX);
}

/** The branch an Implement card offers for ticket `number` titled `title`: `feat/<N>-<slug>`, or `feat/<N>` with no slug. */
function branchFor(number: number, title: string): string {
  const slug = slugOf(title);
  return slug ? `feat/${number}-${slug}` : `feat/${number}`;
}

/** The label that says an agent can take a ticket. */
export const READY_FOR_AGENT = "ready-for-agent";

/**
 * Whether an agent can take `issue`: it has `ready-for-agent`, no `wayfinder:*` label and no
 * sub-issues. GitHub matches label names without case.
 */
function forAgent(issue: GithubIssue): boolean {
  if ((issue.subIssueCount ?? 0) > 0) return false;
  const names = issue.labels.map((l) => l.name.toLowerCase());
  return names.includes(READY_FOR_AGENT) && !names.some((n) => n.startsWith("wayfinder:"));
}

/** Why a terminal can't take an Implement card's ticket: it runs no agent, it isn't idle, or its link holds a ticket or a pull request. */
export type TicketBlocker = "not_agent" | "not_idle" | "linked";

/**
 * Why an Implement card can't send to `terminal`, or null when it can: an idle agent terminal with
 * no ticket slot and no pull request slot. The Send to list offers the terminals this passes, and
 * the send checks it again.
 */
export function ticketBlocker(terminal: CardTerminal): TicketBlocker | null {
  if (!isAgentRunKind(terminal.run_kind)) return "not_agent";
  if (terminal.claude_status !== "idle") return "not_idle";
  if (terminal.link?.ticket || terminal.link?.pull_request) return "linked";
  return null;
}

/** The project's Implement card, or null when no ticket on its Ready to start qualifies. */
function implementCard(project: ProjectSnapshot): ImplementCard | null {
  const read = project.readyToStart;
  if (!read) return null;
  let card: ImplementCard | null = null;
  for (const issue of read.tickets) {
    const repo = forAgent(issue) ? repoOf(issue) : null;
    if (!repo || (card && card.number < issue.number)) continue;
    card = {
      type: "implement",
      projectPath: project.projectPath,
      repo,
      number: issue.number,
      title: issue.title,
      url: issue.url,
      readAt: read.readAt,
      why: `#${issue.number} is next on Ready to start for an agent`,
      branch: branchFor(issue.number, issue.title),
      idleTerminals: [],
    };
  }
  if (card) {
    card.idleTerminals = (project.terminals ?? []).filter((t) => ticketBlocker(t) === null).map((t) => ({ id: t.id, name: t.name, folder: t.project_path }));
  }
  return card;
}

/**
 * The action cards for `snapshot`.
 *
 * **Implement ticket:** each project gets at most one, for the lowest-numbered ticket on its Ready
 * to start that has the `ready-for-agent` label, no `wayfinder:*` label, no sub-issues, and a URL
 * that names its repository. The caller gives Ready to start as the panel lists it, and the model only picks from it.
 * The card offers the project's idle agent terminals whose link is empty as targets besides a new worktree.
 */
export function actionCards(snapshot: CardSnapshot): ActionCards {
  const cards = snapshot.projects.flatMap((project) => {
    const card = implementCard(project);
    return card ? [card] : [];
  });
  return { cards };
}

/** A card's age, from when its data was read: "as of just now", "as of 3 min ago". */
export function asOfText(readAt: number, now: number): string {
  return `as of ${formatTimeAgo(readAt, now)}`;
}
