// The action card send flow (#1109, #1112, #1113, #1114, #1115, #1119): one function from Send to
// sent, refused or changed, with every step that leaves the process behind a port, so its order, its
// refusals and the card record lines it writes are tested with fakes.

import type { GithubIssue, PullRequestReadiness } from "../github/types.ts";
import type { LinkRef, TerminalInfo, TerminalLink } from "../terminal/types.ts";
import { isSamePath } from "../../utils/paths.ts";
import { sameRepo } from "../github/repos.ts";
import { forViewerOrNoOne } from "../github/assignees.ts";
import { agentBlocker, cardKey, reviewBlocker, ticketBlocker, type ActionCard, type ImplementCard, type LaneTerminal, type ReviewCard } from "./actionCards.ts";
import type { CardKey, ReviewedPullRequest } from "./cardStore.ts";
import { cardEvent, editDistance, type CardEvent } from "./cardRecord.ts";
import { cardPrompt } from "./cardPrompt.ts";
import { ORIGIN, onOrigin, type NewBranch } from "./newBranch.ts";

/** A new worktree on a new branch made from `origin/<base>`, with a new Claude Code terminal. */
export interface NewWorktreeTarget extends NewBranch {
  kind: "new_worktree";
  /** The project folder the worktree is made in. */
  projectPath: string;
}

/** A worktree to create on a new branch, with the Claude Code terminal started in it. */
export interface WorktreeRequest {
  /** The new branch. */
  branch: string;
  /** What the branch is made from, as git names it: `origin/master`. */
  startPoint: string;
  /** The terminal's name: `wt-<branch>`. */
  terminalName: string;
  /** The terminal's initial prompt. */
  prompt: string;
}

/**
 * An existing idle agent terminal with an empty link, as the Send to list offered it. Quay creates
 * nothing for it: the prompt tells the agent to create `branch` from `origin/<base>`.
 */
export interface IdleTerminalTarget extends NewBranch {
  kind: "idle_terminal";
  terminalId: string;
  /** The terminal's name, as the card drew it. */
  name: string;
  /** The terminal's project path when the card was drawn: the folder the card named. */
  folder: string;
}

/** A Review card's lane terminal, the card's default target, as the card drew it. */
export interface LaneTerminalTarget {
  kind: "lane_terminal";
  terminalId: string;
  /** The terminal's name, as the card drew it. */
  name: string;
  /** The terminal's project path when the card was drawn: the folder the card named. */
  folder: string;
}

/** A new Claude Code terminal in a Review card's lane terminal's folder, when that terminal can't take the review. */
export interface NewTerminalInFolderTarget {
  kind: "new_terminal_in_folder";
  /** The lane terminal's project path when the card was drawn: the folder the card named. */
  folder: string;
}

/** Where a Review card sends: the lane's own terminal, or a new Claude Code terminal in its folder. */
export type ReviewTarget = LaneTerminalTarget | NewTerminalInFolderTarget;

/** Whether `target` is one a Review card sends to. */
function isReviewTarget(target: CardTarget): target is ReviewTarget {
  return target.kind === "lane_terminal" || target.kind === "new_terminal_in_folder";
}

/** Where `card` sends: its one target, as the card model chose it, with the lane terminal's id, name and folder as the card drew them. */
export function reviewSendTarget(card: ReviewCard): ReviewTarget {
  const { lane } = card;
  return card.target.kind === "new_terminal_in_folder"
    ? { kind: "new_terminal_in_folder", folder: lane.folder }
    : { kind: "lane_terminal", terminalId: lane.id, name: lane.name, folder: lane.folder };
}

/**
 * Where a card sends: a new worktree or an existing idle terminal for an Implement card, the lane's
 * own terminal or a new terminal in its folder for a Review card.
 */
export type CardTarget = TicketTarget | ReviewTarget;

/** Where an Implement card sends: a new worktree, or an existing idle terminal. */
export type TicketTarget = NewWorktreeTarget | IdleTerminalTarget;

/** A Claude Code terminal to start in a folder. */
export interface TerminalRequest {
  /** The terminal's name. */
  name: string;
  /** The terminal's initial prompt. */
  prompt: string;
}

