// The action card model (#1109): which action cards the Projects panel shows, worked out from one
// snapshot of what the panel has read, so every rule is in one pure function.

import type { GithubIssue } from "../github/types.ts";
import type { RepoTickets } from "../rail/pipelineReads.ts";
import { readyToStart } from "../rail/ticketLane.ts";
import { formatTimeAgo } from "../../lib/dates.ts";

/** What the model reads about one project. */
export interface ProjectSnapshot {
  projectPath: string;
  /** The project's tickets as the pipeline last read them, or null while they are unread. */
  tickets: RepoTickets | null;
  /** The numbers of the project's own tickets a terminal holds, which are not on Ready to start. */
  linked: ReadonlySet<number>;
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
  /** The branch a new worktree gets unless the operator edits it: `feat/<N>-<slug>`. */
  branch: string;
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

/** Whether an agent can take `issue`: it has `ready-for-agent` and no `wayfinder:*` label. GitHub matches label names without case. */
function forAgent(issue: GithubIssue): boolean {
  const names = issue.labels.map((l) => l.name.toLowerCase());
  return names.includes(READY_FOR_AGENT) && !names.some((n) => n.startsWith("wayfinder:"));
}

/** The project's Implement card, or null when no ticket on its Ready to start qualifies. */
function implementCard(project: ProjectSnapshot): ImplementCard | null {
  const read = project.tickets;
  if (!read) return null;
  for (const issue of readyToStart({ open: read.open, viewer: read.viewer, linked: project.linked })) {
    const repo = forAgent(issue) ? repoOf(issue) : null;
    if (!repo) continue;
    return {
      type: "implement",
      projectPath: project.projectPath,
      repo,
      number: issue.number,
      title: issue.title,
      url: issue.url,
      readAt: read.readAt,
      why: `#${issue.number} is next on Ready to start for an agent`,
      branch: branchFor(issue.number, issue.title),
    };
  }
  return null;
}

/**
 * The action cards for `snapshot`.
 *
 * **Implement ticket:** each project gets at most one, for the lowest-numbered ticket on its Ready
 * to start that has the `ready-for-agent` label, no `wayfinder:*` label, and a URL that names its
 * repository. Ready to start itself is not filtered.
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
