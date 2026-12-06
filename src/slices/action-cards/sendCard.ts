// The action card send flow (#1109): one function from Send to sent or refused, with every step
// that leaves the process behind a port, so its order and its refusals are tested with fakes.

import type { TerminalInfo } from "../terminal/types.ts";
import type { ImplementCard } from "./actionCards.ts";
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

/** Where a card sends. Only a new worktree exists so far. */
export type CardTarget = NewWorktreeTarget;

/** How a branch name stands in a repository: free, used by a local branch or a worktree, or not a valid branch name. */
export type BranchUse = "free" | "taken" | "invalid";

/** The out-of-process steps of a send. */
export interface SendPorts {
  /** Whether `path` is a folder that holds a git repository: false when it is gone or holds none. */
  repoExists: (path: string) => Promise<boolean>;
  /** How `branch` stands in the repository at `repoPath`. */
  branchUse: (repoPath: string, branch: string) => Promise<BranchUse>;
  /** Fetches the branch `branch` from `origin`; rejects when the fetch fails. */
  fetchBranch: (repoPath: string, branch: string) => Promise<void>;
  /** Creates the worktree `request` names in the repository at `repoPath`, with its Claude Code terminal. Resolves to that terminal. */
  createWorktree: (repoPath: string, request: WorktreeRequest) => Promise<TerminalInfo>;
  /** Fills `terminal`'s ticket slot with `ticket` from a launch signal. */
  linkTicket: (terminal: TerminalInfo, ticket: number) => void;
}

/** What an action card reads and does outside the panel: the send's ports, and the default branch a new worktree is made from. */
export interface CardPorts extends SendPorts {
  /** The default branch of the repository at `repoPath`, from `origin/HEAD`, else `master`. */
  defaultBranch: (repoPath: string) => Promise<string>;
}

/**
 * Why a send stopped, as the card record will name it. The record's reasons are a closed set
 * (spec #1108), so a send names the nearest one: a branch name git refuses is `branch_taken`, since
 * the operator fixes it the same way, and a branch check that can't run is `target_gone`, since the
 * repository can't be read.
 */
export type RefuseReason = "branch_taken" | "target_gone" | "fetch_failed" | "spawn_failed";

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
    };

/** `prompt` as one line: each run of line breaks becomes one space, so a line break never submits half a prompt. */
function oneLine(prompt: string): string {
  return prompt.replace(/[\r\n]+/g, " ");
}

/**
 * Sends `card`'s `prompt`, possibly edited, to `target` as one line: each run of line breaks
 * becomes one space. For a new worktree it checks that the project folder holds its repository and
 * that the branch is free, fetches `origin <base>`, creates the worktree from `origin/<base>` with a
 * Claude Code terminal named `wt-<branch>` that gets the prompt, and links that terminal to the
 * ticket. A failed check or fetch creates and sends nothing and never picks another target.
 */
export async function sendCard(card: ImplementCard, target: CardTarget, prompt: string, ports: SendPorts): Promise<SendOutcome> {
  const { projectPath, branch, base } = target;
  const refused = (reason: RefuseReason, message: string, focus: "branch" | "target" = "target"): SendOutcome => ({
    kind: "refused",
    reason,
    message: `${message}, so nothing was sent`,
    focus,
  });

  if (!(await ports.repoExists(projectPath).catch(() => false))) return refused("target_gone", `The project folder ${projectPath} is gone`);
  const use = await ports.branchUse(projectPath, branch).catch(() => null);
  if (use === null) return refused("target_gone", `Couldn't check the branch ${branch}`);
  if (use === "taken") return refused("branch_taken", `The branch ${branch} is already used by a branch or a worktree`, "branch");
  if (use === "invalid") return refused("branch_taken", `${branch} isn't a valid branch name`, "branch");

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
  ports.linkTicket(terminal, card.number);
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
