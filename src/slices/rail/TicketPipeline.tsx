import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import type { GithubIssue } from "../github/types.ts";
import { RefreshButton } from "../github/RefreshButton.tsx";
import { formatShortClock } from "../../lib/dates.ts";
import type { LinkRef, TerminalInfo } from "../terminal/types.ts";
import { SplitButton } from "../companion/SplitButton.tsx";
import type { TicketActions, TicketToStart } from "../companion/TicketView.tsx";
import { CLOSE_REASONS, CLOSE_REASON_TEXT, type CloseReason } from "../companion/ticketStatus.ts";
import { cardKey, dismissedCard, type ActionCard, type DismissedCard, type ImplementCard, type ReviewCard } from "../action-cards/actionCards.ts";
import type { CardPorts } from "../action-cards/sendCard.ts";
import { sameCardKey } from "../action-cards/cardStore.ts";
import { recordPlain } from "../action-cards/cardRecord.ts";
import {
  CardChip,
  DismissedLine,
  DismissedList,
  ImplementCardView,
  ReviewCardView,
  cardName,
  useCardOpening,
  type CardOpening,
  type SendReports,
} from "../action-cards/ActionCardView.tsx";
import { blockerRef, moreLabel, type LaneStepTone, type NeedsYou, type PipelineList, type PipelineLists, type TicketLane } from "./ticketLane.ts";
import { CollapsibleSection } from "./CollapsibleSection.tsx";
import { useSectionCollapsed } from "./sectionCollapse.ts";

/** What the Projects panel's ticket pipeline reads and does. */
export interface ProjectsPipeline {
  /** The lane a terminal row shows, or null for a plain shell. */
  laneOf: (terminal: TerminalInfo) => TicketLane | null;
  /** The lists under a project's terminals, with whether every open ticket was read; null while unread. */
  listsOf: (projectPath: string) => { lists: PipelineLists; complete: boolean } | null;
  /** Starts the Merge undo window for the lane terminal's pull request. */
  onMerge: (terminal: TerminalInfo) => void;
  /** Opens a ticket in the companion, such as a listed ticket or a lane's blocker. */
  onOpenTicket: (repoPath: string, ref: LinkRef) => void;
  onClose: (repoPath: string, ref: LinkRef, reason: CloseReason) => void;
  /** The Implement split button's ways to start a ready ticket. */
  start: TicketActions;
  /** The +N link: the rest of the tickets, in the Source control panel. */
  onMore: () => void;
  /** Re-reads one project's tickets and its terminal lanes' pull request readiness. */
  onRefresh?: (repoPath: string) => void;
  /** Whether a refresh for `repoPath` is currently in flight. */
  isRefreshing?: (repoPath: string) => boolean;
  /** When the last read that got the project's tickets finished, its lanes' reads included, in epoch ms; null before one, and for the selected project, which follows the shared poll. */
  checkedAt?: (projectPath: string) => number | null;
  /** The project's action cards, each drawn under its row; none when absent. */
  cardsOf?: (projectPath: string) => readonly ActionCard[];
  /** The Review changes card drawn under the terminal's lane, or null when it has none; none when absent. */
  laneCardOf?: (terminal: TerminalInfo) => ReviewCard | null;
  /** What the action cards read and do outside the panel; no card is drawn without them. */
  cardPorts?: CardPorts;
  /** The project's dismissed action cards, which its "N dismissed" toggle lists; none when absent. */
  dismissedOf?: (projectPath: string) => readonly DismissedCard[];
  /** Dismisses an action card, which then stays dismissed until its subject changes; cards have no Dismiss when absent. */
  onDismiss?: (card: ActionCard) => void;
  /** Deletes a card's dismissal, as Undo and Restore do, so the card qualifies again on the next evaluation. */
  onRestore?: (card: DismissedCard) => void;
}

/** What a row's dismissal gives: the card dismissed there while its dismissal stands, and the moves that dismiss a card and undo it. */
export interface RowDismissal {
  /** The card the operator last dismissed on the row, while the pipeline still lists it dismissed; null otherwise. */
  lastDismissed: DismissedCard | null;
  /** Dismisses `card` and shows its Undo on the row; absent when the pipeline can't dismiss. */
  dismiss?: (card: ActionCard) => void;
  /** Deletes the dismissal `lastDismissed` shows, and its Undo goes. */
  undo: () => void;
}

