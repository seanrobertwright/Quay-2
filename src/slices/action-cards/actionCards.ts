// The action card model (#1109, #1113, #1115, #1116, #1117, #1119): which action cards the Projects panel
// shows, whether each one starts open, whether each one's data is stale, and the card record's `shown`
// and `gone` lines, worked out from one snapshot of what the panel has read, so every rule is in one
// pure function.

import type { GithubIssue, PullRequestReadiness } from "../github/types.ts";
import { isAgentRunKind, type LinkRef, type TerminalInfo, type TerminalLink } from "../terminal/types.ts";
import { formatLargestUnit, formatTimeAgo } from "../../lib/dates.ts";
import { checksText } from "../github/checks.ts";
import { repoKey, sameRepo } from "../github/repos.ts";
import {
  EMPTY_CARD_STORE,
  REPO,
  SHA,
  cardKeyOf,
  isDismissed,
  isReviewed,
  keptCardId,
  pruneCardStore,
  sameCardKey,
  type CardKey,
  type CardStore,
  type ReadPullRequest,
  type ReadReadyToStart,
  type ShownRecord,
} from "./cardStore.ts";
import { cardEvent, type CardEvent, type GoneReason } from "./cardRecord.ts";

/**
 * The version of the rules for when a card appears, which each `shown` line carries so the record's
 * numbers before and after a change to them don't blur together. Raise it whenever those rules change.
 */
export const CARD_RULES_VERSION = 1;

/** What the model reads about one project. */
export interface ProjectSnapshot {
  projectPath: string;
  /**
   * The project's Ready to start as the pipeline last read it, every ticket and not only the rows
   * shown, with when that read started in epoch ms; null while the project's tickets are unread.
   * `complete` says the read held every open ticket, and `repo` names the repository it read,
   * `owner/name`; only a complete read of a known repository says a dismissed ticket left Ready to
   * start. Both are absent when unknown.
   */
  readyToStart: { tickets: readonly GithubIssue[]; readAt: number; complete?: boolean; repo?: string | null } | null;
  /** The terminals working in the project or one of its worktrees, in the order Quay lists them, each with its link as Quay holds it; none when absent. */
  terminals?: readonly CardTerminal[];
}

/** What the model reads about a terminal: the terminal, and its lane's pull request as last read. */
export type CardTerminal = Pick<TerminalInfo, "id" | "name" | "project_path" | "run_kind" | "claude_status" | "status_since" | "link"> & {
  /**
   * The pull request the terminal's lane last read, with when that read started in epoch ms;
   * absent or null while it is unread or the terminal has no lane.
   */
  pullRequest?: { read: PullRequestReadiness; readAt: number } | null;
};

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
  /** The card store as last read; empty when absent. */
  store?: CardStore;
  now: number;
  /**
   * The link of every terminal Quay has, in any project or none, as Quay holds it; null or absent
   * while Quay hasn't listed its terminals. Only this says a Review card's terminal closed.
   */
  terminalLinks?: readonly (TerminalLink | null | undefined)[] | null;
  /** Makes the `card_id` of a card shown for the first time; a random UUID when absent. */
  newCardId?: () => string;
}

