import { neonPart } from "../../lib/neon.ts";
import { WAITING_ON_YOU } from "../../lib/waiting.ts";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import type { LinkRef, LinkSlotName, TerminalInfo, TerminalLink } from "../terminal/types.ts";
import type { Project } from "../workspace/types.ts";
import type { GitWorktree } from "../git/types.ts";
import {
  clampCompanionWidth,
  companionWidthByKey,
  MAX_COMPANION_WIDTH,
  MIN_COMPANION_WIDTH,
  type CompanionPrefs,
} from "./companionPrefs.ts";
import { REPOSITORY_VIEW_ID, firstView, switchableViews, type CompanionView, type CompanionViewId } from "./companionViews.ts";
import { terminalRepository, type TerminalRepository } from "./terminalRepository.ts";
import { RepositoryView } from "./RepositoryView.tsx";
import { PullRequestView, type NumberedPullRequestAsk, type PullRequestAsk } from "./PullRequestView.tsx";
import { TicketView, type TicketActions, type TicketLocation } from "./TicketView.tsx";
import { refText, SLOT_LABELS, TerminalLinkBar } from "./TerminalLinkBar.tsx";
import { SECONDARY } from "./buttonStyles.ts";
import { LinkToPicker } from "./LinkToPicker.tsx";
import type { LinkChoice } from "./linkChoices.ts";
import { diffLensFor, type DiffLensTarget } from "./diffLensTarget.ts";
import { ToposViewSlot, type CompanionTopos } from "./ToposDock.tsx";
import { ActivityView, type ActivityFocus, type CompanionActivity } from "./ActivityView.tsx";
import type { GithubFollow } from "../github/pollModel.ts";
import { SurfaceView, type SurfaceFocus } from "../surface/SurfaceView.tsx";
import { useSurfacesRead } from "../surface/surfaceHost.ts";
import { useSurfacesIn } from "../surface/surfacePlaces.ts";
import { askingOf } from "../surface/surfaceAttention.ts";
import type { SurfaceRecord } from "../surface/surfaceTypes.ts";
import { useKeptFocus } from "../surface/useKeptFocus.ts";
import { useAskingOver, useAskingState, type AskedOfRender } from "./useAskingOver.ts";

/** What the companion reads and changes about terminal links. */
export interface CompanionLinking {
  /** The terminal's link as last resolved, or null when it has none. */
  linkOf: (terminal: TerminalInfo) => TerminalLink | null;
  pin: (terminalId: string, slot: LinkSlotName, ref: LinkRef) => void;
  unpin: (terminalId: string, slot: LinkSlotName) => void;
  /** What Link to... offers the terminal: guesses when `query` is empty, else search results. */
  choices: (terminal: TerminalInfo, query: string) => readonly LinkChoice[];
  /** Fetches what Link to... offers the terminal. */
  loadChoices: (terminal: TerminalInfo) => void;
  /** The `owner/name` of the terminal's own repository, or null until it is read; without it, it is not known. */
  ownRepoOf?: (terminal: TerminalInfo) => string | null;
}

/** The diff lens as the companion sees it: which one is open, and how to open or close it. */
export interface CompanionLens {
  /** The diff lens open now, or null. */
  shown: DiffLensTarget | null;
  openDiff: (target: DiffLensTarget) => void;
  close: () => void;
}

/** The run or work order picked in the Workflows panel, as the Run view shows it. */
export interface CompanionRun {
  /** The run's key, `engine:id`. */
  key: string;
  /** The Run view's content: the run and its decision. */
  content: ReactNode;
  /** Whether the content is a decision that waits on the operator; absent means it is not. */
  undecided?: boolean;
}

/**
 * The Praxis Builder's inspector as the companion sees it, while the builder's stage tab is in
 * front: the Inspector view hands the builder the element to draw it into.
 */
export interface CompanionInspector {
  /** Takes the element the Inspector view gives the builder, or null when the view goes. */
  slot: (el: HTMLElement | null) => void;
}

/**
 * The viewed ticket and the viewed pull request: what the companion shows for the selected terminal
 * in each slot's view without it being in the terminal link, or null in a slot that has none. They
 * are not saved, and go when another terminal is selected.
 */
export type ViewedRefs = Readonly<Record<LinkSlotName, LinkRef | null>>;

/** No viewed ticket or pull request. */
const NOTHING_VIEWED: ViewedRefs = { ticket: null, pull_request: null };