/**
 * The card the operator last dismissed on a row, for its "Dismissed. Undo" line. The line stands
 * while the pipeline lists that card as dismissed, so it goes with Undo, with Restore, or once the
 * card leaves that list, as when its dismissal is pruned. The card record hears each dismissal and
 * each Undo.
 */
export function useRowDismissal(pipeline: ProjectsPipeline): RowDismissal {
  const [dismissed, setDismissed] = useState<DismissedCard | null>(null);
  const stands = dismissed !== null && (pipeline.dismissedOf?.(dismissed.projectPath) ?? []).some((d) => sameCardKey(d.key, dismissed.key));
  if (dismissed !== null && !stands) setDismissed(null);
  const { onDismiss, onRestore, cardPorts } = pipeline;
  const dismiss = useCallback(
    (card: ActionCard) => {
      onDismiss?.(card);
      recordPlain(cardPorts, cardKey(card), card.cardId, "dismissed");
      setDismissed(dismissedCard(card));
    },
    [onDismiss, cardPorts],
  );
  const undo = useCallback(() => {
    if (dismissed) {
      onRestore?.(dismissed);
      recordPlain(cardPorts, dismissed.key, dismissed.cardId, "undone");
    }
    setDismissed(null);
  }, [dismissed, onRestore, cardPorts]);
  return { lastDismissed: stands ? dismissed : null, dismiss: onDismiss ? dismiss : undefined, undo };
}

/** The card last dismissed on the row when it is an Implement ticket card; null otherwise. */
const implementDismissed = (dismissal: RowDismissal | undefined): DismissedCard | null =>
  dismissal?.lastDismissed?.key.type === "implement" ? dismissal.lastDismissed : null;

/**
 * "Dismissed. Undo" for `card`, the card last dismissed on the row. Undo deletes its dismissal and,
 * through `opening`, brings the card back in full with focus on it.
 */
const RowUndo = ({ card, dismissal, opening }: { card: DismissedCard; dismissal?: RowDismissal; opening: CardOpening }) => (
  <DismissedLine
    card={card}
    onUndo={() => {
      dismissal?.undo();
      opening.openChip();
    }}
  />
);

const STEP_TONE: Record<LaneStepTone, string> = {
  done: "bg-[#3fb950]",
  current: "bg-[#58a6ff] shadow-[0_0_6px_#58a6ff]",
  blocked: "bg-[#f85149] shadow-[0_0_6px_#f85149]",
  failing: "bg-[#f85149] shadow-[0_0_6px_#f85149]",
  todo: "bg-[#30363d]",
};

const CHIP_TONE: Record<NeedsYou, string> = {
  Waiting: "border-[#d29922] text-[#e3b341]",
  Merge: "border-[#3fb950] text-[#3fb950]",
  Failing: "border-[#f85149] text-[#f85149]",
};

const SMALL_BUTTON = "shrink-0 h-6 px-1.5 rounded border border-[#30363d] bg-[#21262d] text-[11px] text-[#c9d1d9] hover:bg-[#30363d]";

/** The Close control: a pick of completed, not planned or duplicate closes the ticket with it. */
const CloseSelect = ({ number, onClose }: { number: number; onClose: (reason: CloseReason) => void }) => (
  <select
    aria-label={`Close #${number}`}
    title={`Close #${number} as…`}
    value=""
    onChange={(e: ChangeEvent<HTMLSelectElement>) => {
      const reason = CLOSE_REASONS.find((r) => r === e.target.value);
      if (reason) onClose(reason);
    }}
    className="shrink-0 h-6 max-w-[64px] rounded border border-[#30363d] bg-[#21262d] text-[11px] text-[#c9d1d9]"
  >
    <option value="">Close</option>
    {CLOSE_REASONS.map((reason) => (
      <option key={reason} value={reason}>
        {CLOSE_REASON_TEXT[reason]}
      </option>
    ))}
  </select>
);