/** How a branch name stands in a repository: free, used by a local branch or a worktree, or not a valid branch name. */
export type BranchUse = "free" | "taken" | "invalid";

/**
 * What re-reading a card's repository found about the card's subject. For an Implement card: its
 * ticket among the open tickets and those closed today, or null when it is in neither; the
 * signed-in login, or null when it is not known; and the name of the terminal whose ticket slot now
 * holds the ticket, or null when none does. For a Review card: its pull request as its lane now
 * reads it, or null when no lane terminal holds it any more.
 */
export type CardReread =
  | { type: "implement"; ticket: GithubIssue | null; viewer: string | null; linkedTo: string | null }
  | { type: "review"; pullRequest: PullRequestReadiness | null };

/** The out-of-process steps of a send. */
export interface SendPorts {
  /**
   * Re-reads the repository of `card` through the pipeline's one-repository reload, so the panel
   * draws from the new read too, and resolves to what it found about the card's ticket or pull
   * request; rejects when the read fails.
   */
  rereadRepo: (card: ActionCard) => Promise<CardReread>;
  /** Whether `path` is a folder that holds a git repository: false when it is gone or holds none. */
  repoExists: (path: string) => Promise<boolean>;
  /** How `branch` stands in the repository at `repoPath`. */
  branchUse: (repoPath: string, branch: string) => Promise<BranchUse>;
  /** Fetches the branch `branch` from `origin`; rejects when the fetch fails. */
  fetchBranch: (repoPath: string, branch: string) => Promise<void>;
  /** Creates the worktree `request` names in the repository at `repoPath`, with its Claude Code terminal. Resolves to that terminal. */
  createWorktree: (repoPath: string, request: WorktreeRequest) => Promise<TerminalInfo>;
  /** Starts the Claude Code terminal `request` names in `folder`, with its initial prompt. Resolves to that terminal. */
  createTerminal: (folder: string, request: TerminalRequest) => Promise<TerminalInfo>;
  /**
   * Fills `terminal`'s ticket slot with `ticket`, a number in its own repository or a ref, from a
   * launch signal, and its pull request slot with `pullRequest` in the same step when given. The
   * saved link says an action card's send made it, so the card record's `linked` and `pull_request_linked` lines have `via_card`.
   */
  linkTicket: (terminal: TerminalInfo, ticket: number | LinkRef, pullRequest?: LinkRef) => void;
  /** The terminal `terminalId` as it stands now, with its link as Quay holds it; null when there is no such terminal. */
  readTerminal: (terminalId: string) => Promise<TerminalInfo | null>;
  /** Types `prompt` into the terminal `terminalId` and presses Enter, through the app's prompt-submit path. */
  submitPrompt: (terminalId: string, prompt: string) => Promise<void>;
  /** Records in the card store that a review of `pr` was sent at its head, so its Review card stays away until new commits arrive. */
  markReviewed: (pr: ReviewedPullRequest) => void;
  /** Writes `event` to the card record, without waiting; a refused or failed write is logged and never stops the send. */
  recordCardEvent: (event: CardEvent) => void;
  /** Records in the card store that a send from the card `key` names succeeded, so its end is the send and not a `gone`. */
  markSent: (key: CardKey) => void;
}

/** What an action card reads and does outside the panel: the send's ports, and the default branch a new worktree is made from. */
export interface CardPorts extends SendPorts {
  /** The default branch of the repository at `repoPath`, from `origin/HEAD`, else `master`. */
  defaultBranch: (repoPath: string) => Promise<string>;
}

/**
 * Why a send stopped, as the card record will name it. The record's reasons are a closed set
 * (spec #1108), so a send names the nearest one: a card whose ticket or pull request no longer
 * qualifies at the re-read is `no_longer_qualifies`; a re-read that fails is `fetch_failed`, since
 * Quay couldn't fetch what it sends on; a branch name git refuses is `branch_taken`, since
 * the operator fixes it the same way; a branch check that can't run is `target_gone`, since the
 * repository can't be read; a terminal that left the folder the card named or no longer runs an
 * agent, or for a review no longer runs Claude Code, is `target_gone`, since the target the card
 * offered is no longer there; a lane terminal whose link no longer holds the card's ticket and pull
 * request is `target_busy`, since it took up other work; and a prompt that can't be typed is
 * `spawn_failed`, since the terminal didn't take it.
 */
