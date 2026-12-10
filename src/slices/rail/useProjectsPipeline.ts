import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GithubIssue, PullRequestReadiness } from "../github/types.ts";
import type { ActedOn } from "../github/pollModel.ts";
import type { LaneRead } from "../github/pendingHeads.ts";
import type { LinkRef, TerminalInfo } from "../terminal/types.ts";
import type { Project } from "../workspace/types.ts";
import type { GitWorktree } from "../git/types.ts";
import type { CompanionLinking } from "../companion/Companion.tsx";
import type { PullRequestLocation } from "../companion/usePullRequestReadiness.ts";
import type { CloseReason } from "../companion/ticketStatus.ts";
import { closeTicket } from "../companion/closeTicket.ts";
import { terminalRepository } from "../companion/terminalRepository.ts";
import { isSamePath } from "../../utils/paths.ts";
import { blockerRef, pipelineLists, readyToStart, ticketLane, type LaneInput } from "./ticketLane.ts";
import { pullRequestKey, usePipelineReads, type PipelineFollowing, type RepoTickets } from "./pipelineReads.ts";
import type { ProjectsPipeline } from "./TicketPipeline.tsx";
import { showNotice } from "../overlay/confirmPrompt.ts";
import { actionCards, cardKey, repoOf, type ActionCard, type DismissedCard, type ReviewCard } from "../action-cards/actionCards.ts";
import type { CardStoreState } from "../action-cards/useCardStore.ts";
import type { AppCardPorts } from "../action-cards/cardPorts.ts";
import type { CardReread } from "../action-cards/sendCard.ts";
import { sameRepo } from "../github/repos.ts";
import { inHiddenProject, visibleProjects } from "../workspace/projectVisibility.ts";

/** The moves the app makes for the pipeline, beyond what it reads. */
export type PipelineMoves = Omit<
  ProjectsPipeline,
  "laneOf" | "listsOf" | "onClose" | "onMerge" | "onRefresh" | "isRefreshing" | "checkedAt" | "cardsOf" | "laneCardOf" | "cardPorts" | "dismissedOf" | "onDismiss" | "onRestore"
> & {
  /** Merges the lane terminal's pull request, as read for its lane. */
  onMerge: (terminal: TerminalInfo, at: PullRequestLocation, pr: PullRequestReadiness) => void;
  /** What the action cards read and do outside the panel, but for the re-read of a card's repository, which the pipeline adds. */
  cardPorts?: AppCardPorts;
  /** Reports a ticket the pipeline closed, so every GitHub view on screen reloads. */
  onActed?: (on: ActedOn) => void;
  /** Called when the operator presses a project row's Refresh, which restarts a stopped poll. */
  onOperatorRefresh?: () => void;
};

/** The Projects panel's ticket pipeline, with the pull request each lane terminal's lane read. */
export interface ProjectsPipelineState {
  pipeline: ProjectsPipeline;
  /** Reads every project but the selected one again, as after a Merge undo window's merge, waiting for the window to show while Quay is minimized; the selected one follows the bump that merge causes. */
  reloadOthers: () => void;
  /** Each lane's pull request as last read, for those a read has landed for. */
  laneReads: readonly LaneRead[];
}

/** The tickets read for the repository at `root`. */
const ticketsAt = (tickets: Readonly<Record<string, RepoTickets>>, root: string): RepoTickets | undefined =>
  tickets[root] ?? Object.entries(tickets).find(([path]) => isSamePath(path, root))?.[1];

/** What the lane takes from a ticket as last listed. */
function laneTicket(issue: GithubIssue | undefined): LaneInput["ticket"] {
  if (!issue) return null;
  const blocker = issue.state === "OPEN" ? issue.blockedBy[0] : undefined;
  return {
    title: issue.title,
    assignee: issue.assignees[0]?.login ?? null,
    blocker: blocker ? blockerRef(blocker) : null,
  };
}

