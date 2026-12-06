// The action cards' ports in the running app (#1109): the git steps through their Tauri commands,
// and the worktree and the link through the app's own worktree creation and launch link.

import { invoke } from "@tauri-apps/api/core";
import type { TerminalInfo } from "../terminal/types.ts";
import type { BranchUse, CardPorts } from "./sendCard.ts";

const BRANCH_USES: readonly BranchUse[] = ["free", "taken", "invalid"];

/** What the app gives the card ports. */
export interface AppCardMoves {
  /** Creates a worktree on the new `branch` from `base` with a Claude Code terminal that gets `prompt`; resolves to the terminal, or null when none started. */
  createWorktree: (repoPath: string, branch: string, base: string, prompt: string) => Promise<TerminalInfo | null>;
  /** Records `ticket` as the launch fact of `terminal`, which fills its ticket slot. */
  recordLaunch: (terminal: TerminalInfo, ticket: number) => void;
}

/** The card ports over the backend's commands and `moves`. Each answer from the backend is checked before it is used. */
export function appCardPorts(moves: AppCardMoves): CardPorts {
  return {
    defaultBranch: async (repoPath) => {
      const branch: unknown = await invoke("git_default_branch", { repoPath });
      if (typeof branch !== "string" || branch.trim() === "") throw new Error(`git_default_branch gave ${JSON.stringify(branch)}`);
      return branch;
    },
    folderExists: async (path) => (await invoke("is_git_repo", { projectPath: path })) === true,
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
      const terminal = await moves.createWorktree(repoPath, request.branch, request.base, request.prompt);
      if (!terminal) throw new Error("no terminal started");
      return terminal;
    },
    linkTicket: moves.recordLaunch,
  };
}