/** What the companion knows about the selected terminal, handed to each view. */
export interface CompanionContext {
  terminal: TerminalInfo;
  repository: TerminalRepository;
  /** The terminal's link, or null when it has none. */
  link: TerminalLink | null;
  /** The `owner/name` of the terminal's own repository, which a ref without one is in, or null while it is not known. */
  ownRepo: string | null;
  /** The viewed ticket and pull request, which the Ticket and Pull request views show over the link's. */
  viewed: ViewedRefs;
  /**
   * Shows `ref` in `slot`'s view as the viewed ticket or pull request, without changing the
   * terminal link; a ref the slot already holds shows as the link's own.
   */
  showRef: (slot: LinkSlotName, ref: LinkRef) => void;
  /** Terminal links, or null where the companion has none to change (as in some tests). */
  linking: CompanionLinking | null;
  /** The diff lens, or null where the companion opens none (as in some tests). */
  lens: CompanionLens | null;
  /** Starts work on a ticket, or null where the companion starts none (as in some tests). */
  ticketActions: TicketActions | null;
  /** The shared GitHub poll the views follow, or null where there is none (as in some tests). */
  github: GithubFollow | null;
  /** Topos, or null where the companion shows none (as in some tests). */
  topos: CompanionTopos | null;
  /** What the Activity view reads, or null where the companion shows none (as in some tests). */
  activity: CompanionActivity | null;
  /** The Activity entry the latest show request asked for, or null. */
  focus: ActivityFocus | null;
  /** The terminal's companion surfaces, oldest first. */
  surfaces: readonly SurfaceRecord[];
  /** The surface the latest show request asked for, or null. */
  surfaceFocus: SurfaceFocus | null;
  /** The run picked in the Workflows panel, or null while none is. */
  run: CompanionRun | null;
  /** The Praxis Builder's inspector while its stage tab is in front, or null. */
  inspector: CompanionInspector | null;
  /** What the latest request asked of the pull request view, until the view takes it, or null. */
  pullRequestAsk: NumberedPullRequestAsk | null;
  /** Called by the pull request view once it has acted on the ask numbered `seq`. */
  takePullRequestAsk: (seq: number) => void;
  /** Shows `view` for the terminal, as the view switch does. */
  show: (view: CompanionViewId) => void;
}

/**
 * Whether `slot` holds `ref`. A ref without a repository is in `ownRepo`, the terminal's own; while
 * that is not known, such a ref is the same only as another without one. Names match in any case.
 */
const holds = (slot: LinkRef | null | undefined, ref: LinkRef, ownRepo: string | null) => {
  if (!slot || slot.number !== ref.number) return false;
  const held = slot.repo ?? ownRepo;
  const asked = ref.repo ?? ownRepo;
  return held === null || asked === null ? held === asked : held.toLowerCase() === asked.toLowerCase();
};

/** What `slot`'s view shows: the viewed ref when there is one, else the link's slot. */
const shownRef = (slot: LinkSlotName, { link, viewed }: Pick<CompanionContext, "link" | "viewed">): LinkRef | null =>
  viewed[slot] ?? link?.[slot] ?? null;

/**
 * Over a view that shows a viewed ticket or pull request, which the terminal link does not hold in
 * `slot`: it says so, and its Link to control pins it to that slot. Nothing while the slot holds it.
 */
const LinkViewed = ({ slot, context }: { slot: LinkSlotName; context: CompanionContext }) => {
  const { terminal, link, ownRepo, viewed, linking } = context;
  const target = viewed[slot];
  if (!target || !linking || holds(link?.[slot], target, ownRepo)) return null;
  return (
    <div role="group" aria-label="Not linked" className="px-3 pt-3 flex items-center gap-2 text-xs">
      <span className="min-w-0 flex-1 text-[#8b949e]">
        {SLOT_LABELS[slot]} {refText(target)} is not linked to {terminal.name}.
      </span>
      <button
        type="button"
        title={`Pin ${SLOT_LABELS[slot].toLowerCase()} ${refText(target)} to ${terminal.name}`}
        onClick={() => linking.pin(terminal.id, slot, target)}
        className={`shrink-0 ${SECONDARY}`}
      >
        Link to {terminal.name}
      </button>
    </div>
  );
};

/** Whether `link` fills either slot. */
export function isLinked(link: TerminalLink | null): boolean {
  return !!(link?.ticket || link?.pull_request);
}

/**
 * The Repository view: the selected terminal's repository, with a Link to... control while the
 * terminal has no link.
 */
export const REPOSITORY_VIEW: CompanionView<CompanionContext> = {
  id: REPOSITORY_VIEW_ID,
  label: "Repository",
  available: () => true,
  render: ({ terminal, repository, link, linking }) => (
    <RepositoryView terminal={terminal} repository={repository}>
      {linking && !isLinked(link) && (
        <LinkToPicker
          choices={(query) => linking.choices(terminal, query)}
          onOpen={() => linking.loadChoices(terminal)}
          onPick={(slot, ref) => linking.pin(terminal.id, slot, ref)}
        />
      )}
    </RepositoryView>
  ),
};

/**
 * The Pull request view: the viewed pull request, else the terminal's pull request slot, with its
 * header and readiness card, and Link to while the slot does not hold the viewed one. Keyed by the
 * pull request, so another one starts with a fresh merge control.
 */
