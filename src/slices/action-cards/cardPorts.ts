// The action cards' ports in the running app (#1109, #1112, #1113): the git steps and the terminal
// read through their Tauri commands, the prompt through the app's prompt-submit path, the worktree
// and the link through the app's own worktree creation and launch link, and a sent review through
// the app's card store.

import { invoke } from "@tauri-apps/api/core";
import { submitPromptToTerminal } from "../terminal/submitPrompt.ts";
import type { TerminalInfo, TerminalLink } from "../terminal/types.ts";
import type { ReviewedPullRequest } from "./cardStore.ts";
import type { BranchUse, CardPorts, WorktreeRequest } from "./sendCard.ts";

const BRANCH_USES: readonly BranchUse[] = ["free", "taken", "invalid"];

/** What the app gives the card ports. */
export interface AppCardMoves {
  /** Creates the worktree `request` names with its Claude Code terminal; resolves to the terminal, or null when none started. */
  createWorktree: (repoPath: string, request: WorktreeRequest) => Promise<TerminalInfo | null>;
  /** Records `ticket` as the launch fact of `terminal`, which fills its ticket slot. */
  recordLaunch: (terminal: TerminalInfo, ticket: number) => void;
  /** The terminal's link as the app holds it, which may be newer than the one the backend last saved. */
  linkOf: (terminal: TerminalInfo) => TerminalLink | null;
  /** Records in the app's card store that a review of `pr` was sent at its head. */
  markReviewed: (pr: ReviewedPullRequest) => void;
}

/** Whether `value` has the fields of a terminal the send reads: its id, name, project path and status. */
function isTerminalInfo(value: unknown): value is TerminalInfo {
  if (typeof value !== "object" || value === null) return false;
  const t = value as Record<string, unknown>;
  return typeof t.id === "string" && typeof t.name === "string" && typeof t.project_path === "string" && typeof t.claude_status === "string";
}

/** The card ports over the backend's commands and `moves`. Each answer from the backend is checked before it is used. */
export function appCardPorts(moves: AppCardMoves): CardPorts {
  return {
    defaultBranch: async (repoPath) => {
      const branch: unknown = await invoke("git_default_branch", { repoPath });
      if (typeof branch !== "string" || branch.trim() === "") throw new Error(`git_default_branch gave ${JSON.stringify(branch)}`);
      return branch;
    },
    repoExists: async (path) => (await invoke("is_git_repo", { projectPath: path })) === true,
    branchUse: async (repoPath, branch) => {
      const use: unknown = await invoke("git_branch_use", { repoPath, branch });
      const known = BRANCH_USES.find((u) => u === use);
      if (!known) throw new Error(`git_branch_use gave ${JSON.stringify(use)}`);
      return known;
    },
    fetchBranch: async (repoPath, branch) => {
      await invoke("git_fetch_branch", { repoPath, branch });
    },
    createWorktree: async (repoPath, request) => {
      const terminal = await moves.createWorktree(repoPath, request);
      if (!terminal) throw new Error("no terminal started");
      return terminal;
    },
    linkTicket: moves.recordLaunch,
    readTerminal: async (terminalId) => {
      const listed: unknown = await invoke("list_terminals");
      if (!Array.isArray(listed)) throw new Error(`list_terminals gave ${typeof listed}`);
      const found = listed.filter(isTerminalInfo).find((t) => t.id === terminalId);
      return found ? { ...found, link: moves.linkOf(found) } : null;
    },
    submitPrompt: (terminalId, prompt) => submitPromptToTerminal(terminalId, prompt),
    markReviewed: moves.markReviewed,
  };
}
