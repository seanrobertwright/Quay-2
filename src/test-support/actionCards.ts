// Fixtures for the action card tests: an open ticket as GitHub lists it, the Implement ticket
// card drawn for it, a lane's pull request as read, and the Review changes card drawn for it, so
// each test file builds them the same way; and the port fakes that record a link or a review in a
// call list, so each test file records them the same way.
import type { GithubIssue, PullRequestReadiness } from "../slices/github/types.ts";
import type { ImplementCard, ReviewCard } from "../slices/action-cards/actionCards.ts";
import type { SendPorts } from "../slices/action-cards/sendCard.ts";
import type { CardEvent } from "../slices/action-cards/cardRecord.ts";
import type { LinkRef } from "../slices/terminal/types.ts";

/** The `card_id` every fixture card carries. */
export const FIXTURE_CARD_ID = "00000000-0000-4000-8000-000000000001";

/** Open ticket `number` in `owner/repo`, titled "Ticket <number>", with no labels, assignees or blockers. */
export const ticket = (number: number, over: Partial<GithubIssue> = {}): GithubIssue => ({
  number,
  title: `Ticket ${number}`,
  state: "OPEN",
  labels: [],
  assignees: [],
  updatedAt: "2026-12-05T10:00:00Z",
  url: `https://github.com/owner/repo/issues/${number}`,
  blockedBy: [],
  openBlockerCount: 0,
  ...over,
});

/** The Implement ticket card for `ticket(number)` in the project `E:/alpha`, read at epoch 0 and drawn as fresh and open, offering no existing terminal. */
export const implementCard = (number: number, over: Partial<ImplementCard> = {}): ImplementCard => ({
  type: "implement",
  cardId: FIXTURE_CARD_ID,
  projectPath: "E:/alpha",
  repo: "owner/repo",
  number,
  title: `Ticket ${number}`,
  url: `https://github.com/owner/repo/issues/${number}`,
  readAt: 0,
  stale: false,
  open: true,
  why: `#${number} is next on Ready to start for an agent`,
  branch: `feat/${number}-ticket-${number}`,
  idleTerminals: [],
  ...over,
});

/** Pull request `number` in `owner/repo` as the lane read it: open, not draft, no review decision, checks passing, head `a…a`. */
export const pullRequest = (number: number, over: Partial<PullRequestReadiness> = {}): PullRequestReadiness => ({
  repo: "owner/repo",
  number,
  title: `Pull request ${number}`,
  body: "",
  url: `https://github.com/owner/repo/pull/${number}`,
  state: "OPEN",
  isDraft: false,
  baseRefName: "master",
  headRefName: `feat/${number}`,
  headRefOid: "a".repeat(40),
  updatedAt: "2026-12-10T12:00:00Z",
  headBranchExists: true,
  isCrossRepository: false,
  additions: 120,
  deletions: 30,
  changedFiles: 6,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  reviewDecision: null,
  checks: { failing: 0, pending: 0, skipped: 0, passing: 4 },
  comments: { total: 0, unresolved: 0 },
  commits: 3,
  ...over,
});

/**
 * The Review changes card for `pullRequest(number)` in the project `E:/alpha`, read at epoch 0 and drawn as fresh and open, on
 * the lane of the idle Claude Code terminal `claude-3` in `E:/alpha/.worktrees/feat-<number>`, which holds ticket #573.
 */
export const reviewCard = (number: number, over: Partial<ReviewCard> = {}): ReviewCard => ({
  type: "review",
  cardId: FIXTURE_CARD_ID,
  projectPath: "E:/alpha",
  repo: "owner/repo",
  number,
  url: `https://github.com/owner/repo/pull/${number}`,
  headSha: "a".repeat(40),
  readAt: 0,
  stale: false,
  open: true,
  why: `PR #${number} ready for review · claude-3 idle 3m · +120 −30 in 6 files · checks passing`,
  lane: {
    id: "t3",
    name: "claude-3",
    folder: `E:/alpha/.worktrees/feat-${number}`,
    ticket: { repo: null, number: 573 },
    pullRequest: { repo: null, number },
  },
  target: { kind: "lane_terminal" },
  ...over,
});

/**
 * A card record event as a test lists it: the event, the card's type and number, and its target kind
 * or reason when it has one, as `confirmed implement #7 new_worktree`.
 */
export const eventText = (event: CardEvent): string => {
  const number = event.card_type === "implement" ? event.ticket : event.pull_request;
  const detail = "target_kind" in event ? ` ${event.target_kind}` : "reason" in event ? ` ${event.reason}` : "";
  return `${event.event} ${event.card_type} #${number}${detail}`;
};

/** A ticket or pull request as a call records it: `#N`, or `owner/name#N` in another repository. */
const refText = (ref: number | LinkRef) => (typeof ref === "number" ? `#${ref}` : `${ref.repo ?? ""}#${ref.number}`);

/**
 * The `linkTicket` and `markReviewed` ports, recording each call in `calls`: `link <terminal id>
 * <ticket>`, then ` PR <pull request>` when one is given, and `reviewed <repo>#<number> <short head>`.
 */
export const recordingLinkPorts = (calls: string[]): Pick<SendPorts, "linkTicket" | "markReviewed"> => ({
  linkTicket: (terminal, ticket, pr) => void calls.push(`link ${terminal.id} ${refText(ticket)}${pr ? ` PR ${refText(pr)}` : ""}`),
  markReviewed: (pr) => void calls.push(`reviewed ${pr.repo}#${pr.number} ${pr.headSha.slice(0, 7)}`),
});