export const PULL_REQUEST_VIEW: CompanionView<CompanionContext> = {
  id: "pull-request",
  label: "Pull request",
  available: (context) => shownRef("pull_request", context) !== null,
  render: (context) => {
    const { terminal, repository, lens, topos, github, pullRequestAsk, takePullRequestAsk } = context;
    const target = shownRef("pull_request", context);
    if (!target) return null;
    return (
      <>
        <LinkViewed slot="pull_request" context={context} />
        <PullRequestView
          key={`${repository.path}|${target.repo ?? ""}#${target.number}`}
          repoPath={repository.path}
          repo={target.repo}
          number={target.number}
          ask={pullRequestAsk}
          onAskTaken={takePullRequestAsk}
          github={github}
          lens={
            lens || topos
              ? {
                  openOn: (file) => {
                    const lensTarget = diffLensFor(terminal.id, repository.path, target, file);
                    if (lensTarget) lens?.openDiff(lensTarget);
                  },
                  // A click on a readiness cell closes whichever lens is open.
                  closeIfOpen: () => {
                    if (lens?.shown) lens.close();
                    if (topos?.wide) topos.closeWide();
                  },
                }
              : null
          }
        />
      </>
    );
  },
};

/**
 * The Ticket view: the viewed ticket, else the terminal's ticket slot, with its header and status
 * card, and Link to while the slot does not hold the viewed one. A blocker or pull request it shows
 * becomes the viewed one, and the link stays as it was. Keyed by the ticket, so another one starts
 * with its own arrival cell.
 */
export const TICKET_VIEW: CompanionView<CompanionContext> = {
  id: "ticket",
  label: "Ticket",
  available: (context) => shownRef("ticket", context) !== null,
  render: (context) => {
    const { repository, ticketActions, github, showRef } = context;
    const target = shownRef("ticket", context);
    if (!target) return null;
    return (
      <>
        <LinkViewed slot="ticket" context={context} />
        <TicketView
          key={`${repository.path}|${target.repo ?? ""}#${target.number}`}
          repoPath={repository.path}
          repo={target.repo}
          number={target.number}
          actions={ticketActions}
          github={github}
          showTicket={(ref) => showRef("ticket", ref)}
          showPullRequest={(ref) => showRef("pull_request", ref)}
        />
      </>
    );
  },
};

/**
 * The Topos view: the commit graph of the selected terminal's repository. Topos itself is drawn
 * once by the app and laid over this view's slot, so it keeps its state while the view is away.
 * The companion header's Wide toggle opens it as the Topos lens.
 */
export const TOPOS_VIEW: CompanionView<CompanionContext> = {
  id: "topos",
  label: "Topos",
  available: ({ topos }) => topos !== null,
  render: ({ topos }) => topos && <ToposViewSlot topos={topos} />,
};

/**
 * The Activity view: the selected terminal's tool calls and message trail, a message strip to send
 * it a task, and its pending permission requests answered in place. Keyed by the terminal, so
 * another one starts with its outputs folded and an empty strip.
 */
export const ACTIVITY_VIEW: CompanionView<CompanionContext> = {
  id: "activity",
  label: "Activity",
  available: ({ activity }) => activity !== null,
  render: ({ terminal, activity, focus }) =>
    activity && <ActivityView key={terminal.id} terminal={terminal} activity={activity} focus={focus} />,
};

/** The Surface view: the selected terminal's companion surfaces, while it has any. */
export const SURFACE_VIEW: CompanionView<CompanionContext> = {
  id: "surface",
  label: "Surface",
  available: ({ surfaces }) => surfaces.length > 0,
  render: ({ terminal, surfaces, surfaceFocus }) => <SurfaceView terminal={terminal} surfaces={surfaces} focus={surfaceFocus} />,
};

/**
 * The Run view: the run or work order picked in the Workflows panel and its decision. It is not
 * the selected terminal's own, so it shows while a run is picked whatever terminal is selected,
 * and with none.
 */
export const RUN_VIEW: CompanionView<CompanionContext> = {
  id: "run",
  label: "Run",
  available: ({ run }) => run !== null,
  render: ({ run }) => run?.content ?? null,
};

/** The element the Inspector view hands the builder, which draws the selected node's Inspector into it. */
const InspectorSlot = ({ inspector }: { inspector: CompanionInspector }) => (
  <div ref={inspector.slot} data-inspector-slot className="h-full min-h-0 flex flex-col" />
);

/**
 * The Inspector view: the Praxis Builder's inspector for its selected node, only while the
 * builder's stage tab is in front. Like the Run view it is not the selected terminal's own, so it
 * shows whatever terminal is selected, and with none.
 */
export const INSPECTOR_VIEW: CompanionView<CompanionContext> = {
  id: "inspector",
  label: "Inspector",
  available: ({ inspector }) => inspector !== null,
  render: ({ inspector }) => inspector && <InspectorSlot inspector={inspector} />,
};

/** The views the companion registers, in the order its view switch lists them. */
export const COMPANION_VIEWS: readonly CompanionView<CompanionContext>[] = [
  PULL_REQUEST_VIEW,
  TICKET_VIEW,
  REPOSITORY_VIEW,
  ACTIVITY_VIEW,
  SURFACE_VIEW,
  RUN_VIEW,
  TOPOS_VIEW,
  INSPECTOR_VIEW,
];