export type RefuseReason = "no_longer_qualifies" | "branch_taken" | "target_busy" | "target_gone" | "fetch_failed" | "spawn_failed";

/** What a send did. */
export type SendOutcome =
  | { kind: "sent"; /** The name of the terminal the prompt went to. */ target: string }
  | {
      kind: "refused";
      reason: RefuseReason;
      /** One line naming what failed, ending in "so nothing was sent". */
      message: string;
      /** Where focus goes: the Branch field when the branch is the problem, else the Send to list. */
      focus: "branch" | "target";
    }
  | {
      /**
       * The card still qualifies but its data changed at the re-read, so nothing was sent: the
       * panel draws the card again from the new read and the operator confirms again.
       */
      kind: "changed";
      /** One line saying what changed, ending in "so nothing was sent". */
      message: string;
    };

/** `prompt` as one line: each run of line breaks becomes one space, so a line break never submits half a prompt. */
function oneLine(prompt: string): string {
  return prompt.replace(/[\r\n]+/g, " ");
}

/** Records that Run opened `card`'s confirm row for a target of `targetKind`; nothing is checked or sent until Send. */
export function confirmSend(card: ReviewCard, targetKind: ReviewTarget["kind"], ports: Pick<SendPorts, "recordCardEvent">): void;
export function confirmSend(card: ImplementCard, targetKind: TicketTarget["kind"], ports: Pick<SendPorts, "recordCardEvent">): void;
export function confirmSend(card: ActionCard, targetKind: CardTarget["kind"], ports: Pick<SendPorts, "recordCardEvent">): void {
  ports.recordCardEvent(cardEvent(cardKey(card), card.cardId, { event: "confirmed", target_kind: targetKind }));
}

/**
 * Sends `card`'s `prompt`, possibly edited, to `target` as one line: each run of line breaks
 * becomes one space.
 *
 * **First, the re-read.** Before it checks any target, the send re-reads the card's repository and
 * checks the card again. An Implement card's ticket must still be open, assigned to the operator or
 * to no one, with no open blocker, linked to no terminal, and ready for an agent; a Review card's
 * pull request must still be held by its lane, open, not draft, with no `APPROVED` or
 * `CHANGES_REQUESTED` decision. A card that fails is refused as `no_longer_qualifies`, with a line
 * saying why. A card that still qualifies but whose ticket was renamed, or whose pull request has a
 * new head, comes back `changed`. A failed re-read is refused. Either way nothing is sent.
 *
 * **Review changes** goes to the lane's own terminal or to a new terminal in its folder. For the
 * lane's own terminal the send reads the terminal again and checks, with no settle wait, that it is
 * still there, still runs Claude Code, is still idle, is still in the folder the card named, and
 * still holds the card's ticket and pull request; then it types `/clear`, then the prompt, through
 * the prompt-submit path. For a new terminal it checks that the folder the card named still holds
 * its repository, starts a Claude Code terminal named `review-<PR>` there with the prompt as its
 * initial prompt, and links that terminal to the card's ticket and pull request. Either way it then
 * records the pull request at the card's head as reviewed.
 *
 * **Implement ticket:** for a new worktree it checks that the project folder holds its repository and
 * that the branch is free, fetches `origin <base>`, creates the worktree from `origin/<base>` with a
 * Claude Code terminal named `wt-<branch>` that gets the prompt, and links that terminal to the
 * ticket. For an existing terminal it reads the terminal again and checks, with no settle wait,
 * that it is still there, still runs an agent, is still idle, is still in the folder the card named
 * and still holds no ticket or pull request, and that the branch is free; then it types the prompt through the prompt-submit
 * path and links the terminal to the ticket, fetching and creating nothing. A failed check or fetch
 * creates and sends nothing and never picks another target.
 *
 * **The card record:** a send that succeeds writes `sent` and marks its card sent in the card store
 * just before it links the terminal or records the review; one that stops writes `refused` with its
 * reason, `changed` for a card whose data changed.
 */