/**
 * The Projects panel's ticket pipeline: each terminal's lane from its link, its ticket as listed
 * and its pull request as read, and each project's Ready to start, Blocked and Merged today. Close
 * closes the ticket and reads its project again, which for the selected project is the
 * `githubChangeSeq` bump that `onActed` causes; the other moves are the app's. Each project's action
 * cards come from `actionCards` over the same reads and `cardStore`, worked out again when a lane
 * reaches its 60 seconds, when a card's data turns stale, and each minute while a Review card
 * shows its terminal's idle time; the
 * store `actionCards` gives back replaces the stored one, and the card record lines it gives,
 * `shown` and `gone`, are written once each through the card ports. Only once
 * `terminalsLoaded`, when Quay has listed its terminals, can a Review card end because its terminal
 * closed. Dismiss and Restore change `cardStore`, so the
 * cards are worked out again at once. `following` says when GitHub is read again, as
 * `usePipelineReads` describes: the selected project follows the shared poll, and no timer reads
 * any project. A card's send re-reads its repository with the read a row's Refresh makes, so the
 * panel draws from that read too and the row's checked time moves.
 *
 * A hidden project is left out (#1188): GitHub is not read for its tickets or its terminals'
 * lanes, and it is left out of the cards' snapshot, so it gets no cards and takes no open slot.
 * Its terminals stay in the links the cards are judged by, so its open cards are not judged gone,
 * and hiding or showing it writes no card record line. Once shown, it is read afresh and its cards
 * are worked out from that read; a card it had that still qualifies keeps its `card_id`.
 */