/**
 * A request from outside the companion, such as a pick in the Source control panel, to show `view`
 * for the terminal `terminalId`. Each new `seq` is a new request, so asking again for the view
 * already asked for shows it again after the operator switched away.
 */
export interface CompanionShowRequest {
  terminalId: string;
  view: CompanionViewId;
  /**
   * The ticket or pull request to show in `view`, the Ticket or Pull request view, as the viewed
   * one, such as a Source control pick; the terminal link stays as it was.
   */
  ref?: LinkRef;
  /** The Activity entry to show, such as the message an Agents panel reply preview names. */
  entryId?: string;
  /** The surface to show, such as the one a terminal row's chip names. */
  surfaceId?: string;
  /** Whether that surface is asked for as the operator has moved it to the companion. */
  moved?: boolean;
  /** What to ask of the pull request view, such as a pie stroke's Checks, Comment or confirm step. */
  pullRequest?: PullRequestAsk;
  seq: number;
}

/**
 * The show request for a Source control pick of `ref` for the terminal `terminalId`, numbered `seq`:
 * it shows `ref` in `slot`'s view as the viewed one, and links nothing.
 */
export const viewRequest = (terminalId: string, slot: LinkSlotName, ref: LinkRef, seq: number): CompanionShowRequest => ({
  terminalId,
  view: slot === "ticket" ? TICKET_VIEW.id : PULL_REQUEST_VIEW.id,
  ref,
  seq,
});

/**
 * A ticket to show that is not the selected terminal's, such as a Ready to start ticket picked in
 * the Projects panel or the blocker a lane jumps to. Each new `seq` shows it again after Close.
 */
export interface CompanionTicket extends TicketLocation {
  seq: number;
}

/** The divider's hit area and the line it draws, in CSS px. */
const DIVIDER_HIT_WIDTH = 9;
const DIVIDER_LINE_WIDTH = 1;

interface CompanionProps {
  /** The selected terminal, or null when there is none. */
  selectedTerminal: TerminalInfo | null;
  projects: readonly Project[];
  projectWorktrees: Readonly<Record<string, readonly GitWorktree[]>>;
  /** The registered views, in the order the view switch lists them. */
  views: readonly CompanionView<CompanionContext>[];
  prefs: CompanionPrefs;
  /** Terminal links; without it the companion shows none. */
  linking?: CompanionLinking | null;
  /** The diff lens; without it the companion offers none. */
  lens?: CompanionLens | null;
  /** Starts work on a ticket; without it the Ticket view offers no Implement. */
  ticketActions?: TicketActions | null;
  /** The shared GitHub poll; without it the views reload only on Refresh and their own actions. */
  github?: GithubFollow | null;
  /** Topos; without it the companion offers no Topos view. */
  topos?: CompanionTopos | null;
  /** What the Activity view reads; without it the companion offers no Activity view. */
  activity?: CompanionActivity | null;
  /** The latest request to show a view; one for a terminal other than the selected one is ignored. */
  showRequest?: CompanionShowRequest | null;
  /** The run picked in the Workflows panel; without it the companion offers no Run view. */
  run?: CompanionRun | null;
  /**
   * The Praxis Builder's inspector while its stage tab is in front. While it is given the
   * companion shows the Inspector view, and once it goes, the view it showed before.
   */
  inspector?: CompanionInspector | null;
  /** A toast at the foot of the companion, such as the Merge undo window's; none when null. */
  toast?: ReactNode;
  /**
   * A ticket that is not the selected terminal's. Until it is closed, a view is asked for over it
   * or another terminal is selected, it shows in the Ticket view over the terminal's views, with
   * no terminal selected too.
   */
  ticket?: CompanionTicket | null;
  /** Shows another ticket the handed-in one names, such as its blocker; without it none is offered. */
  onShowTicket?: ((ref: LinkRef) => void) | null;
  /** Whether the operator folded the companion. It is then out of sight, and keeps what it holds. */
  folded?: boolean;
}

/** Whether `element` is in the companion. */
export const inCompanion = (element: Element | null): boolean => !!element?.closest('aside[aria-label="Companion"]');