export function sendCard(card: ReviewCard, target: ReviewTarget, prompt: string, ports: SendPorts): Promise<SendOutcome>;
export function sendCard(card: ImplementCard, target: TicketTarget, prompt: string, ports: SendPorts): Promise<SendOutcome>;
export async function sendCard(card: ActionCard, target: CardTarget, prompt: string, ports: SendPorts): Promise<SendOutcome> {
  const outcome = await deliver(card, target, prompt, ports);
  if (outcome.kind !== "sent") {
    ports.recordCardEvent(cardEvent(cardKey(card), card.cardId, { event: "refused", reason: outcome.kind === "changed" ? "changed" : outcome.reason }));
  }
  return outcome;
}

/** `sendCard` but for the `refused` line, which it writes once the send settles. */
async function deliver(card: ActionCard, target: CardTarget, prompt: string, ports: SendPorts): Promise<SendOutcome> {
  if (card.type === "review" || isReviewTarget(target)) {
    if (card.type !== "review" || !isReviewTarget(target)) {
      throw new Error("Only a Review card sends to its lane terminal or a new terminal in its folder, and only there");
    }
    const stopped = await recheck(card, ports);
    if (stopped) return stopped;
    return target.kind === "lane_terminal" ? sendToLaneTerminal(card, target, prompt, ports) : sendToNewTerminal(card, target, prompt, ports);
  }
  const stopped = await recheck(card, ports);
  if (stopped) return stopped;
  if (target.kind === "idle_terminal") return sendToIdleTerminal(card, target, prompt, ports);
  const { projectPath, branch, base } = target;

  if (!(await ports.repoExists(projectPath).catch(() => false))) return refused("target_gone", `The project folder ${projectPath} is gone`);
  const branchRefusal = await checkBranch(ports, projectPath, branch);
  if (branchRefusal) return branchRefusal;

  try {
    await ports.fetchBranch(projectPath, base);
  } catch {
    return refused("fetch_failed", `Couldn't fetch ${ORIGIN}`);
  }

  let terminal: TerminalInfo;
  try {
    terminal = await ports.createWorktree(projectPath, { branch, startPoint: onOrigin(base), terminalName: `wt-${branch}`, prompt: oneLine(prompt) });
  } catch (err) {
    return refused("spawn_failed", `Couldn't create the worktree and start Claude Code (${errorText(err)})`);
  }
  recordSent(card, target.kind, cardPrompt(card, target, target.kind), prompt, ports, target.branch !== card.branch);
  ports.linkTicket(terminal, card.number);
  return { kind: "sent", target: terminal.name };
}

/**
 * Ends `card` by its send to a target of `targetKind`: writes `sent` to the card record, comparing
 * `prompt`, the prompt as the operator left it, with `built`, the one the card builds for that
 * target, for whether it was edited and by how many characters, with `branchRenamed` for an Implement
 * card; then marks the card sent in the card store. It comes before the link or the review is
 * recorded, so the card's end is its send and not a `gone`.
 */
function recordSent(card: ActionCard, targetKind: CardTarget["kind"], built: string, prompt: string, ports: SendPorts, branchRenamed?: boolean): void {
  const sent = oneLine(prompt);
  const branch = branchRenamed === undefined ? {} : { branch_renamed: branchRenamed };
  const key = cardKey(card);
  ports.recordCardEvent(cardEvent(key, card.cardId, { event: "sent", target_kind: targetKind, prompt_edited: sent !== built, edit_distance: editDistance(built, sent), ...branch }));
  ports.markSent(key);
}

/** The outcome when `what` changed on a card that still qualifies: nothing was sent, and the operator confirms again. */
function changed(what: string): SendOutcome {
  return { kind: "changed", message: `${what}, so nothing was sent` };
}

/** Why the Implement card for ticket `number` no longer qualifies by what the re-read found, or null when it still does. */
function ticketGone(number: number, reread: Extract<CardReread, { type: "implement" }>): string | null {
  const { ticket, viewer, linkedTo } = reread;
  if (!ticket) return `#${number} is no longer open`;
  if (ticket.state !== "OPEN") return `#${number} was closed`;
  if (!forViewerOrNoOne(ticket, viewer)) return `#${number} is now assigned to ${ticket.assignees.map((a) => a.login).join(", ")}`;
  if (ticket.openBlockerCount > 0 || ticket.blockedBy.length > 0) return `#${number} is now blocked`;
  if (linkedTo !== null) return `#${number} is now linked to ${linkedTo}`;
  const blocker = agentBlocker(ticket);
  if (blocker === "sub_issues") return `#${number} now has sub-issues`;
  if (blocker === "wayfinder") return `#${number} is now a Wayfinder ticket`;
  if (blocker === "no_label") return `#${number} no longer has the ready-for-agent label`;
  return null;
}

