// The action cards' ports in the running app (#1109, #1112, #1113, #1114, #1119): the git steps, the
// terminal read and the card record through their Tauri commands, the prompt through the app's
// prompt-submit path, the worktree, a new terminal and the link through the app's own worktree
// creation, terminal spawn and launch link, which says a card's send made it, and a sent card and a
// sent review through the app's card store. The re-read of a card's repository is the pipeline's own (#1115), so
// the pipeline adds it.

import { invoke } from "@tauri-apps/api/core";
import { submitPromptToTerminal } from "../terminal/submitPrompt.ts";
import type { LinkRef, TerminalInfo, TerminalLink } from "../terminal/types.ts";
import type { LinkMadeBy } from "../companion/useTerminalLinks.ts";
import type { CardKey, ReviewedPullRequest } from "./cardStore.ts";
import type { BranchUse, CardPorts, TerminalRequest, WorktreeRequest } from "./sendCard.ts";

const BRANCH_USES: readonly BranchUse[] = ["free", "taken", "invalid"];

/** What the app gives the card ports. */
export interface AppCardMoves {
  /** Creates the worktree `request` names with its Claude Code terminal; resolves to the terminal, or null when none started. */
  createWorktree: (repoPath: string, request: WorktreeRequest) => Promise<TerminalInfo | null>;
  /** Starts the Claude Code terminal `request` names in `folder`; resolves to the terminal, or null when none started. */
  createTerminal: (folder: string, request: TerminalRequest) => Promise<TerminalInfo | null>;
  /**
   * Records `ticket`, and `pullRequest` when given, as the launch facts of `terminal`, which fill its
   * slots, made by an action card's send when `by.viaCard`.
   */
  recordLaunch: (terminal: TerminalInfo, ticket: number | LinkRef, pullRequest?: LinkRef, by?: LinkMadeBy) => void;
  /** The terminal's link as the app holds it, which may be newer than the one the backend last saved. */
  linkOf: (terminal: TerminalInfo) => TerminalLink | null;
  /** Records in the app's card store that a review of `pr` was sent at its head. */
  markReviewed: (pr: ReviewedPullRequest) => void;
  /** Records in the app's card store that a send from the card `key` names succeeded. */
  markSent: (key: CardKey) => void;
}

/** Whether `value` has the fields of a terminal the send reads: its id, name, project path and status. */
function isTerminalInfo(value: unknown): value is TerminalInfo {
  if (typeof value !== "object" || value === null) return false;
  const t = value as Record<string, unknown>;
  return typeof t.id === "string" && typeof t.name === "string" && typeof t.project_path === "string" && typeof t.claude_status === "string";
}

/** The card ports the app gives: every one but the re-read of a card's repository, which the pipeline that reads it adds. */
export type AppCardPorts = Omit<CardPorts, "rereadRepo">;

/** The card ports over the backend's commands and `moves`. Each answer from the backend is checked before it is used. */
export function appCardPorts(moves: AppCardMoves): AppCardPorts {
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
    createTerminal: async (folder, request) => {
      const terminal = await moves.createTerminal(folder, request);
      if (!terminal) throw new Error("no terminal started");
      return terminal;
    },
    // A card's send made the link, which the card record's `linked` and `pull_request_linked` lines say
    linkTicket: (terminal, ticket, pullRequest) => moves.recordLaunch(terminal, ticket, pullRequest, { viaCard: true }),
    readTerminal: async (terminalId) => {
      const listed: unknown = await invoke("list_terminals");
      if (!Array.isArray(listed)) throw new Error(`list_terminals gave ${typeof listed}`);
      const found = listed.filter(isTerminalInfo).find((t) => t.id === terminalId);
      return found ? { ...found, link: moves.linkOf(found) } : null;
    },
    submitPrompt: (terminalId, prompt) => submitPromptToTerminal(terminalId, prompt),
    markReviewed: moves.markReviewed,
    markSent: moves.markSent,
    // The backend parses the event and stamps its time; a refusal names the field, never its value.
    recordCardEvent: (event) => {
      invoke("record_card_event", { cardEvent: event }).catch((err: unknown) => console.warn("Quay refused a card record event:", err));
    },
  };
}