/** The right-hand column that shows what the selected terminal is working on. */
export const Companion = ({
  selectedTerminal,
  projects,
  projectWorktrees,
  views,
  prefs,
  linking = null,
  lens = null,
  ticketActions = null,
  github = null,
  topos = null,
  activity = null,
  showRequest = null,
  run = null,
  inspector = null,
  toast = null,
  ticket = null,
  onShowTicket = null,
  folded = false,
}: CompanionProps) => {
  const [width, setWidth] = useState(() => prefs.readWidth());
  // The view picked on the switch holds while its terminal stays selected and still has it.
  // Selecting another terminal forgets it, so every selection starts from the first view, unless a
  // surface of the terminal asks: then the Surface view shows over it, or Activity when a
  // permission request waits too.
  const [picked, setPicked] = useState<{ terminalId: string; view: CompanionViewId } | null>(null);
  // While the builder's inspector is given, the Inspector view shows, unless a view is picked over
  // it; `picked` keeps the view from before, which comes back once the inspector goes.
  const [overInspector, setOverInspector] = useState<CompanionViewId | null>(null);
  if (!inspector && overInspector !== null) setOverInspector(null);
  // The Activity entry the latest request asked for, while its terminal stays selected.
  const [focus, setFocus] = useState<(ActivityFocus & { terminalId: string }) | null>(null);
  // The surface the latest request asked for, while its terminal stays selected.
  const [surfaceFocus, setSurfaceFocus] = useState<(SurfaceFocus & { terminalId: string }) | null>(null);
  // What the latest request asked of the pull request view, while its terminal stays selected and
  // until the view takes it, so a view that comes back later does not act on it again.
  const [prAsk, setPrAsk] = useState<(NumberedPullRequestAsk & { terminalId: string }) | null>(null);
  // The viewed ticket and pull request, while their terminal stays selected.
  const [viewed, setViewed] = useState<{ terminalId: string; refs: ViewedRefs } | null>(null);
  const selectedLink = selectedTerminal ? (linking ? linking.linkOf(selectedTerminal) : (selectedTerminal.link ?? null)) : null;
  const ownRepo = (selectedTerminal && linking?.ownRepoOf?.(selectedTerminal)) ?? null;
  /** Makes `ref` the viewed one in `slot` for the terminal `terminalId`; none when `ref` is null or the slot holds it. */
  const setViewedRef = useCallback(
    (terminalId: string, slot: LinkSlotName, ref: LinkRef | null) =>
      setViewed((current) => {
        const refs = current?.terminalId === terminalId ? current.refs : NOTHING_VIEWED;
        return { terminalId, refs: { ...refs, [slot]: ref && !holds(selectedLink?.[slot], ref, ownRepo) ? ref : null } };
      }),
    [selectedLink, ownRepo],
  );
  const surfaces = useSurfacesIn(selectedTerminal?.id ?? null, "companion");
  const asking = askingOf(surfaces);
  const ready = useSurfacesRead() && activity?.permissionsRead !== false;
  // While an asking surface of the terminal shows, the Surface view is over the view the state below gives.
  const askingState = useAskingState(selectedTerminal?.id ?? null, asking);
  const { open: openAsking, leave: leaveAsking } = askingState;
  const asks = asking.length > 0;
  const selectedId = selectedTerminal?.id ?? null;
  const hasInspector = inspector !== null;
  const asideRef = useRef<HTMLElement | null>(null);
  // The Surface view keeps the focus while it is on screen. When the view leaves with the focus in it,
  // as it does with the last question, the focus goes to the switch, on the view that shows instead.
  const keptFocus = useKeptFocus(selectedId ?? "", (left) => {
    if (left.closest("[data-surface-view]") === null) return;
    asideRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
  });
  /** Makes `view` the one underneath. */
  const showUnderneath = useCallback(
    (view: CompanionViewId) => {
      if (selectedId === null) return;
      setSurfaceFocus(null);
      if (hasInspector) setOverInspector(view);
      else setPicked({ terminalId: selectedId, view });
    },
    [selectedId, hasInspector],
  );
  const viewedRefs = viewed && viewed.terminalId === selectedId ? viewed.refs : NOTHING_VIEWED;
  const context = useMemo<CompanionContext | null>(
    () =>
      selectedTerminal
        ? {
            terminal: selectedTerminal,
            repository: terminalRepository(selectedTerminal, projects, projectWorktrees),
            link: selectedLink,
            ownRepo,
            viewed: viewedRefs,
            showRef: (slot: LinkSlotName, ref: LinkRef) => {
              setViewedRef(selectedTerminal.id, slot, ref);
              leaveAsking();
              showUnderneath(slot === "ticket" ? TICKET_VIEW.id : PULL_REQUEST_VIEW.id);
            },
            linking,
            lens,
            ticketActions,
            github,
            topos,
            activity,
            focus: focus?.terminalId === selectedTerminal.id ? focus : null,
            surfaces,
            surfaceFocus: surfaceFocus?.terminalId === selectedTerminal.id ? surfaceFocus : null,
            run,
            inspector,
            pullRequestAsk: prAsk?.terminalId === selectedTerminal.id ? prAsk : null,
            takePullRequestAsk: (seq: number) => setPrAsk((current) => (current?.seq === seq ? null : current)),
            show: (view: CompanionViewId) => {
              if (view === SURFACE_VIEW.id && asks) {
                openAsking();
                return;
              }
              leaveAsking();
              showUnderneath(view);
            },
          }
        : null,
    [selectedTerminal, projects, projectWorktrees, selectedLink, ownRepo, viewedRefs, setViewedRef, linking, lens, ticketActions, github, topos, activity, focus, surfaces, surfaceFocus, run, inspector, prAsk, asks, openAsking, leaveAsking, showUnderneath],
  );
  // A handed-in ticket shows until its Close, until a view is asked for over it, or until another
  // terminal is selected; a new seq shows it again.
  const [closedTicketSeq, setClosedTicketSeq] = useState<number | null>(null);
  const [ticketOver, setTicketOver] = useState<{ seq: number; terminalId: string | null } | null>(null);
  // What this render is asked for, which comes before the asking surfaces' own rule.
  let asked: AskedOfRender | null = null;
  if (ticket && ticket.seq !== ticketOver?.seq) {
    setTicketOver({ seq: ticket.seq, terminalId: selectedId });
    asked = "leave";
  }
  const [hadInspector, setHadInspector] = useState(hasInspector);
  if (hadInspector !== hasInspector) {
    setHadInspector(hasInspector);
    if (hasInspector) asked = "leave";
  }
  // Once a ticket is withdrawn the next one may carry its seq again, so nothing is kept of it.
  if (!ticket && ticketOver) {
    setTicketOver(null);
    setClosedTicketSeq(null);
  }
  // Each request is taken once, when it arrives, as if its view were picked on the switch.
  const [takenSeq, setTakenSeq] = useState<number | null>(null);
  if (showRequest && showRequest.seq !== takenSeq) {
    setTakenSeq(showRequest.seq);
    if (showRequest.terminalId === selectedId) {
      // `merged` follows a merge and is not an ask to see the view, so an asking surface or a ticket stays over it.
      const isAsk = showRequest.pullRequest?.kind !== "merged";
      // An asking surface that is asked for shows over the view before it, as one that arrives does.
      if (showRequest.view === SURFACE_VIEW.id && asks) {
        asked = "open";
      } else {
        asked = isAsk ? "leave" : (asked ?? "wait");
        setPicked({ terminalId: showRequest.terminalId, view: showRequest.view });
        if (inspector) setOverInspector(showRequest.view);
      }
      if (showRequest.entryId) setFocus({ terminalId: showRequest.terminalId, entryId: showRequest.entryId, seq: showRequest.seq });
      const { terminalId, surfaceId, moved, seq } = showRequest;
      setSurfaceFocus(surfaceId ? { terminalId, surfaceId, moved, seq } : null);
      if (ticket && isAsk) setClosedTicketSeq(ticket.seq);
      if (showRequest.pullRequest) setPrAsk({ ...showRequest.pullRequest, terminalId: showRequest.terminalId, seq: showRequest.seq });
      const slot = showRequest.view === TICKET_VIEW.id ? "ticket" : showRequest.view === PULL_REQUEST_VIEW.id ? "pull_request" : null;
      // A ref asked for is the viewed one. A merge's steps are of the link's own pull request, which then shows.
      const ofMerge = showRequest.pullRequest?.kind === "confirm-merge" || showRequest.pullRequest?.kind === "merged";
      if (slot && (showRequest.ref || ofMerge)) setViewedRef(showRequest.terminalId, slot, showRequest.ref ?? null);
    }
  }
  if (picked && picked.terminalId !== selectedId) setPicked(null);
  if (viewed && viewed.terminalId !== selectedId) setViewed(null);
  if (surfaceFocus && surfaceFocus.terminalId !== selectedId) setSurfaceFocus(null);
  const choices = context ? switchableViews(views, context) : [];
  // While both slots are filled, the slot switch in the terminal link reaches the ticket, and the
  // view switch lists the pull request alone for the pair. A pick on the slot switch shows the
  // link's own ticket or pull request, over a viewed one.
  const bothSlots = !!(context?.link?.ticket && context.link.pull_request);
  const viewChoices = bothSlots ? choices.filter((view) => view.id !== TICKET_VIEW.id) : choices;
  const pickedView = !context
    ? undefined
    : inspector
      ? choices.find((view) => view.id === (overInspector ?? INSPECTOR_VIEW.id))
      : picked?.terminalId === context.terminal.id
        ? choices.find((view) => view.id === picked.view)
        : undefined;
  const pick = (view: CompanionViewId) => {
    // The view switch is on screen over a handed-in ticket only while an asking surface is over the ticket too.
    if (ticket) setClosedTicketSeq(ticket.seq);
    context?.show(view);
  };
  const underneathId = pickedView?.id ?? (context ? firstView(views, context, prefs.readOpensOn()) : null);
  const handedIn =
    ticket && ticket.seq !== closedTicketSeq && (ticket.seq !== ticketOver?.seq || ticketOver.terminalId === selectedId) ? ticket : null;
  const permissionPending = activity?.waiting.some((item) => item.kind === "permission" && item.terminalId === selectedId) ?? false;
  const askingOver = useAskingOver(askingState, {
    asked,
    ready,
    cardShown:
      !handedIn &&
      ((underneathId === ACTIVITY_VIEW.id && permissionPending) || (underneathId === RUN_VIEW.id && run?.undecided === true)),
    permissionPending,
    showActivity: () => showUnderneath(ACTIVITY_VIEW.id),
  });
  const shownId = askingOver ? SURFACE_VIEW.id : underneathId;
  const shown = views.find((view) => view.id === shownId) ?? null;
  const shownSlot: LinkSlotName | null = shownId === TICKET_VIEW.id ? "ticket" : shownId === PULL_REQUEST_VIEW.id ? "pull_request" : null;
  const looseTicket = askingOver ? null : handedIn;
  // With no terminal selected, the Inspector and Run views still show while they are given.
  const body: { view: CompanionView<CompanionContext>; content: ReactNode } | null =
    context && shown
      ? { view: shown, content: shown.render(context) }
      : inspector
        ? { view: INSPECTOR_VIEW, content: <InspectorSlot inspector={inspector} /> }
        : run
          ? { view: RUN_VIEW, content: run.content }
          : null;
  const resize = (next: number) => {
    setWidth(next);
    prefs.writeWidth(next);
  };
  return (
    <aside
      ref={asideRef}
      {...keptFocus}
      aria-label="Companion"
      hidden={folded}
      // The companion is a pie surface: plain right-click opens the pie (#648).
      data-pie-surface="pie"
      data-pie-target="companion"
      style={{ width }}
      className="relative shrink-0 h-full min-h-0 flex flex-col bg-[#0d1117] border-l border-[#30363d]"
    >
      <CompanionDivider width={width} onResize={setWidth} onCommit={resize} />
      {looseTicket && (
        <header className="shrink-0 h-12 px-3 flex items-center gap-2 border-b border-[#30363d] bg-[#161b22]">
          <span className="min-w-0 flex-1 truncate text-xs text-[#c9d1d9]">
            Ticket #{looseTicket.number}
            {selectedTerminal && <span className="text-[#8b949e]"> · not {selectedTerminal.name}'s</span>}
          </span>
          <button
            type="button"
            aria-label="Close this ticket"
            title={selectedTerminal ? `Back to ${selectedTerminal.name}` : "Close this ticket"}
            onClick={() => setClosedTicketSeq(looseTicket.seq)}
            className={headerToggleClass(false)}
          >
            Close
          </button>
        </header>
      )}
      {looseTicket ? (
        <section data-companion-view={TICKET_VIEW.id} aria-label={TICKET_VIEW.label} className="flex-1 min-h-0 overflow-y-auto">
          <TicketView
            key={`${looseTicket.repoPath}|${looseTicket.repo ?? ""}#${looseTicket.number}|${looseTicket.seq}`}
            repoPath={looseTicket.repoPath}
            repo={looseTicket.repo}
            number={looseTicket.number}
            actions={ticketActions}
            github={github}
            showTicket={onShowTicket}
          />
        </section>
      ) : null}
      {!looseTicket && context && shown && (
        <header className="shrink-0 flex flex-col border-b border-[#30363d] bg-[#161b22]">
          <div className="h-12 px-3 flex items-center">
            <ViewSwitch
              views={viewChoices}
              shown={shown.id}
              waiting={asks && shown.id !== SURFACE_VIEW.id ? SURFACE_VIEW.id : null}
              onPick={pick}
            />
            <div className="ml-auto shrink-0 flex items-center gap-2 pl-2">
              {lens && <DiffLensToggle context={context} lens={lens} />}
              {topos && shown.id === TOPOS_VIEW.id && <WideToggle topos={topos} />}
            </div>
          </div>
          {context.link && (
            <TerminalLinkBar
              link={context.link}
              onPin={(slot, ref) => linking?.pin(context.terminal.id, slot, ref)}
              onUnpin={(slot) => linking?.unpin(context.terminal.id, slot)}
              slotSwitch={
                bothSlots
                  ? {
                      shown: shownSlot && !context.viewed[shownSlot] ? shownSlot : null,
                      onPick: (slot) => {
                        setViewedRef(context.terminal.id, slot, null);
                        pick(slot === "ticket" ? TICKET_VIEW.id : PULL_REQUEST_VIEW.id);
                      },
                    }
                  : null
              }
            />
          )}
        </header>
      )}
      {looseTicket ? null : body ? (
        <section
          data-companion-view={body.view.id}
          // Over the pull request view the pie's diagonals are Diff lens, Comment and Checks (#650).
          data-pie-target={body.view.id === PULL_REQUEST_VIEW.id ? "companion-pr" : undefined}
          aria-label={body.view.label}
          className="flex-1 min-h-0 overflow-y-auto"
        >
          {body.content}
        </section>
      ) : (
        <p className="p-4 text-xs text-[#8b949e]">Select a terminal to see what it is working on.</p>
      )}
      {toast && <div className="shrink-0">{toast}</div>}
    </aside>
  );
};

/** The look of a companion header toggle such as Diff lens or Wide, pressed or not. */
const headerToggleClass = (pressed: boolean) =>
  `shrink-0 h-7 px-2.5 rounded-md border text-xs ${
    pressed ? "border-[#58a6ff] bg-[#1f6feb26] text-white" : "border-[#30363d] bg-[#21262d] text-[#c9d1d9] hover:bg-[#30363d]"
  }`;

/**
 * The companion header's Diff lens button, while the companion has a pull request for the selected
 * terminal, the viewed one or the link's: it opens the diff lens on that pull request, and closes
 * it while it is open.
 */
const DiffLensToggle = ({ context, lens }: { context: CompanionContext; lens: CompanionLens }) => {
  const target = diffLensFor(context.terminal.id, context.repository.path, shownRef("pull_request", context));
  if (!target) return null;
  const open = lens.shown !== null;
  return (
    <button
      type="button"
      aria-pressed={open}
      title={open ? "Close the diff lens" : "Open every diff of this pull request over the terminal"}
      onClick={() => (open ? lens.close() : lens.openDiff(target))}
      className={headerToggleClass(open)}
    >
      Diff lens
    </button>
  );
};

/**
 * The Topos view's Wide toggle in the companion header: it opens Topos as the Topos lens over the
 * terminal, and closes the lens while it is open.
 */
const WideToggle = ({ topos }: { topos: CompanionTopos }) => (
  <button
    type="button"
    aria-pressed={topos.wide}
    title={topos.wide ? "Close the Topos lens" : "Open Topos wide over the terminal"}
    onClick={() => (topos.wide ? topos.closeWide() : topos.openWide())}
    className={headerToggleClass(topos.wide)}
  >
    Wide
  </button>
);

/**
 * The companion header's view switch: one radio per view the selected terminal has, the shown one
 * checked. Arrow keys move the choice and focus together, as in a radio group. The view with
 * something waiting on the operator has the amber waiting dot.
 */
const ViewSwitch = ({
  views,
  shown,
  waiting,
  onPick,
}: {
  views: readonly CompanionView<CompanionContext>[];
  shown: CompanionViewId;
  /** The view with something waiting on the operator that is not on screen, or null. */
  waiting: CompanionViewId | null;
  onPick: (view: CompanionViewId) => void;
}) => {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (from: number, by: number) => {
    const next = (from + by + views.length) % views.length;
    onPick(views[next].id);
    buttons.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Companion view" className="flex items-stretch gap-1 h-full min-w-0 overflow-x-auto">
      {views.map((view, index) => {
        const checked = view.id === shown;
        return (
          <button
            key={view.id}
            ref={(el) => {
              buttons.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={view.id === waiting ? `${view.label}, ${WAITING_ON_YOU}` : undefined}
            tabIndex={checked ? 0 : -1}
            onClick={() => onPick(view.id)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                e.preventDefault();
                move(index, 1);
              } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                e.preventDefault();
                move(index, -1);
              }
            }}
            data-neon={neonPart("underline", checked)}
            className={`shrink-0 min-w-10 px-2.5 text-xs border-b-2 transition-colors ${
              checked ? "text-white" : "border-transparent text-[#8b949e] hover:text-white"
            }`}
          >
            {view.label}
            {view.id === waiting && (
              <span
                aria-hidden="true"
                data-waiting-dot
                className="ml-1.5 inline-block h-2 w-2 rounded-full bg-[#d29922] shadow-[0_0_0_3px_rgba(210,153,34,0.35)]"
              />
            )}
          </button>
        );
      })}
    </div>
  );
};