/** Why the Review `card` no longer qualifies given its pull request as re-read, or null when it does. */
function pullRequestGone(card: ReviewCard, pr: PullRequestReadiness | null): string | null {
  const name = `PR #${card.number}`;
  if (!pr) return `${name} is no longer on ${card.lane.name}'s lane`;
  if (pr.state === "MERGED") return `${name} was merged`;
  if (pr.state !== "OPEN") return `${name} was closed`;
  if (pr.isDraft) return `${name} is now a draft`;
  if (pr.reviewDecision === "APPROVED") return `${name} was approved`;
  if (pr.reviewDecision === "CHANGES_REQUESTED") return `${name} has changes requested`;
  return null;
}

/**
 * The re-read: reads `card`'s repository again and checks the card against what it found. Resolves
 * to the refusal or the change that stops the send, or null when the card still stands as drawn.
 */
async function recheck(card: ActionCard, ports: SendPorts): Promise<SendOutcome | null> {
  const subject = card.type === "implement" ? `#${card.number}` : `PR #${card.number}`;
  const reread = await ports.rereadRepo(card).catch(() => null);
  const unread = refused("fetch_failed", `Couldn't read ${subject} from GitHub`);
  if (card.type === "implement") {
    if (reread?.type !== "implement") return unread;
    const gone = ticketGone(card.number, reread);
    if (gone) return refused("no_longer_qualifies", gone);
    if (reread.ticket && reread.ticket.title !== card.title) return changed(`${subject}'s title changed`);
    return null;
  }
  if (reread?.type !== "review") return unread;
  const gone = pullRequestGone(card, reread.pullRequest);
  if (gone) return refused("no_longer_qualifies", gone);
  if (reread.pullRequest && reread.pullRequest.headRefOid !== card.headSha) return changed(`${subject} has new commits`);
  return null;
}

/** A refusal: `message` names what failed, and the outcome says nothing was sent. */
function refused(reason: RefuseReason, message: string, focus: "branch" | "target" = "target"): SendOutcome {
  return { kind: "refused", reason, message: `${message}, so nothing was sent`, focus };
}

/** The refusal when `branch` can't be used in the repository at `repoPath`, or null when it is free. */
async function checkBranch(ports: SendPorts, repoPath: string, branch: string): Promise<SendOutcome | null> {
  const use = await ports.branchUse(repoPath, branch).catch(() => null);
  if (use === null) return refused("target_gone", `Couldn't check the branch ${branch}`);
  if (use === "taken") return refused("branch_taken", `The branch ${branch} is already used by a branch or a worktree`, "branch");
  if (use === "invalid") return refused("branch_taken", `${branch} isn't a valid branch name`, "branch");
  return null;
}

/** The send to an existing terminal: the re-check, then the prompt typed and the ticket linked. */
async function sendToIdleTerminal(card: ImplementCard, target: IdleTerminalTarget, prompt: string, ports: SendPorts): Promise<SendOutcome> {
  const { terminalId, name, folder, branch } = target;
  const terminal = await ports.readTerminal(terminalId).catch(() => null);
  if (!terminal) return refused("target_gone", `The terminal ${name} is gone`);
  const blocker = ticketBlocker(terminal);
  if (blocker === "not_agent") return refused("target_gone", `${name} no longer runs an agent`);
  if (blocker === "not_idle") return refused("target_busy", `${name} is no longer idle`);
  if (!isSamePath(terminal.project_path, folder)) return refused("target_gone", `${name} is no longer in ${folder}`);
  if (blocker === "linked") return refused("target_busy", `${name} now holds a ticket or a pull request`);
  const branchRefusal = await checkBranch(ports, folder, branch);
  if (branchRefusal) return branchRefusal;
  try {
    await ports.submitPrompt(terminalId, oneLine(prompt));
  } catch (err) {
    return refused("spawn_failed", `Couldn't type the prompt into ${name} (${errorText(err)})`);
  }
  recordSent(card, target.kind, cardPrompt(card, target, target.kind), prompt, ports, target.branch !== card.branch);
  ports.linkTicket(terminal, card.number);
  return { kind: "sent", target: terminal.name };
}

