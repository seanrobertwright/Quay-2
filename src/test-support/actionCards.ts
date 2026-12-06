// Fixtures for the action card tests: an open ticket as GitHub lists it, and the Implement ticket
// card drawn for it, so each test file builds them the same way as `ImplementCard` changes.
import type { GithubIssue } from "../slices/github/types.ts";
import type { ImplementCard } from "../slices/action-cards/actionCards.ts";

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

/** The Implement ticket card for `ticket(number)` in the project `E:/alpha`, read at epoch 0, offering no existing terminal. */
export const implementCard = (number: number, over: Partial<ImplementCard> = {}): ImplementCard => ({
  type: "implement",
  projectPath: "E:/alpha",
  repo: "owner/repo",
  number,
  title: `Ticket ${number}`,
  url: `https://github.com/owner/repo/issues/${number}`,
  readAt: 0,
  why: `#${number} is next on Ready to start for an agent`,
  branch: `feat/${number}-ticket-${number}`,
  idleTerminals: [],
  ...over,
});