/**
 * The companion's left edge, a focusable window splitter: drag it, or use the arrow keys, to
 * resize the companion. Its hit area is several times the line it draws.
 */
const CompanionDivider = ({
  width,
  onResize,
  onCommit,
}: {
  width: number;
  /** A width while a drag is under way. */
  onResize: (width: number) => void;
  /** A width the operator settled on, which the companion remembers. */
  onCommit: (width: number) => void;
}) => {
  const drag = useRef<{ pointerId: number; x: number; width: number; last: number } | null>(null);
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex -- WAI-ARIA 1.2 focusable window splitter (separator with aria-valuenow)
    <div role="separator" tabIndex={0}
      aria-orientation="vertical"
      aria-label="Resize the companion"
      aria-valuenow={width}
      aria-valuemin={MIN_COMPANION_WIDTH}
      aria-valuemax={MAX_COMPANION_WIDTH}
      aria-valuetext={`${width} px`}
      title="Drag, or use the arrow keys, to resize the companion"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        drag.current = { pointerId: e.pointerId, x: e.clientX, width, last: width };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.pointerId !== e.pointerId) return;
        d.last = clampCompanionWidth(d.width - (e.clientX - d.x));
        onResize(d.last);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d || d.pointerId !== e.pointerId) return;
        drag.current = null;
        onCommit(d.last);
      }}
      onPointerCancel={() => {
        const d = drag.current;
        drag.current = null;
        if (d) onCommit(d.last);
      }}
      onKeyDown={(e) => {
        const next = companionWidthByKey(width, e.key, e.shiftKey);
        if (next === null) return;
        e.preventDefault();
        onCommit(next);
      }}
      style={{ width: DIVIDER_HIT_WIDTH, marginLeft: -Math.ceil(DIVIDER_HIT_WIDTH / 2) }}
      className="group/handle absolute top-0 bottom-0 left-0 z-20 cursor-col-resize flex justify-center outline-none touch-none"
    >
      <div
        style={{ width: DIVIDER_LINE_WIDTH }}
        className="h-full group-hover/handle:bg-[#58a6ff] group-focus-visible/handle:bg-(--quay-accent) group-focus-visible/handle:outline group-focus-visible/handle:outline-1 group-focus-visible/handle:outline-(--quay-accent)"
      />
    </div>
  );
};