/** Whether `held` names the same ticket or pull request as `ref`. */
function sameRef(held: LinkRef | null | undefined, ref: LinkRef): boolean {
  return !!held && held.number === ref.number && sameRepo(held.repo, ref.repo);
}

/** Whether `link` still holds the ticket and the pull request the card's `lane` held when it was drawn. */
function holdsLane(link: TerminalLink | null | undefined, lane: LaneTerminal): boolean {
  return sameRef(link?.ticket, lane.ticket) && sameRef(link?.pull_request, lane.pullRequest);
}

/** The Review send to the lane's own terminal: the re-check, then `/clear` and the prompt typed, and the review recorded. */
async function sendToLaneTerminal(card: ReviewCard, target: LaneTerminalTarget, prompt: string, ports: SendPorts): Promise<SendOutcome> {
  const { terminalId, name, folder } = target;
  const terminal = await ports.readTerminal(terminalId).catch(() => null);
  if (!terminal) return refused("target_gone", `The terminal ${name} is gone`);
  const blocker = reviewBlocker(terminal);
  if (blocker === "not_claude") return refused("target_gone", `${name} no longer runs Claude Code`);
  if (blocker === "not_idle") return refused("target_busy", `${name} is no longer idle`);
  if (!isSamePath(terminal.project_path, folder)) return refused("target_gone", `${name} is no longer in ${folder}`);
  if (!holdsLane(terminal.link, card.lane)) {
    return refused("target_busy", `${name} no longer holds #${card.lane.ticket.number} and PR #${card.lane.pullRequest.number}`);
  }
  try {
    await ports.submitPrompt(terminalId, "/clear");
  } catch (err) {
    return refused("spawn_failed", `Couldn't type /clear into ${name} (${errorText(err)})`);
  }
  try {
    await ports.submitPrompt(terminalId, oneLine(prompt));
  } catch (err) {
    return refused("spawn_failed", `Couldn't type the prompt into ${name} after /clear (${errorText(err)})`);
  }
  recordSent(card, target.kind, cardPrompt(card), prompt, ports);
  ports.markReviewed({ repo: card.repo, number: card.number, headSha: card.headSha });
  return { kind: "sent", target: terminal.name };
}

/** The Review send to a new terminal in the lane's folder: the folder checked, Claude Code started there with the prompt and linked to the lane, and the review recorded. */
async function sendToNewTerminal(card: ReviewCard, target: NewTerminalInFolderTarget, prompt: string, ports: SendPorts): Promise<SendOutcome> {
  const { folder } = target;
  if (!(await ports.repoExists(folder).catch(() => false))) return refused("target_gone", `The folder ${folder} is gone`);
  let terminal: TerminalInfo;
  try {
    terminal = await ports.createTerminal(folder, { name: `review-${card.number}`, prompt: oneLine(prompt) });
  } catch (err) {
    return refused("spawn_failed", `Couldn't start Claude Code in ${folder} (${errorText(err)})`);
  }
  recordSent(card, target.kind, cardPrompt(card), prompt, ports);
  ports.linkTicket(terminal, card.lane.ticket, card.lane.pullRequest);
  ports.markReviewed({ repo: card.repo, number: card.number, headSha: card.headSha });
  return { kind: "sent", target: terminal.name };
}

/** What a rejected port said, as one line: Tauri rejects with a string, a Topos git command with `{ stderr }`. */
function errorText(err: unknown): string {
  const text =
    typeof err === "string"
      ? err
      : err instanceof Error
        ? err.message
        : typeof err === "object" && err !== null && typeof (err as { stderr?: unknown }).stderr === "string"
          ? (err as { stderr: string }).stderr
          : String(err);
  return text.replace(/\s+/g, " ").trim();
}