/** An Implement ticket card: start a ticket on Ready to start that an agent can take. */
export interface ImplementCard {
  type: "implement";
  /** The card's id in the card record, kept in the card store, so a restart or a remount is never a new card. */
  cardId: string;
  projectPath: string;
  /** `owner/name` of the ticket's repository, read from its URL. */
  repo: string;
  number: number;
  /** The ticket's title as GitHub gave it: untrusted text. */
  title: string;
  url: string;
  /** When the data the card was drawn from was read, in epoch ms. */
  readAt: number;
  /** Whether that data is more than `CARD_STALE_MS` old, so the card's age is drawn in the warning colour. */
  stale: boolean;
  /** Whether the card starts open, as one of the `CARD_CAP` it ranks into, or as a chip on its row: see `actionCards`. */
  open: boolean;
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

/** The lane terminal a Review card was drawn for, as the card names it to the send. */
export interface LaneTerminal {
  id: string;
  name: string;
  /** The terminal's project path when the card was drawn: the folder the card names. */
  folder: string;
  /** The ticket and pull request its link held when the card was drawn. */
  ticket: LinkRef;
  pullRequest: LinkRef;
}

/** A Review changes card: review an open pull request whose lane's terminal has stopped working. */
export interface ReviewCard {
  type: "review";
  /** The card's id in the card record, kept in the card store, so a restart or a remount is never a new card. */
  cardId: string;
  projectPath: string;
  /** `owner/name` of the pull request's repository. */
  repo: string;
  /** The pull request's number. */
  number: number;
  /** The pull request's page, an `https` URL that names its repository and number. */
  url: string;
  /** The pull request's head commit when the card was drawn: the review is recorded against it. */
  headSha: string;
  /** When the pull request the card was drawn from was read, in epoch ms. */
  readAt: number;
  /** Whether that read is more than `CARD_STALE_MS` old, so the card's age is drawn in the warning colour. */
  stale: boolean;
  /** Whether the card starts open, as one of the `CARD_CAP` it ranks into, or as a chip on its row: see `actionCards`. */
  open: boolean;
  /** Why the card appeared, in one line. */
  why: string;
  lane: LaneTerminal;
  /** The card's one target, which follows its lane terminal's state. */
  target: ReviewCardTarget;
}

/**
 * Where a Review card sends: the lane's own terminal when it is an idle Claude Code terminal, else
 * a new Claude Code terminal in the lane terminal's folder, with the line that says why.
 */
export type ReviewCardTarget = { kind: "lane_terminal" } | { kind: "new_terminal_in_folder"; because: string };

/** An action card: Implement ticket or Review changes. */
export type ActionCard = ImplementCard | ReviewCard;

/** An action card as the rules draw it, before `giveCardIds` gives it its `card_id`. */
type IdlessCard = Omit<ImplementCard, "cardId"> | Omit<ReviewCard, "cardId">;

/**
 * What `card` was drawn from: every field but `readAt`, `stale`, `open` and those that change while the same card
 * stands, so a field added to a card counts without anyone listing it. Two draws that give the same
 * value say the same thing; a draw that gives another value is a redraw, which drops prompt edits.
 * An Implement card's terminals on offer come and go as they work, which changes its Send to list
 * but is not a redraw; a Review card's why line counts its terminal's idle time, and its target line
 * follows its terminal's state, so neither is a redraw either.
 */
export function drawnFrom(card: ActionCard): string {
  if (card.type === "review") {
    const { readAt: _readAt, stale: _stale, open: _open, why: _why, target: _target, ...drawn } = card;
    return JSON.stringify(drawn);
  }
  const { readAt: _readAt, stale: _stale, open: _open, idleTerminals: _idleTerminals, ...drawn } = card;
  return JSON.stringify(drawn);
}

/** The key the card store keeps `card` under: see `CardKey`. */
export function cardKey(card: ActionCard | IdlessCard): CardKey {
  return cardKeyOf(card);
}

/** A card the operator dismissed, which would be drawn but for its dismissal. */
export interface DismissedCard {
  projectPath: string;
  /** The key its dismissal is kept under. */
  key: CardKey;
  /** An Implement ticket card's ticket title as GitHub gave it, untrusted text; null for Review changes. */
  title: string | null;
  /** The card's id in the card record, for its Undo and Restore lines; null for a card dismissed before Quay kept it. */
  cardId: string | null;
}

/** The dismissed card `card` leaves in `projectPath` once the operator dismisses it. */
export function dismissedCard(card: ActionCard): DismissedCard {
  return { projectPath: card.projectPath, key: cardKey(card), title: card.type === "implement" ? card.title : null, cardId: card.cardId };
}

/** What `actionCards` works out. */
export interface ActionCards {
  /** Each project's cards, in project order, each saying whether it starts open. */
  cards: ActionCard[];
  /**
   * Each project's dismissed cards, in project order: each Implement ticket card whose ticket
   * would qualify but for its dismissal, lowest number first, then each Review changes card that
   * would be drawn but for its dismissal. None of them counts toward `CARD_CAP`.
   */
  dismissed: DismissedCard[];
  /**
   * The card store with a shown record for each card shown for the first time, without those of the
   * cards that ended, and with the records whose subject went pruned: the snapshot's own store when
   * nothing changed.
   */
  store: CardStore;
  /** The card record's lines to write: `shown` for each card shown for the first time, and `gone` for each that ended. */
  events: CardEvent[];
  /**
   * When a lane that qualifies but for its 60 seconds reaches them, the earliest first, in epoch
   * ms: the model gives another answer then without new data. Null when no lane waits.
   */
  wakeAt: number | null;
  /**
   * When the first card whose data is not yet stale becomes stale, in epoch ms: the model draws it in
   * the warning colour then without new data. Null when no card is fresh.
   */
  staleAt: number | null;
}

/** How old a card's data may get before its age is drawn in the warning colour, in ms. */
export const CARD_STALE_MS = 10 * 60_000;

/** Whether data read at `readAt` is more than `CARD_STALE_MS` old at `now`. */
const isStale = (readAt: number, now: number) => now - readAt > CARD_STALE_MS;

/** A GitHub issue URL, `https://<host>/<owner>/<name>/issues/<number>`. */
const ISSUE_URL = /^https:\/\/[A-Za-z0-9.-]+\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/issues\/([1-9][0-9]*)$/;

/** `owner/name` of `issue`'s repository, from its URL, or null when the URL is not an issue URL for its number. */
export function repoOf(issue: GithubIssue): string | null {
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

/** Why an agent can't take a ticket: it has sub-issues, a `wayfinder:*` label, or no `ready-for-agent` label. */
export type AgentBlocker = "sub_issues" | "wayfinder" | "no_label";

/**
 * Why an agent can't take `issue`, or null when it can: it has `ready-for-agent`, no `wayfinder:*`
 * label and no sub-issues. GitHub matches label names without case. The card model draws an
 * Implement card only for a ticket this passes, and the send checks it again.
 */
export function agentBlocker(issue: Pick<GithubIssue, "labels" | "subIssueCount">): AgentBlocker | null {
  if ((issue.subIssueCount ?? 0) > 0) return "sub_issues";
  const names = issue.labels.map((l) => l.name.toLowerCase());
  if (names.some((n) => n.startsWith("wayfinder:"))) return "wayfinder";
  if (!names.includes(READY_FOR_AGENT)) return "no_label";
  return null;
}

/** Whether an agent can take `issue`: see `agentBlocker`. */
const forAgent = (issue: GithubIssue): boolean => agentBlocker(issue) === null;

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

/**
 * The project's Implement card, or null when no ticket on its Ready to start qualifies, and the
 * tickets that would qualify but that `store` holds dismissed, lowest number first.
 */
function implementCard(project: ProjectSnapshot, store: CardStore, now: number): { card: Omit<ImplementCard, "cardId"> | null; dismissed: DismissedCard[] } {
  const read = project.readyToStart;
  if (!read) return { card: null, dismissed: [] };
  let card: Omit<ImplementCard, "cardId"> | null = null;
  const dismissed: DismissedCard[] = [];
  for (const issue of read.tickets) {
    const repo = forAgent(issue) ? repoOf(issue) : null;
    if (!repo) continue;
    const key: CardKey = { type: "implement", repo, number: issue.number };
    if (isDismissed(store, key)) {
      dismissed.push({ projectPath: project.projectPath, key, title: issue.title, cardId: keptCardId(store, key) });
      continue;
    }
    if (card && card.number < issue.number) continue;
    card = {
      type: "implement",
      projectPath: project.projectPath,
      repo,
      number: issue.number,
      title: issue.title,
      url: issue.url,
      readAt: read.readAt,
      stale: isStale(read.readAt, now),
      open: false,
      why: `#${issue.number} is next on Ready to start for an agent`,
      branch: branchFor(issue.number, issue.title),
      idleTerminals: [],
    };
  }
  if (card) {
    card.idleTerminals = (project.terminals ?? []).filter((t) => ticketBlocker(t) === null).map((t) => ({ id: t.id, name: t.name, folder: t.project_path }));
  }
  return { card, dismissed: dismissed.sort((a, b) => a.key.number - b.key.number) };
}

/** A GitHub pull request URL, `https://<host>/<owner>/<name>/pull/<number>`. */
const PULL_URL = /^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/([1-9][0-9]*)$/;

/** How long a lane's terminal must have stopped working before its Review card appears, in ms. */
export const REVIEW_SETTLE_MS = 60_000;

/** The terminal states that count as not working. */
const STOPPED: ReadonlySet<string> = new Set(["idle", "waiting", "exited"]);

/**
 * A Review card's why line: "PR #574 ready for review · claude-3 idle 3m · +120 −30 in 6 files ·
 * checks passing", with the terminal's state and how long it has held, and the lane's words for checks.
 */
function reviewWhy(read: PullRequestReadiness, terminal: CardTerminal, since: number, now: number): string {
  const files = read.changedFiles === 1 ? "1 file" : `${read.changedFiles} files`;
  return [
    `PR #${read.number} ready for review`,
    `${terminal.name} ${terminal.claude_status} ${formatLargestUnit(now - since)}`,
    `+${read.additions} −${read.deletions} in ${files}`,
    checksText(read.checks),
  ].join(" · ");
}

/** Why a lane's terminal can't take its Review card's review: it doesn't run Claude Code, or it isn't idle. */
export type ReviewBlocker = "not_claude" | "not_idle";

/**
 * Why a Review card can't send to its lane's `terminal`, or null when it can: an idle Claude Code
 * terminal, since `/code-review` is Claude Code's. The card offers the terminal only when this
 * passes, and the send checks it again.
 */
export function reviewBlocker(terminal: Pick<CardTerminal, "run_kind" | "claude_status">): ReviewBlocker | null {
  if (terminal.run_kind !== "claude") return "not_claude";
  if (terminal.claude_status !== "idle") return "not_idle";
  return null;
}

/** A Review card's target: its lane's `terminal` when that can take the review, else a new Claude Code terminal in its folder, saying why. */
function reviewTarget(terminal: CardTerminal): ReviewCardTarget {
  const blocker = reviewBlocker(terminal);
  if (blocker === null) return { kind: "lane_terminal" };
  const state =
    blocker === "not_claude" ? "doesn't run Claude Code" : terminal.claude_status === "exited" ? "has exited" : "is waiting on you";
  return { kind: "new_terminal_in_folder", because: `${terminal.name} ${state}, so the review starts in a new Claude Code terminal` };
}

/** A pull request's key: its repository, without case as GitHub matches it, and its number. */
const pullRequestKey = (repo: string, number: number) => `${repoKey(repo)}#${number}`;

/** The lane of `terminal`: its ticket slot, its pull request slot and that pull request as read; null when any is missing. */
function laneOf(terminal: CardTerminal) {
  const ticket = terminal.link?.ticket;
  const prSlot = terminal.link?.pull_request;
  const pr = terminal.pullRequest;
  if (!ticket || !prSlot || !pr || pr.read.number !== prSlot.number) return null;
  return { ticket, prSlot, pr };
}

/**
 * The terminal each pull request's Review card may go with: of the lane terminals holding it, the
 * one whose pull request slot was set most recently, the first listed on a tie.
 */
function newestHolders(projects: readonly ProjectSnapshot[]): Map<string, CardTerminal> {
  const holders = new Map<string, CardTerminal>();
  for (const terminal of projects.flatMap((p) => p.terminals ?? [])) {
    const lane = laneOf(terminal);
    if (!lane) continue;
    const key = pullRequestKey(lane.pr.read.repo, lane.pr.read.number);
    const held = holders.get(key);
    if (!held || lane.prSlot.at > (laneOf(held)?.prSlot.at ?? -Infinity)) holders.set(key, terminal);
  }
  return holders;
}

/**
 * What a lane's Review card rules give: the card with when its terminal stopped working, the card
 * the operator dismissed at its head, or the time a lane that qualifies but for its 60 seconds
 * reaches them.
 */
type LaneReview = { kind: "card"; card: Omit<ReviewCard, "cardId">; since: number } | { kind: "dismissed"; dismissed: DismissedCard } | { kind: "wait"; wakeAt: number };

/**
 * The Review card for the lane of `terminal` in `project`, the card dismissed at its head, the time
 * its lane reaches its 60 seconds, or null when it gets no card. Only the pull request's newest
 * holder in `holders` gets one. A card dismissed at its head waits for nothing, since it stays
 * hidden however long the terminal waits.
 */
function reviewCard(
  project: ProjectSnapshot,
  terminal: CardTerminal,
  holders: ReadonlyMap<string, CardTerminal>,
  store: CardStore,
  now: number,
): LaneReview | null {
  const lane = laneOf(terminal);
  if (!lane) return null;
  const { ticket, prSlot, pr } = lane;
  if (holders.get(pullRequestKey(pr.read.repo, pr.read.number)) !== terminal) return null;
  const { read } = pr;
  if (terminal.run_kind === "archon" || read.state !== "OPEN" || read.isDraft) return null;
  if (read.reviewDecision === "APPROVED" || read.reviewDecision === "CHANGES_REQUESTED") return null;
  const urlMatch = PULL_URL.exec(read.url);
  if (!urlMatch || Number(urlMatch[1]) !== read.number || !REPO.test(read.repo) || !SHA.test(read.headRefOid)) return null;
  if (isReviewed(store, { repo: read.repo, number: read.number, headSha: read.headRefOid })) return null;
  const key: CardKey = { type: "review", repo: read.repo, number: read.number, headSha: read.headRefOid };
  const dismissed = isDismissed(store, key);
  const since = terminal.status_since;
  if (since === undefined || !STOPPED.has(terminal.claude_status)) return null;
  if (now - since < REVIEW_SETTLE_MS) return dismissed ? null : { kind: "wait", wakeAt: since + REVIEW_SETTLE_MS };
  if (dismissed) return { kind: "dismissed", dismissed: { projectPath: project.projectPath, key, title: null, cardId: keptCardId(store, key) } };
  const card: Omit<ReviewCard, "cardId"> = {
    type: "review",
    projectPath: project.projectPath,
    repo: read.repo,
    number: read.number,
    url: read.url,
    headSha: read.headRefOid,
    readAt: pr.readAt,
    stale: isStale(pr.readAt, now),
    open: false,
    why: reviewWhy(read, terminal, since, now),
    lane: {
      id: terminal.id,
      name: terminal.name,
      folder: terminal.project_path,
      ticket: { repo: ticket.repo, number: ticket.number },
      pullRequest: { repo: prSlot.repo, number: prSlot.number },
    },
    target: reviewTarget(terminal),
  };
  return { kind: "card", card, since };
}

/**
 * `cards`, each with its `card_id`: the one `store` keeps under its key, or a new one from `newCardId`,
 * which adds a shown record and a `shown` line saying whether the card starts collapsed as a chip.
 */
function giveCardIds(
  cards: readonly IdlessCard[],
  store: CardStore,
  now: number,
  newCardId: () => string,
): { cards: ActionCard[]; shown: readonly ShownRecord[]; events: CardEvent[] } {
  const added: ShownRecord[] = [];
  const events: CardEvent[] = [];
  const named = cards.map((card): ActionCard => {
    const key = cardKey(card);
    const kept = keptCardId(store, key);
    if (kept !== null) return { ...card, cardId: kept };
    const cardId = newCardId();
    added.push({ ...key, cardId, at: now });
    events.push(cardEvent(key, cardId, { event: "shown", collapsed: !card.open, rules: CARD_RULES_VERSION }));
    return { ...card, cardId };
  });
  return { cards: named, shown: added.length ? [...store.shown, ...added] : store.shown, events };
}

/**
 * Why the card `key` names stopped qualifying, by what `projects` show for certain, or null when they
 * show nothing that ends it, as when a read failed or hasn't landed.
 *
 * An Implement ticket card ends as `linked_elsewhere` once a terminal of a project holds its ticket.
 * A Review changes card goes by the lane terminal that holds its pull request, the one whose pull
 * request slot was set most recently: by that lane's read, `pr_closed_or_merged`, `head_moved`,
 * `pr_draft` or `review_decided`, in that order; else `terminal_working` once the terminal is working.
 * With no such terminal, it ends as `terminal_closed` once `terminalLinks` lists every terminal and
 * no pull request slot among them holds its number in its repository or in a terminal's own.
 */
function goneReason(key: CardKey, projects: readonly ProjectSnapshot[], terminalLinks: CardSnapshot["terminalLinks"]): GoneReason | null {
  if (key.type === "implement") {
    const linked = projects.some((p) =>
      (p.terminals ?? []).some((t) => {
        const slot = t.link?.ticket;
        if (!slot || slot.number !== key.number) return false;
        const repo = slot.repo ?? p.readyToStart?.repo;
        return !!repo && sameRepo(repo, key.repo);
      }),
    );
    return linked ? "linked_elsewhere" : null;
  }
  const holders = projects.flatMap((p) => (p.terminals ?? []).filter((t) => holdsLaneOf(t, p, key)));
  const holder = holders.reduce<CardTerminal | null>((newest, t) => (newest && (newest.link?.pull_request?.at ?? 0) >= (t.link?.pull_request?.at ?? 0) ? newest : t), null);
  if (!holder) {
    const held = terminalLinks?.some((link) => {
      const slot = link?.pull_request;
      return !!slot && slot.number === key.number && (slot.repo === null || sameRepo(slot.repo, key.repo));
    });
    return terminalLinks && !held ? "terminal_closed" : null;
  }
  const read = holder.pullRequest?.read;
  if (read && read.number === key.number) {
    if (read.state !== "OPEN") return "pr_closed_or_merged";
    if (read.headRefOid !== key.headSha) return "head_moved";
    if (read.isDraft) return "pr_draft";
    if (read.reviewDecision === "APPROVED" || read.reviewDecision === "CHANGES_REQUESTED") return "review_decided";
  }
  return holder.claude_status === "working" ? "terminal_working" : null;
}

/**
 * Whether `terminal`, of `project`, holds a lane on the pull request `key` names: a ticket slot, and
 * a pull request slot with its number in its repository, the terminal's own when the slot names none.
 */
function holdsLaneOf(terminal: CardTerminal, project: ProjectSnapshot, key: CardKey): boolean {
  const slot = terminal.link?.pull_request;
  if (!terminal.link?.ticket || !slot || slot.number !== key.number) return false;
  const repo = slot.repo ?? terminal.pullRequest?.read.repo ?? project.readyToStart?.repo;
  return !!repo && sameRepo(repo, key.repo);
}

/**
 * `shown` without the records of the cards that ended, and a `gone` line for each card that ended
 * with no action of the operator's. A record whose card is neither drawn nor dismissed ends once
 * `goneReason` finds why. A card the operator ended writes no `gone`: one sent from ends on the same
 * evidence, silently, and one whose review `store` holds as sent ends at once; while `store` holds
 * a card dismissed, its record stays, so Undo or Restore brings back the same card.
 */
function endCards(
  shown: readonly ShownRecord[],
  drawn: readonly CardKey[],
  store: CardStore,
  { projects, terminalLinks }: CardSnapshot,
): { shown: readonly ShownRecord[]; events: CardEvent[] } {
  const events: CardEvent[] = [];
  const kept = shown.filter((record) => {
    if (drawn.some((key) => sameCardKey(key, record)) || isDismissed(store, record)) return true;
    if (record.type === "review" && isReviewed(store, record)) return false;
    const reason = goneReason(record, projects, terminalLinks);
    if (reason === null) return true;
    if (!record.sent) events.push(cardEvent(record, record.cardId, { event: "gone", reason }));
    return false;
  });
  return { shown: kept.length === shown.length ? shown : kept, events };
}

/** The most action cards that start open across all projects; every other card starts as a chip on its row. */
export const CARD_CAP = 10;

/**
 * Opens the first `CARD_CAP` of `cards` as ranked: Review cards before Implement cards, Reviews by
 * when their terminal stopped working in `sinceOf`, the earliest first, and otherwise in the order given.
 */
function openRanked(cards: readonly IdlessCard[], sinceOf: ReadonlyMap<IdlessCard, number>): void {
  const reviews = cards.filter((card) => card.type === "review").sort((a, b) => (sinceOf.get(a) ?? 0) - (sinceOf.get(b) ?? 0));
  const tickets = cards.filter((card) => card.type === "implement");
  for (const card of [...reviews, ...tickets].slice(0, CARD_CAP)) card.open = true;
}

/**
 * The action cards for `snapshot`.
 *
 * **Implement ticket:** each project gets at most one, for the lowest-numbered ticket on its Ready
 * to start that has the `ready-for-agent` label, no `wayfinder:*` label, no sub-issues, and a URL
 * that names its repository, and that the operator has not dismissed: a dismissed ticket passes the
 * card to the next one. The caller gives Ready to start as the panel lists it, and the model only picks from it.
 * The card offers the project's idle agent terminals whose link is empty as targets besides a new worktree.
 *
 * **Review changes:** a lane gets one when its terminal holds a ticket slot and a pull request
 * slot, that pull request reads open and not draft with an `https` URL that names it, the terminal
 * has been idle, waiting or exited for `REVIEW_SETTLE_MS` by `status_since`, and its run kind is not
 * `archon`. GitHub's `APPROVED` or `CHANGES_REQUESTED`, a review sent from a card at the pull
 * request's head, or a dismissal at that head, hides it; new commits that move the head end the
 * dismissal, and the card comes back once the terminal has again stopped for `REVIEW_SETTLE_MS`. A pull request held by two lane terminals is decided by the one whose
 * pull request slot was set most recently: the card goes with it, or nowhere while it doesn't
 * qualify. The card's one target is its lane's terminal when that is an idle Claude Code terminal,
 * and otherwise a new Claude Code terminal in the lane terminal's folder, with the line that says why.
 *
 * **The cap:** at most `CARD_CAP` cards start open across all projects. Review cards take the slots
 * first, the one whose terminal stopped working earliest by `status_since` first, then Implement
 * cards in project order; cards that tie keep the order they come in. Every other card starts
 * closed, as a chip on its row. The ranking decides only which cards start open: each card stays in
 * its project's list, under its own row.
 *
 * A card whose data was read more than `CARD_STALE_MS` before `now` is stale. Its age counts from
 * the last read of its data that landed, so a failed read only lets it grow.
 *
 * **Dismissed cards** come back in `dismissed` instead of `cards`, so none counts toward the cap.
 *
 * **The card record:** each card keeps the `card_id` the store holds under its key, so a restart
 * or a remount is never a new card. A card with none gets a new one, a shown record and a `shown`
 * line saying whether it starts collapsed and which `CARD_RULES_VERSION` drew it. A card ends only on
 * evidence, with a `gone` line that deletes its shown record: a terminal now holds its ticket, a read
 * shows its pull request merged, closed, at a new head, draft or decided, its lane's terminal is
 * working again, or Quay has listed its terminals and none holds its pull request. A read that
 * failed or hasn't landed ends nothing. A card the operator sent, dismissed or reviewed writes no `gone`.
 *
 * The card store comes back pruned: a reviewed record, or a Review card's dismissal or shown record,
 * goes once its pull request reads merged, closed or at another head; an Implement ticket card's
 * dismissal or shown record goes once a complete read of its repository's Ready to start no longer
 * lists the ticket, with no `gone` line, since none of its reasons fits; and records whose subject no
 * read covers are bounded.
 */
export function actionCards(snapshot: CardSnapshot): ActionCards {
  const holders = newestHolders(snapshot.projects);
  const store = snapshot.store ?? EMPTY_CARD_STORE;
  const wakes: number[] = [];
  const sinceOf = new Map<IdlessCard, number>();
  const dismissed: DismissedCard[] = [];
  const drawn = snapshot.projects.flatMap((project): IdlessCard[] => {
    const { card, dismissed: dismissedTickets } = implementCard(project, store, snapshot.now);
    dismissed.push(...dismissedTickets);
    const reviews = (project.terminals ?? []).flatMap((terminal): Omit<ReviewCard, "cardId">[] => {
      const review = reviewCard(project, terminal, holders, store, snapshot.now);
      if (review?.kind === "wait") wakes.push(review.wakeAt);
      if (review?.kind === "dismissed") dismissed.push(review.dismissed);
      if (review?.kind !== "card") return [];
      sinceOf.set(review.card, review.since);
      return [review.card];
    });
    return [...(card ? [card] : []), ...reviews];
  });
  openRanked(drawn, sinceOf);
  const reads: ReadPullRequest[] = snapshot.projects.flatMap((p) =>
    (p.terminals ?? []).flatMap(({ pullRequest: pr }) =>
      pr ? [{ repo: pr.read.repo, number: pr.read.number, open: pr.read.state === "OPEN", headSha: pr.read.headRefOid }] : [],
    ),
  );
  const lists: ReadReadyToStart[] = snapshot.projects.flatMap(({ readyToStart: read }) =>
    read?.complete && read.repo ? [{ repo: read.repo, tickets: read.tickets.map((t) => t.number) }] : [],
  );
  const fresh = drawn.filter((card) => !card.stale).map((card) => card.readAt + CARD_STALE_MS + 1);
  const given = giveCardIds(drawn, store, snapshot.now, snapshot.newCardId ?? (() => crypto.randomUUID()));
  const { cards } = given;
  const ended = endCards(given.shown, [...cards.map(cardKey), ...dismissed.map((d) => d.key)], store, snapshot);
  const { shown } = ended;
  const events = [...given.events, ...ended.events];
  const lived = shown === store.shown ? store : { ...store, shown };
  return {
    cards,
    dismissed,
    events,
    store: pruneCardStore(lived, { pullRequests: reads, readyToStart: lists }, snapshot.now),
    wakeAt: wakes.length ? Math.min(...wakes) : null,
    staleAt: fresh.length ? Math.min(...fresh) : null,
  };
}

/** A card's age, from when its data was read: "as of just now", "as of 3 min ago". */
export function asOfText(readAt: number, now: number): string {
  return `as of ${formatTimeAgo(readAt, now)}`;
}