export function useProjectsPipeline(
  terminals: readonly TerminalInfo[],
  projects: readonly Project[],
  projectWorktrees: Readonly<Record<string, readonly GitWorktree[]>>,
  linking: CompanionLinking,
  waiting: (terminal: TerminalInfo) => boolean,
  moves: PipelineMoves,
  cardStore: CardStoreState,
  following: PipelineFollowing,
  terminalsLoaded: boolean,
): ProjectsPipelineState {
  const rootOf = useCallback(
    (terminal: TerminalInfo) => terminalRepository(terminal, projects, projectWorktrees).path,
    [projects, projectWorktrees],
  );
  // A hidden project is read for nothing and gets no cards; its reads start again once it is shown.
  const shownProjects = useMemo(() => visibleProjects(projects), [projects]);
  // Only a lane's pull request is read: a terminal with a ticket slot and a pull request slot, outside hidden projects.
  const laneLocations = useMemo(
    () =>
      terminals.flatMap((terminal): (PullRequestLocation & { terminalId: string })[] => {
        if (inHiddenProject(terminal.project_path, projects, projectWorktrees)) return [];
        const link = linking.linkOf(terminal);
        const pr = link?.ticket ? link.pull_request : null;
        return pr ? [{ terminalId: terminal.id, repoPath: rootOf(terminal), repo: pr.repo, number: pr.number }] : [];
      }),
    [terminals, linking, rootOf, projects, projectWorktrees],
  );
  const repoPaths = useMemo(() => shownProjects.map((p) => p.path), [shownProjects]);
  const { tickets, readiness, readinessReadAt, reloadOthers, rereadRepo, isRefreshing, checkedAt } = usePipelineReads(repoPaths, laneLocations, following);
  const { selected } = following;
  const laneReads = useMemo(
    () =>
      laneLocations.flatMap(({ repoPath, repo, number }): LaneRead[] => {
        const location = { repoPath, repo, number };
        const key = pullRequestKey(location);
        const read = readiness[key];
        const readAt = readinessReadAt[key];
        return read && readAt !== undefined ? [{ location, read, readAt }] : [];
      }),
    [laneLocations, readiness, readinessReadAt],
  );

  // The numbers of the project's own tickets a terminal holds, which show as lanes instead.
  const linkedIn = useCallback(
    (projectPath: string) =>
      new Set(
        terminals.flatMap((t) => {
          const slot = linking.linkOf(t)?.ticket;
          return slot && slot.repo === null && isSamePath(rootOf(t), projectPath) ? [slot.number] : [];
        }),
      ),
    [terminals, linking, rootOf],
  );
  // Bumped when the cards should be worked out again with no new read: see the effect below.
  const [cardTick, setCardTick] = useState(0);
  const cardModel = useMemo(() => {
    // The lane's pull request as read, with when that read started.
    const pullRequestOf = (terminal: TerminalInfo) => {
      const at = laneLocations.find((l) => l.terminalId === terminal.id);
      const key = at ? pullRequestKey(at) : null;
      const read = key ? readiness[key] : undefined;
      const readAt = key ? readinessReadAt[key] : undefined;
      return read && readAt !== undefined ? { read, readAt } : null;
    };
    return actionCards({
      projects: shownProjects.map((p) => {
        const read = ticketsAt(tickets, p.path);
        // The repository the project's tickets come from, named by any of their URLs.
        const repo = read ? ([...read.open, ...read.closed].map(repoOf).find((r) => r !== null) ?? null) : null;
        return {
          projectPath: p.path,
          readyToStart: read
            ? { tickets: readyToStart({ open: read.open, viewer: read.viewer, linked: linkedIn(p.path) }), readAt: read.readAt, complete: read.openComplete, repo }
            : null,
          terminals: terminals
            .filter((t) => isSamePath(rootOf(t), p.path))
            .map((t) => ({ ...t, link: linking.linkOf(t), pullRequest: pullRequestOf(t) })),
        };
      }),
      store: cardStore.store,
      // Every terminal, a hidden project's too: one that holds a card's pull request keeps it from ending.
      terminalLinks: terminalsLoaded ? terminals.map((t) => linking.linkOf(t)) : null,
      now: Date.now(),
    });
    // `cardTick` asks for the cards again with a later `now`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownProjects, tickets, linkedIn, terminals, linking, rootOf, laneLocations, readiness, readinessReadAt, cardStore.store, terminalsLoaded, cardTick]);
  const { cards, dismissed, wakeAt, staleAt } = cardModel;
  const showsReview = cards.some((card) => card.type === "review");

  // Work the cards out again when a lane reaches its 60 seconds, when a card's data passes 10
  // minutes and its age turns the warning colour, and each minute while a Review card's why line
  // counts its terminal's idle time.
  useEffect(() => {
    const at = Math.min(wakeAt ?? Infinity, staleAt ?? Infinity, showsReview ? Date.now() + 60_000 : Infinity);
    if (at === Infinity) return;
    const timer = setTimeout(() => setCardTick((t) => t + 1), Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  }, [wakeAt, staleAt, showsReview, cardTick]);

  // The store `actionCards` gave back replaces the stored one; an unchanged store is the same object.
  // Each model's card record lines are written once, though the effect may run again for it.
  const { replace: replaceCardStore, store: heldCardStore } = cardStore;
  const recordEvent = moves.cardPorts?.recordCardEvent;
  const recorded = useRef<typeof cardModel | null>(null);
  useEffect(() => {
    if (recorded.current !== cardModel) {
      recorded.current = cardModel;
      if (recordEvent) cardModel.events.forEach(recordEvent);
    }
    if (cardModel.store !== heldCardStore) replaceCardStore(cardModel.store);
  }, [cardModel, heldCardStore, replaceCardStore, recordEvent]);

  // What a card's re-read checks after its read lands: the terminals, their links and the lanes as
  // they stand then, not as they stood when Send was clicked.
  const latest = useRef({ terminals, linking, rootOf, laneLocations });
  useEffect(() => {
    latest.current = { terminals, linking, rootOf, laneLocations };
  }, [terminals, linking, rootOf, laneLocations]);
  const rereadCard = useCallback(
    async (card: ActionCard): Promise<CardReread> => {
      const read = await rereadRepo(card.projectPath);
      const { terminals: terminalsNow, linking: links, rootOf: rootNow, laneLocations: lanes } = latest.current;
      if (card.type === "implement") {
        if (!read.tickets) throw new Error(`Could not read the tickets of ${card.projectPath}`);
        const { open, closed, viewer } = read.tickets;
        const ticket = open.find((i) => i.number === card.number) ?? closed.find((i) => i.number === card.number) ?? null;
        const holder = terminalsNow.find((t) => {
          const slot = links.linkOf(t)?.ticket;
          return slot?.repo === null && slot.number === card.number && isSamePath(rootNow(t), card.projectPath);
        });
        return { type: "implement", ticket, viewer, linkedTo: holder?.name ?? null };
      }
      const held = card.lane.pullRequest;
      const lane = lanes.find((l) => l.terminalId === card.lane.id && l.number === held.number && (l.repo === held.repo || (!!l.repo && !!held.repo && sameRepo(l.repo, held.repo))));
      if (!lane) return { type: "review", pullRequest: null };
      const pr = read.pullRequests.find((p) => pullRequestKey(p.location) === pullRequestKey(lane));
      if (!pr) throw new Error(`Could not read pull request #${card.number}`);
      return { type: "review", pullRequest: pr.read };
    },
    [rereadRepo],
  );
  const cardPorts = useMemo(() => (moves.cardPorts ? { ...moves.cardPorts, rereadRepo: rereadCard } : undefined), [moves.cardPorts, rereadCard]);
  const { dismiss: dismissKey, restore: restoreKey } = cardStore;
  const onDismiss = useCallback((card: ActionCard) => dismissKey(cardKey(card)), [dismissKey]);
  const onRestore = useCallback((card: DismissedCard) => restoreKey(card.key), [restoreKey]);

  const pipeline = useMemo<ProjectsPipeline>(() => {
    const locationOf = (terminal: TerminalInfo) => laneLocations.find((l) => l.terminalId === terminal.id) ?? null;
    const readOf = (terminal: TerminalInfo) => {
      const at = locationOf(terminal);
      return at ? (readiness[pullRequestKey(at)] ?? null) : null;
    };
    return {
      laneOf: (terminal) => {
        const link = linking.linkOf(terminal);
        const slot = link?.ticket;
        if (!slot) return null;
        const read = slot.repo === null ? ticketsAt(tickets, rootOf(terminal)) : undefined;
        const issue = read?.open.find((i) => i.number === slot.number) ?? read?.closed.find((i) => i.number === slot.number);
        return ticketLane({ link, ticket: laneTicket(issue), pullRequest: readOf(terminal), waiting: waiting(terminal), now: Date.now() });
      },
      listsOf: (projectPath) => {
        const read = ticketsAt(tickets, projectPath);
        if (!read) return null;
        return {
          lists: pipelineLists({ open: read.open, openComplete: read.openComplete, closed: read.closed, viewer: read.viewer, linked: linkedIn(projectPath), now: Date.now() }),
          complete: read.openComplete,
        };
      },
      onMerge: (terminal) => {
        const at = locationOf(terminal);
        const pr = readOf(terminal);
        if (at && pr) moves.onMerge(terminal, { repoPath: at.repoPath, repo: at.repo, number: at.number }, pr);
      },
      onOpenTicket: moves.onOpenTicket,
      onClose: (repoPath: string, ref: LinkRef, reason: CloseReason) => {
        closeTicket({ repoPath, ...ref }, reason, null)
          .then(() => {
            // A lane closes its ticket from its terminal's folder, which may be a worktree of the project.
            const project = terminalRepository({ project_path: repoPath }, projects, projectWorktrees).path;
            if (!isSamePath(project, selected)) void rereadRepo(project);
            moves.onActed?.({ repoPath, repo: ref.repo });
          })
          .catch((err) => {
            console.error(`Could not close #${ref.number}:`, err);
            void showNotice(`Could not close #${ref.number}: ${err}`);
          });
      },
      start: moves.start,
      onMore: moves.onMore,
      onRefresh: (repoPath: string) => {
        moves.onOperatorRefresh?.();
        void rereadRepo(repoPath);
      },
      isRefreshing,
      checkedAt: (projectPath) => (isSamePath(projectPath, selected) ? null : checkedAt(projectPath)),
      cardsOf: (projectPath) => cards.filter((card) => isSamePath(card.projectPath, projectPath)),
      laneCardOf: (terminal) => cards.find((card): card is ReviewCard => card.type === "review" && card.lane.id === terminal.id) ?? null,
      cardPorts,
      dismissedOf: (projectPath) => dismissed.filter((card) => isSamePath(card.projectPath, projectPath)),
      onDismiss,
      onRestore,
    };
  }, [laneLocations, readiness, tickets, linking, rootOf, waiting, moves, projects, projectWorktrees, selected, rereadRepo, isRefreshing, checkedAt, linkedIn, cards, cardPorts, dismissed, onDismiss, onRestore]);

  return { pipeline, reloadOthers, laneReads };
}