/** The assignee's avatar: their initial in a circle, named for screen readers. */
const Avatar = ({ login }: { login: string }) => (
  <span
    role="img"
    data-assignee
    aria-label={`Assigned to ${login}`}
    title={`Assigned to ${login}`}
    className="shrink-0 w-4 h-4 rounded-full bg-[#30363d] text-[9px] leading-4 text-center font-semibold text-white uppercase"
  >
    {login.slice(0, 1)}
  </span>
);

const BlockerButton = ({ blocker, onOpen }: { blocker: LinkRef; onOpen: () => void }) => (
  <button
    type="button"
    aria-label={`Jump to the blocker #${blocker.number}`}
    title={`Open blocker #${blocker.number} in the companion`}
    onClick={onOpen}
    className="shrink-0 px-1 rounded text-[11px] font-mono text-[#f85149] hover:bg-[#f8514926]"
  >
    #{blocker.number}
  </button>
);

/**
 * A terminal row's lane: ticket number and title with the assignee and the age in the current
 * step; the four-step bar with its labels; then the state line, the Review ready chip of a Review
 * changes card that does not start open, the needs-you chip and the moves.
 */
export const LaneView = ({
  terminal,
  lane,
  isActive,
  onSelect,
  pipeline,
  cardChip,
}: {
  terminal: TerminalInfo;
  lane: TicketLane;
  isActive: boolean;
  onSelect: () => void;
  pipeline: ProjectsPipeline;
  /** The lane's Review ready chip, when its card does not start open. */
  cardChip?: ReactNode;
}) => {
  const repoPath = terminal.project_path;
  return (
    <div
      data-lane={terminal.id}
      className={`ml-5 mr-1 mb-1 px-1.5 py-1 rounded border text-[11px] ${isActive ? "border-[#58a6ff]/60 bg-[#1f6feb14]" : "border-[#30363d]/60"}`}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <button
          type="button"
          aria-label={`Select ${terminal.name}: #${lane.number} ${lane.title}`}
          onClick={onSelect}
          className="min-w-0 flex-1 truncate text-left text-[#c9d1d9] hover:text-white"
        >
          <span className="font-mono text-[#8b949e]">#{lane.number}</span> {lane.title}
        </button>
        {lane.assignee && <Avatar login={lane.assignee} />}
        <span data-age title="Time in this step" className="shrink-0 text-[10px] text-[#8b949e]">
          {lane.age}
        </span>
      </div>
      <ol aria-label={`Steps of #${lane.number}`} className="mt-1 grid grid-cols-4 gap-0.5">
        {lane.steps.map((step) => (
          <li key={step.id} className="min-w-0">
            <span aria-hidden className={`block h-1 rounded-full ${STEP_TONE[step.tone]}`} />
            <span
              data-step
              data-tone={step.tone}
              aria-current={step.id === lane.current ? "step" : undefined}
              className={`block truncate text-[9px] ${step.tone === "todo" ? "text-[#6e7681]" : "text-[#c9d1d9]"}`}
            >
              {step.label}
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-0.5 flex items-center gap-1 min-w-0">
        <span className="min-w-0 flex-1 truncate text-[#8b949e]" title={lane.stateLine}>
          {lane.stateLine}
        </span>
        {cardChip}
        {lane.needsYou && (
          <span data-needs-you className={`shrink-0 px-1 rounded border text-[10px] ${CHIP_TONE[lane.needsYou]}`}>
            {lane.needsYou}
          </span>
        )}
        {lane.blocker && <BlockerButton blocker={lane.blocker} onOpen={() => pipeline.onOpenTicket(repoPath, lane.blocker!)} />}
        {lane.canMerge && (
          <button type="button" aria-label={`Merge #${lane.number}`} onClick={() => pipeline.onMerge(terminal)} className={SMALL_BUTTON}>
            Merge
          </button>
        )}
        {lane.current !== "merged" && (
          <CloseSelect number={lane.number} onClose={(reason) => pipeline.onClose(repoPath, { repo: lane.repo, number: lane.number }, reason)} />
        )}
      </div>
    </div>
  );
};

const START_ITEMS = [
  { key: "implement", label: "Implement" },
  { key: "triage", label: "Triage" },
  { key: "newWorktree", label: "New worktree" },
] as const;

/**
 * One ticket in Ready to start or Blocked: its number and title, then Implement or its blocker, and
 * Close; and under it, the ticket's action card when it has one. A card that does not start open is
 * a Ready to run chip on the row instead, which opens it. A card dismissed on the row leaves
 * "Dismissed. Undo" in its place, and Undo brings the card back in full with focus on it.
 */
const ListedTicket = ({
  repoPath,
  issue,
  ready,
  pipeline,
  card,
  reports,
  dismissal,
}: {
  repoPath: string;
  issue: Pick<GithubIssue, "number" | "title" | "blockedBy">;
  ready: boolean;
  pipeline: ProjectsPipeline;
  card?: ImplementCard;
  reports?: SendReports;
  dismissal?: RowDismissal;
}) => {
  const ticket: TicketToStart = { repoPath, repo: null, number: issue.number, title: issue.title };
  const blocker = issue.blockedBy[0] ? blockerRef(issue.blockedBy[0]) : null;
  const ports = pipeline.cardPorts;
  // No card is drawn, open or as a chip, without the ports it sends through.
  const drawn = card && ports && reports ? { card, ports, reports } : null;
  const rowDismissed = implementDismissed(dismissal);
  const lastDismissed = rowDismissed?.key.number === issue.number ? rowDismissed : null;
  const opening = useCardOpening(drawn?.card, lastDismissed?.key);
  const dismiss = dismissal?.dismiss;
  return (
    <li data-ticket={issue.number} className="min-w-0">
      <div className="flex items-center gap-1 min-w-0 py-0.5">
      <button
        type="button"
        aria-label={`#${issue.number} ${issue.title}`}
        title="Open in the companion"
        onClick={() => pipeline.onOpenTicket(repoPath, { repo: null, number: issue.number })}
        className="min-w-0 flex-1 truncate text-left text-[11px] text-[#c9d1d9] hover:text-white"
      >
        <span className="font-mono text-[#8b949e]">#{issue.number}</span> {issue.title}
      </button>
      {drawn && !opening.open && <CardChip card={drawn.card} ports={drawn.ports} onOpen={opening.openChip} />}
      {ready && (
        <SplitButton
          label="Implement"
          onMain={() => pipeline.start.implement(ticket)}
          toggleLabel={`More ways to start #${issue.number}`}
          menuLabel="Start"
          items={START_ITEMS}
          onPick={(key) => pipeline.start[key](ticket)}
          tone="secondary"
        />
      )}
      {!ready && blocker && (
        <BlockerButton blocker={blocker} onOpen={() => pipeline.onOpenTicket(repoPath, blocker)} />
      )}
      <CloseSelect number={issue.number} onClose={(reason) => pipeline.onClose(repoPath, { repo: null, number: issue.number }, reason)} />
      </div>
      {drawn && opening.open && (
        <ImplementCardView
          card={drawn.card}
          ports={drawn.ports}
          takeFocus={opening.openedFromChip}
          onDismiss={dismiss ? () => dismiss(drawn.card) : undefined}
          {...drawn.reports}
        />
      )}
      {lastDismissed && !drawn && <RowUndo card={lastDismissed} dismissal={dismissal} opening={opening} />}
    </li>
  );
};

const ListSection = ({
  name,
  list,
  complete,
  repoPath,
  ready,
  pipeline,
  headerAction,
  cards = [],
  onSent,
  onGone,
  dismissal,
  hideHeader,
}: {
  name: string;
  hideHeader?: boolean;
  list: PipelineList;
  complete: boolean;
  repoPath: string;
  ready: boolean;
  pipeline: ProjectsPipeline;
  headerAction?: ReactNode;
  /** The action cards drawn under this list's rows. */
  cards?: readonly ActionCard[];
  /** Reports a sent card's "Sent to <target>". */
  onSent?: (text: string) => void;
  /** Shows a card's gone line. */
  onGone?: (text: string) => void;
  /** The card dismissed on one of this list's rows, and the moves that dismiss and undo. */
  dismissal?: RowDismissal;
}) => {
  const ports = pipeline.cardPorts;
  // Only an Implement ticket card sits under a ticket row; a Review changes card sits under its lane.
  const ticketCards = cards.filter((card): card is ImplementCard => card.type === "implement");
  const cardOf = (number: number) => ticketCards.find((card) => card.number === number);
  const reports = onSent && onGone ? { onSent, onGone } : undefined;
  // A card's ticket past the rows shown gets its row after them, so the card always sits under its
  // row; so does a ticket whose card was dismissed there, while its Undo stands. They are one list,
  // keyed by ticket, so the row keeps its state as Undo turns its line back into its card.
  const isShown = (number: number) => list.shown.some((issue) => issue.number === number);
  const extraRows: { number: number; title: string; card?: ImplementCard }[] = ports
    ? ticketCards.filter((card) => !isShown(card.number)).map((card) => ({ number: card.number, title: card.title, card }))
    : [];
  const lastDismissed = implementDismissed(dismissal);
  if (ports && lastDismissed && !isShown(lastDismissed.key.number) && !extraRows.some((row) => row.number === lastDismissed.key.number)) {
    extraRows.push({ number: lastDismissed.key.number, title: lastDismissed.title ?? "" });
  }
  return (
    <section aria-label={name} className="mt-1">
      {!hideHeader && (
        <div className="flex items-center justify-between px-1">
          <h4 className="text-[10px] font-semibold uppercase tracking-wider text-[#8b949e]">{name}</h4>
          {headerAction}
        </div>
      )}
      {list.shown.length === 0 ? (
        <p className="px-1 text-[11px] text-[#6e7681]">None</p>
      ) : (
        <ul className="px-1">
          {list.shown.map((issue) => (
            <ListedTicket
              key={issue.number}
              repoPath={repoPath}
              issue={issue}
              ready={ready}
              pipeline={pipeline}
              card={cardOf(issue.number)}
              reports={reports}
              dismissal={dismissal}
            />
          ))}
          {extraRows.map((row) => (
            <ListedTicket
              key={row.number}
              repoPath={repoPath}
              issue={{ number: row.number, title: row.title, blockedBy: [] }}
              ready={ready}
              pipeline={pipeline}
              card={row.card}
              reports={reports}
              dismissal={dismissal}
            />
          ))}
        </ul>
      )}
      {list.more > 0 && (
        <button
          type="button"
          title="The rest in Source control"
          onClick={() => pipeline.onMore()}
          className="ml-1 text-[11px] text-[#58a6ff] hover:underline"
        >
          {moreLabel(list.more, complete)}
        </button>
      )}
    </section>
  );
};

/** How long the polite status line ("Sent to <target>", "... dismissed", "... restored") stays, in ms. */
const STATUS_LINE_MS = 10_000;

/** One timer at a time: `start` replaces the one pending, and unmounting clears it. Both functions are stable. */
function useTimer(): { start: (run: () => void, ms: number) => void; clear: () => void } {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const start = useCallback(
    (run: () => void, ms: number) => {
      clear();
      timer.current = setTimeout(run, ms);
    },
    [clear],
  );
  useEffect(() => clear, [clear]);
  return useMemo(() => ({ start, clear }), [start, clear]);
}

/**
 * The polite line under a project's pipeline or a lane: where a sent action card sent, which card
 * was dismissed or restored. It outlives the card and clears after `STATUS_LINE_MS`.
 */
function useStatusLine(): { text: string; show: (text: string) => void } {
  const [text, setText] = useState("");
  const { start } = useTimer();
  const show = useCallback(
    (next: string) => {
      setText(next);
      start(() => setText(""), STATUS_LINE_MS);
    },
    [start],
  );
  return { text, show };
}

/** How long a card's gone line takes to fade once the operator moves on, in ms. */
const GONE_FADE_MS = 300;

/**
 * An action card's gone line (see `SendReports`), which outlives the card. Showing it moves focus to
 * it, since the card that held focus is gone; once focus leaves it, as the operator moves on, it
 * fades over `GONE_FADE_MS` and clears. A line whose own place went with the card, as when a lane's
 * terminal is closed or a project is collapsed, goes to `elsewhere` instead.
 */
export function useGoneLine(elsewhere?: (text: string) => void) {
  const [text, setText] = useState("");
  const [fading, setFading] = useState(false);
  /** Counts the lines shown, so each one asks for focus once it is drawn. */
  const [shown, setShown] = useState(0);
  const ref = useRef<HTMLParagraphElement>(null);
  const timer = useTimer();
  useEffect(() => {
    if (shown > 0) ref.current?.focus();
  }, [shown]);
  const show = useCallback(
    (next: string) => {
      if (!ref.current && elsewhere) {
        elsewhere(next);
        return;
      }
      timer.clear();
      setFading(false);
      setText(next);
      setShown((n) => n + 1);
    },
    [timer, elsewhere],
  );
  const fade = useCallback(() => {
    setFading(true);
    timer.start(() => {
      setText("");
      setFading(false);
    }, GONE_FADE_MS);
  }, [timer]);
  return { text, fading, show, fade, ref };
}

/** A card's gone line, an alert that holds focus until the operator moves on. */
export const GoneLine = ({ line }: { line: ReturnType<typeof useGoneLine> }) => (
  <p
    ref={line.ref}
    role="alert"
    tabIndex={-1}
    data-card-gone
    data-fading={line.fading ? "" : undefined}
    onBlur={() => {
      if (line.text) line.fade();
    }}
    className={`px-1 text-[11px] text-[#f85149] motion-safe:transition-opacity motion-safe:duration-300 ${line.fading ? "opacity-0" : ""}`}
  >
    {line.text}
  </p>
);

/** A lane's Review changes card with the ports it sends through. */
export interface LaneCardToDraw {
  card: ReviewCard;
  ports: CardPorts;
}

/** The terminal's Review changes card, or null when it has none or no card can be drawn without the ports it sends through. */
export const laneCardOf = (terminal: TerminalInfo, pipeline: ProjectsPipeline): LaneCardToDraw | null => {
  const ports = pipeline.cardPorts;
  const card = ports ? pipeline.laneCardOf?.(terminal) : null;
  return ports && card ? { card, ports } : null;
};

/** `dismissal`'s dismiss, which also says politely which card was dismissed through `announce`; absent when the pipeline can't dismiss. */
const announcedDismiss = (dismissal: RowDismissal | undefined, announce: (text: string) => void) => {
  const dismiss = dismissal?.dismiss;
  return dismiss
    ? (card: ActionCard) => {
        dismiss(card);
        announce(`${cardName(card)} dismissed`);
      }
    : undefined;
};

/**
 * Under a terminal's lane: its Review changes card, `drawn`, when it is open, its gone line, and the
 * polite line that says where the card sent or that it was dismissed; both lines outlive the card. A
 * gone line goes to `showPanelGone` once the lane is gone too. A card that does not start open is a
 * chip on the lane instead, and `opening` says whether the operator opened it. A card dismissed
 * under the lane, as `dismissal` holds, leaves "Dismissed. Undo" in its place, and Undo brings the
 * card back in full with focus on it.
 */
export const LaneCard = ({
  drawn,
  opening,
  dismissal,
  showPanelGone,
}: {
  drawn: LaneCardToDraw | null;
  opening: CardOpening;
  dismissal?: RowDismissal;
  showPanelGone: (text: string) => void;
}) => {
  const status = useStatusLine();
  const gone = useGoneLine(showPanelGone);
  const dismiss = announcedDismiss(dismissal, status.show);
  const lastDismissed = dismissal?.lastDismissed ?? null;
  return (
    <div className="ml-5 mr-1">
      {drawn && opening.open && (
        <ReviewCardView
          card={drawn.card}
          ports={drawn.ports}
          takeFocus={opening.openedFromChip}
          onDismiss={dismiss ? () => dismiss(drawn.card) : undefined}
          onSent={status.show}
          onGone={gone.show}
        />
      )}
      {lastDismissed && !drawn && <RowUndo card={lastDismissed} dismissal={dismissal} opening={opening} />}
      <GoneLine line={gone} />
      <p role="status" aria-live="polite" className="px-1 text-[11px] text-[#3fb950]">
        {status.text}
      </p>
    </div>
  );
};

/**
 * Ready to start and Blocked under a project's terminals, under a header with the project's Refresh
 * and, beside it, when a project that is not selected was last checked; each Ready to start row with
 * its action card or the Undo of the card dismissed there, a card's gone line after Ready to start,
 * the Merged today count, the "N dismissed" toggle with each of the project's dismissed cards and
 * Restore, and the polite line that says where a card sent or which card was dismissed or restored.
 * Restoring the last dismissed card moves focus to that line. A gone line goes to `showPanelGone`
 * once these lists are no longer drawn.
 */
export const PipelineSection = ({
  projectPath,
  projectName,
  pipeline,
  showPanelGone,
  projectHasActiveTerminal = false,
}: {
  projectPath: string;
  projectName?: string;
  pipeline: ProjectsPipeline;
  showPanelGone: (text: string) => void;
  /** Whether this project has the active terminal; a collapsed Ready to start flags it. */
  projectHasActiveTerminal?: boolean;
}) => {
  const status = useStatusLine();
  const gone = useGoneLine(showPanelGone);
  const dismissal = useRowDismissal(pipeline);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const { isCollapsed: isSectionCollapsed, toggle: toggleSection } = useSectionCollapsed(projectPath);
  const readyCollapsed = isSectionCollapsed("ready");
  const toggleReady = useCallback(
    () => toggleSection("ready"),
    [toggleSection]
  );
  const read = pipeline.listsOf(projectPath);
  if (!read) return null;
  const onRestore = pipeline.onRestore;
  const { lists, complete } = read;
  const refresh = pipeline.onRefresh;
  const checkedAt = pipeline.checkedAt?.(projectPath) ?? null;
  const readyId = `ready-section-${projectPath.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const cards = pipeline.cardsOf?.(projectPath) ?? [];
  const implementCards = cards.filter((card): card is ImplementCard => card.type === "implement");
  const ports = pipeline.cardPorts;
  const headerAction = (
    <div className="flex items-center gap-1">
      {checkedAt !== null && <span className="text-[10px] text-[#8b949e]">checked {formatShortClock(checkedAt)}</span>}
      {refresh && (
        <RefreshButton
          size="sm"
          label={projectName ? `Refresh tickets for ${projectName}` : "Refresh tickets"}
          refreshing={pipeline.isRefreshing?.(projectPath) ?? false}
          onClick={() => refresh(projectPath)}
        />
      )}
    </div>
  );
  const collapsedChildren = ports && implementCards.length > 0 ? (
    <ul className="px-1 space-y-1">
      {implementCards.map((card) => (
        <li key={card.cardId}>
          <ImplementCardView
            card={card}
            ports={ports}
            onSent={status.show}
            onGone={gone.show}
          />
        </li>
      ))}
    </ul>
  ) : undefined;
  return (
    <div data-pipeline className="mt-2 pt-1 border-t border-[#30363d]/40">
      <CollapsibleSection
        id={readyId}
        name="Ready to start"
        count={lists.ready.shown.length + lists.blocked.shown.length}
        collapsed={readyCollapsed}
        onToggle={toggleReady}
        headerAction={headerAction}
        hidesActive={projectHasActiveTerminal}
        activeHint="this project has the active terminal"
        collapsedChildren={collapsedChildren}
        children={() => (
        <>
        <ListSection
          name="Ready to start"
          hideHeader
          list={lists.ready}
          complete={complete}
          repoPath={projectPath}
          ready
          pipeline={pipeline}
          cards={pipeline.cardsOf?.(projectPath)}
          onSent={status.show}
          onGone={gone.show}
          dismissal={{ ...dismissal, dismiss: announcedDismiss(dismissal, status.show) }}
        />
        <GoneLine line={gone} />
        <ListSection name="Blocked" hideHeader list={lists.blocked} complete={complete} repoPath={projectPath} ready={false} pipeline={pipeline} />
        </>
        )}
      >
      </CollapsibleSection>
      {lists.mergedToday > 0 && <p className="mt-1 px-1 text-[11px] text-[#a371f7]">Merged today · {lists.mergedToday}</p>}
      {onRestore && (
        <DismissedList
          dismissed={pipeline.dismissedOf?.(projectPath) ?? []}
          onRestore={(card) => {
            onRestore(card);
            recordPlain(pipeline.cardPorts, card.key, card.cardId, "restored");
            status.show(`${cardName(card.key)} restored`);
          }}
          onEmptied={() => statusRef.current?.focus()}
        />
      )}
      <p ref={statusRef} tabIndex={-1} role="status" aria-live="polite" className="px-1 text-[11px] text-[#3fb950]">
        {status.text}
      </p>
    </div>
  );
};
