import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { GithubLink } from "../companion/TicketCellDetail.tsx";
import { repoKey } from "../github/repos.ts";
import { asOfText, cardKey, drawnFrom, type ActionCard, type DismissedCard, type ImplementCard, type ReviewCard, type ReviewCardTarget } from "./actionCards.ts";
import type { CardKey } from "./cardStore.ts";
import { cardPrompt } from "./cardPrompt.ts";
import { onOrigin } from "./newBranch.ts";
import { confirmSend, reviewSendTarget, sendCard, type CardPorts, type CardTarget, type SendOutcome, type TicketTarget } from "./sendCard.ts";
import { recordPlain } from "./cardRecord.ts";

/** How often the card's age is drawn again, in ms. */
const AGE_TICK_MS = 30_000;

const BUTTON = "shrink-0 h-6 px-1.5 rounded border text-[11px] disabled:opacity-50";
const PRIMARY = `${BUTTON} border-[#238636] bg-[#238636] text-white hover:bg-[#2ea043]`;
const SECONDARY = `${BUTTON} border-[#30363d] bg-[#21262d] text-[#c9d1d9] hover:bg-[#30363d]`;

/** The default branch of a card's project: being read, read, or not readable. */
type DefaultBranch = { state: "reading" } | { state: "read"; base: string } | { state: "failed" };

/**
 * The default branch of the card's project, read once per project. The backend falls back to
 * `master` when `origin/HEAD` names none, so a failed read is reported, not guessed.
 */
function useDefaultBranch(projectPath: string, read: CardPorts["defaultBranch"]): DefaultBranch {
  const [state, setState] = useState<{ projectPath: string; branch: DefaultBranch } | null>(null);
  useEffect(() => {
    let current = true;
    read(projectPath).then(
      (base) => {
        if (current) setState({ projectPath, branch: { state: "read", base } });
      },
      () => {
        if (current) setState({ projectPath, branch: { state: "failed" } });
      },
    );
    return () => {
      current = false;
    };
  }, [projectPath, read]);
  return state && state.projectPath === projectPath ? state.branch : { state: "reading" };
}

/**
 * The line under the Branch field: the base the branch is made from, and who fetches it, Quay for a
 * new worktree or the agent in an existing terminal; or why there is no base yet.
 */
function BaseLine({ branch, target }: { branch: DefaultBranch; target: CardTarget["kind"] }) {
  if (branch.state === "read") {
    return (
      <p data-card-base className="text-[10px] text-[#8b949e]">
        from <code>{onOrigin(branch.base)}</code>, {target === "new_worktree" ? "fetched just before sending" : "which the agent fetches before it starts"}
      </p>
    );
  }
  return (
    <p data-card-base className={`text-[10px] ${branch.state === "failed" ? "text-[#f85149]" : "text-[#8b949e]"}`}>
      {branch.state === "failed" ? "Couldn't read the default branch, so the card can't start" : "Reading the default branch"}
    </p>
  );
}

/** The time now, drawn again every `AGE_TICK_MS`. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * A card's age, "as of 3 min ago", drawn in the warning colour once the card model says its data is
 * stale, with a title that says why.
 */
function CardAge({ card, now }: { card: ActionCard; now: number }) {
  return (
    <span
      data-card-age
      data-stale={card.stale ? "" : undefined}
      title={card.stale ? "Read more than 10 minutes ago" : undefined}
      className={`shrink-0 text-[10px] ${card.stale ? "text-[#d29922]" : "text-[#8b949e]"}`}
    >
      {asOfText(card.readAt, now)}
    </span>
  );
}

/** What a card view reports once a send settles: where it sent, or why nothing was sent when its card is gone. */
export interface SendReports {
  /** Reports a sent card's "Sent to <target>", since the card goes once the link takes hold. */
  onSent: (text: string) => void;
  /** Reports the line a card that went leaves in its place: one that no longer qualifies at the re-read, or one that went while its send was checked. */
  onGone: (text: string) => void;
}

/** An outcome the card shows itself while it stands: a refusal or a change. */
type ShownOutcome = Exclude<SendOutcome, { kind: "sent" }>;

/**
 * Reports `outcome` through `reports` when it outlives the card: a send, a card that no longer
 * qualifies, or any other outcome once the card is not `drawn`, as when its terminal started working
 * while the send was checked. Returns the outcome the card shows itself instead, or null when it
 * reported it.
 */
function reportOutcome(outcome: SendOutcome, drawn: boolean, { onSent, onGone }: SendReports): ShownOutcome | null {
  if (outcome.kind === "sent") {
    onSent(`Sent to ${outcome.target}`);
    return null;
  }
  if (!drawn || (outcome.kind === "refused" && outcome.reason === "no_longer_qualifies")) {
    onGone(outcome.message);
    return null;
  }
  return outcome;
}

/** Whether the view is still drawn, for a send that settles after it may have gone. */
function useMounted(): RefObject<boolean> {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

/**
 * Focus moves the card asks for: `moveFocus(key)` focuses `refs[key]` once the render it was asked
 * in is drawn, so it can go to an element that render draws, such as Send when the confirm row opens.
 */
function useFocusMove<K extends string>(refs: Record<K, RefObject<HTMLElement | null>>): (key: K) => void {
  const [focus, setFocus] = useState<K | null>(null);
  useEffect(() => {
    if (focus === null) return;
    refs[focus].current?.focus();
    setFocus(null);
  }, [focus, refs]);
  return setFocus;
}

/**
 * The prompt a card sends: `built`, or the operator's edit of it. The edit lives only in this view:
 * a refused send keeps it, and a redraw of the card, a new `drawn`, or its going away drops it.
 * `toggle` opens or closes the editor, and calls `onEdited` when it closes it with the prompt changed
 * since it opened.
 */
function useEditablePrompt<P extends string | null>(built: P, drawn: string, onEdited: () => void) {
  const [editing, setEditing] = useState(false);
  /** The prompt when the editor last opened. */
  const [openedWith, setOpenedWith] = useState<string | null>(null);
  /** The prompt as the operator edited it, or null while it is the one the card builds. */
  const [edited, setEdited] = useState<string | null>(null);
  const [editedFor, setEditedFor] = useState(drawn);
  if (editedFor !== drawn) {
    setEditedFor(drawn);
    setEdited(null);
    setEditing(false);
  }
  // An edit exists only once there is a prompt to edit, so `prompt` is null only when `built` is.
  const prompt = (built === null ? null : (edited ?? built)) as P;
  const toggle = () => {
    setEditing(!editing);
    if (!editing) setOpenedWith(prompt);
    else if (prompt !== openedWith) onEdited();
  };
  return { prompt, editing, toggle, setEdited };
}

/** The card's prompt: a two-line preview, or while `editing` a labelled, resizable editor with "Sent as one line." under it. */
function PromptField({
  id,
  prompt,
  editing,
  editorRef,
  onEdit,
}: {
  id: string;
  prompt: string;
  editing: boolean;
  editorRef: RefObject<HTMLTextAreaElement | null>;
  onEdit: (text: string) => void;
}) {
  const noteId = `${id}-note`;
  if (!editing) {
    return (
      <p id={id} data-card-prompt title={prompt} className="mt-1 line-clamp-2 break-words text-[#8b949e]">
        {prompt}
      </p>
    );
  }
  return (
    <div className="mt-1">
      <label htmlFor={id} className="block text-[#8b949e]">
        Prompt
      </label>
      <textarea
        id={id}
        ref={editorRef}
        data-card-editor
        spellCheck={false}
        value={prompt}
        aria-describedby={noteId}
        onChange={(e) => onEdit(e.target.value)}
        className="block w-full min-h-[110px] resize-y px-1 py-0.5 rounded border border-[#30363d] bg-[#0d1117] text-[11px] leading-snug text-[#c9d1d9]"
      />
      <p id={noteId} className="text-[10px] text-[#8b949e]">
        Sent as one line.
      </p>
    </div>
  );
}

/** The Edit prompt toggle, which opens and closes the editor `controls` names. */
function EditPromptButton({ controls, editing, disabled, onToggle }: { controls: string; editing: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <button type="button" disabled={disabled} aria-expanded={editing} aria-controls={controls} onClick={onToggle} className={SECONDARY}>
      Edit prompt
    </button>
  );
}

/** The confirm row: what Send will do, then Send and Back. */
function ConfirmRow({
  children,
  sendRef,
  sending,
  onSend,
  onBack,
}: {
  children: ReactNode;
  sendRef: RefObject<HTMLButtonElement | null>;
  sending: boolean;
  onSend: () => void;
  onBack: () => void;
}) {
  return (
    <div data-card-confirm className="mt-1">
      {children}
      <div className="mt-1 flex gap-1">
        <button type="button" ref={sendRef} disabled={sending} onClick={onSend} className={PRIMARY}>
          Send
        </button>
        <button type="button" disabled={sending} onClick={onBack} className={SECONDARY}>
          Back
        </button>
      </div>
    </div>
  );
}

/** The card a chip stands for: its type, repository and number, so the same card read again, or redrawn at a new head, keeps its chip open. */
const chipKey = (card: Pick<ActionCard, "type" | "repo" | "number">) => `${card.type} ${repoKey(card.repo)}#${card.number}`;

/** Whether a card is drawn in full, and how its chip opens it. */
export interface CardOpening {
  /** Whether the card is drawn in full: the card model opened it, or the operator opened its chip. */
  open: boolean;
  /** Whether the operator opened the card's chip, so the card takes focus as it is drawn. */
  openedFromChip: boolean;
  /** Opens the card's chip. */
  openChip: () => void;
}

/**
 * Whether `card` is drawn in full: when the card model opened it, or once the operator opens its
 * chip, which then holds however the card model ranks it later, for as long as the row that holds
 * this hook is drawn. A card that goes, or another card on the same row, starts as the card model
 * ranks it again. While the row has no card but shows the Undo of the card `dismissed` names,
 * `openChip` opens that card, so Undo brings it back in full with focus on it.
 */
export function useCardOpening(card: ActionCard | null | undefined, dismissed?: CardKey | null): CardOpening {
  const key = card ? chipKey(card) : dismissed ? chipKey(dismissed) : null;
  /** The key of the card whose chip the operator opened, or null while none is. */
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  if (openedKey !== null && openedKey !== key) setOpenedKey(null);
  const openedFromChip = key !== null && openedKey === key;
  const openChip = useCallback(() => setOpenedKey(key), [key]);
  return { open: !!card && (card.open || openedFromChip), openedFromChip, openChip };
}

/** What a card's chip says, by its type. */
const CHIP_TEXT: Record<ActionCard["type"], string> = { review: "Review ready", implement: "Ready to run" };

/** What a card's heading names it, by its type. */
const CARD_NAME: Record<ActionCard["type"], string> = { review: "Review changes", implement: "Implement ticket" };

/** A card's name, its type and number: "Implement ticket #1097", "Review changes #574". */
export const cardName = (key: Pick<CardKey, "type" | "number">) => `${CARD_NAME[key.type]} #${key.number}`;

/** A card chip's colours, by its card's type; not the lane's needs-you chip. */
const CARD_CHIP_TONE: Record<ActionCard["type"], string> = {
  review: "border-[#58a6ff88] bg-[#1f6feb22] text-[#58a6ff] hover:bg-[#1f6feb44]",
  implement: "border-[#3fb95088] bg-[#2386361f] text-[#3fb950] hover:bg-[#23863644]",
};

/**
 * The one-line chip a card that does not start open leaves on its row: "Review ready" or "Ready to
 * run", a button that opens the card. It has no Dismiss.
 */
export function CardChip({ card, ports, onOpen }: { card: ActionCard; ports: Pick<CardPorts, "recordCardEvent">; onOpen: () => void }) {
  const text = CHIP_TEXT[card.type];
  return (
    <button
      type="button"
      data-card-chip={card.number}
      aria-label={`${text}: open ${CARD_NAME[card.type]} #${card.number}`}
      onClick={() => {
        recordPlain(ports, cardKey(card), card.cardId, "opened");
        onOpen();
      }}
      className={`shrink-0 px-1 rounded border text-[10px] whitespace-nowrap ${CARD_CHIP_TONE[card.type]}`}
    >
      {text}
    </button>
  );
}

/**
 * The line a dismissed card leaves on its row: "Dismissed." and Undo, which takes focus as it is
 * drawn, since the card that held it is gone.
 */
export function DismissedLine({ card, onUndo }: { card: DismissedCard; onUndo: () => void }) {
  const undoRef = useRef<HTMLButtonElement>(null);
  useTakeFocus(undoRef, true);
  return (
    <p data-card-dismissed className="mt-0.5 mb-1 px-1.5 text-[11px] text-[#8b949e]">
      Dismissed.{" "}
      <button type="button" ref={undoRef} aria-label={`Undo dismissing ${cardName(card.key)}`} onClick={onUndo} className="text-[#58a6ff] hover:underline">
        Undo
      </button>
    </p>
  );
}

/** A dismissed card's React key: its type, repository, number and, for Review, head. */
const dismissedKey = ({ key }: DismissedCard) => `${chipKey(key)}${key.type === "review" ? ` ${key.headSha}` : ""}`;

/**
 * A project's dismissed cards behind an "N dismissed" toggle, each with Restore; nothing without
 * dismissals. Restore moves focus to the toggle, or, when it restored the last one and the toggle
 * goes, calls `onEmptied` so the caller can place focus.
 */
export function DismissedList({ dismissed, onRestore, onEmptied }: { dismissed: readonly DismissedCard[]; onRestore: (card: DismissedCard) => void; onEmptied: () => void }) {
  const listId = `${useId()}-dismissed`;
  const [expanded, setExpanded] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  if (dismissed.length === 0) {
    if (expanded) setExpanded(false);
    return null;
  }
  return (
    <div data-card-dismissals className="mt-1 px-1 text-[11px]">
      <button
        type="button"
        ref={toggleRef}
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded(!expanded)}
        className="text-[#8b949e] hover:text-[#c9d1d9] hover:underline"
      >
        {dismissed.length} dismissed
      </button>
      <ul id={listId} hidden={!expanded}>
        {dismissed.map((card) => (
          <li key={dismissedKey(card)} className="flex items-center gap-1 min-w-0 py-0.5">
            <span className="shrink-0 text-[#c9d1d9]">{cardName(card.key)}</span>
            {card.title !== null && <span className="min-w-0 flex-1 truncate text-[#8b949e]"> {card.title}</span>}
            <button
              type="button"
              aria-label={`Restore ${cardName(card.key)}`}
              onClick={() => {
                onRestore(card);
                if (dismissed.length > 1) toggleRef.current?.focus();
                else onEmptied();
              }}
              className={`ml-auto ${SECONDARY}`}
            >
              Restore
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The Dismiss button of an open card. */
function DismissButton({ onDismiss }: { onDismiss: () => void }) {
  return (
    <button type="button" onClick={onDismiss} className={SECONDARY}>
      Dismiss
    </button>
  );
}

/** Moves focus to `ref` once it is drawn, when `take` is true then, as for a card the operator opened from its chip. */
function useTakeFocus(ref: RefObject<HTMLElement | null>, take: boolean | undefined) {
  useEffect(() => {
    if (take) ref.current?.focus();
  }, [ref, take]);
}

/**
 * An Implement ticket action card, drawn directly under its Ready to start row: its type and number
 * with its age, why it appeared, the Send to list, the Branch field, a two-line prompt preview,
 * Start in new worktree or Run in the chosen terminal, which opens the confirm row with Send and
 * Back, Edit prompt, which opens an editor in place of the preview, and Dismiss, through
 * `onDismiss`, when it is given. The Send to list offers the
 * new worktree first, then each terminal the card offers; the choice lives only in this view, and
 * falls back to the new worktree when the chosen terminal leaves the offer or a send is refused. A
 * terminal that leaves the offer while its confirm row is open also closes the row and moves focus
 * to the Send to list, so Send never goes to a target the operator did not confirm.
 * The edits live only in this view: a refused send keeps them, and a redraw of the card or its
 * going away drops them. A refused send shows one alert line and moves focus to the field to fix; a
 * sent one is reported through `onSent`, since the card goes once the link takes hold. A card that
 * no longer qualifies at the send's re-read is reported through `onGone`, since it goes with the
 * new read, and so is any send that stops after the card went; one whose data changed shows what changed in the alert line and moves focus back to the
 * button that opens the confirm row, so the operator confirms the redrawn card again. With
 * `takeFocus`, as when the operator opens its chip, the card takes focus as it is drawn.
 */
export function ImplementCardView({
  card,
  ports,
  takeFocus,
  onDismiss,
  ...reports
}: { card: ImplementCard; ports: CardPorts; takeFocus?: boolean; onDismiss?: () => void } & SendReports) {
  const ids = useId();
  const sectionRef = useRef<HTMLElement>(null);
  useTakeFocus(sectionRef, takeFocus);
  const headingId = `${ids}-heading`;
  const targetId = `${ids}-target`;
  const branchId = `${ids}-branch`;
  const promptId = `${ids}-prompt`;
  const now = useNow();
  const defaultBranch = useDefaultBranch(card.projectPath, ports.defaultBranch);
  const base = defaultBranch.state === "read" ? defaultBranch.base : null;
  const [branchText, setBranchText] = useState(card.branch);
  /** The Send to list's choice: an offered terminal's id, or null for the new worktree. */
  const [chosen, setChosen] = useState<string | null>(null);
  const offered = card.idleTerminals.find((t) => t.id === chosen) ?? null;
  const targetKind: CardTarget["kind"] = offered ? "idle_terminal" : "new_worktree";
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const runRef = useRef<HTMLButtonElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const branchRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef<HTMLSelectElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const mounted = useMounted();
  const moveFocus = useFocusMove({ send: sendRef, run: runRef, branch: branchRef, target: targetRef, editor: editorRef });
  // The confirm row was opened for the chosen terminal, so it closes with it: left open, its Send
  // would go to the new worktree, a target the operator never confirmed. A send in flight settles
  // the row itself.
  if (chosen !== null && !offered) {
    setChosen(null);
    if (confirming && !sending) {
      setConfirming(false);
      moveFocus("target");
    }
  }

  const branch = branchText.trim();
  const built = base === null ? null : cardPrompt(card, { branch, base }, targetKind);
  const { prompt, editing, toggle, setEdited } = useEditablePrompt(built, drawnFrom(card), () => recordPlain(ports, cardKey(card), card.cardId, "edited"));

  const send = async () => {
    if (base === null || prompt === null) return;
    setSending(true);
    const target: TicketTarget = offered
      ? { kind: "idle_terminal", terminalId: offered.id, name: offered.name, folder: offered.folder, branch, base }
      : { kind: "new_worktree", projectPath: card.projectPath, branch, base };
    const outcome = await sendCard(card, target, prompt, ports);
    const shown = reportOutcome(outcome, mounted.current, reports);
    if (!mounted.current) return;
    setSending(false);
    setConfirming(false);
    setRefusal(shown?.message ?? null);
    if (!shown) return;
    if (shown.kind === "changed") {
      moveFocus("run");
      return;
    }
    setChosen(null);
    moveFocus(shown.focus);
  };

  return (
    <section
      ref={sectionRef}
      tabIndex={takeFocus ? -1 : undefined}
      aria-labelledby={headingId}
      data-action-card={card.number}
      className="mt-0.5 mb-1 px-1.5 py-1 rounded border border-[#30363d] bg-[#161b22] text-[11px] text-[#c9d1d9]"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h5 id={headingId} className="font-semibold text-white">
          Implement ticket #{card.number}
        </h5>
        <CardAge card={card} now={now} />
      </div>
      <p data-card-why className="text-[#8b949e]">
        {card.why}
      </p>
      <div className="mt-1 flex items-center gap-1">
        <label htmlFor={targetId} className="shrink-0 text-[#8b949e]">
          Send to
        </label>
        <select
          id={targetId}
          ref={targetRef}
          value={offered?.id ?? ""}
          onChange={(e) => {
            setChosen(e.target.value || null);
            setConfirming(false);
          }}
          className="min-w-0 flex-1 h-6 rounded border border-[#30363d] bg-[#0d1117] text-[11px] text-[#c9d1d9]"
        >
          {/* Terminal ids are never empty, so the empty value can only mean the new worktree. */}
          <option value="">New worktree with Claude Code</option>
          {card.idleTerminals.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} in {t.folder}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-1 flex items-center gap-1">
        <label htmlFor={branchId} className="shrink-0 text-[#8b949e]">
          Branch
        </label>
        <input
          id={branchId}
          ref={branchRef}
          type="text"
          spellCheck={false}
          value={branchText}
          onChange={(e) => {
            setBranchText(e.target.value);
            setConfirming(false);
          }}
          className="min-w-0 flex-1 h-6 px-1 rounded border border-[#30363d] bg-[#0d1117] font-mono text-[11px] text-[#c9d1d9]"
        />
      </div>
      <BaseLine branch={defaultBranch} target={targetKind} />
      {prompt !== null && <PromptField id={promptId} prompt={prompt} editing={editing} editorRef={editorRef} onEdit={setEdited} />}
      <p role="alert" data-card-alert className="text-[#f85149]">
        {refusal}
      </p>
      {confirming && base !== null ? (
        <ConfirmRow
          sendRef={sendRef}
          sending={sending}
          onSend={() => void send()}
          onBack={() => {
            setConfirming(false);
            moveFocus("run");
          }}
        >
          {offered ? (
            <p>
              Checks that {offered.name} is still idle in {offered.folder} and holds no ticket or pull request, and that no branch or worktree
              uses <code>{branch}</code>, then types the prompt and links it to the ticket.
            </p>
          ) : (
            <p>
              Fetches <code>{onOrigin(base)}</code>, creates the branch <code>{branch}</code>, starts Claude Code with the prompt and links it
              to the ticket.
            </p>
          )}
        </ConfirmRow>
      ) : (
        <div className="mt-1 flex gap-1">
          <button
            type="button"
            ref={runRef}
            disabled={prompt === null || branch === ""}
            aria-describedby={prompt === null ? undefined : promptId}
            onClick={() => {
              setConfirming(true);
              confirmSend(card, targetKind, ports);
              moveFocus("send");
            }}
            className={PRIMARY}
          >
            {offered ? `Run in ${offered.name}` : "Start in new worktree"}
          </button>
          <EditPromptButton
            controls={promptId}
            editing={editing}
            disabled={prompt === null}
            onToggle={() => {
              toggle();
              if (!editing) moveFocus("editor");
            }}
          />
          {onDismiss && <DismissButton onDismiss={onDismiss} />}
        </div>
      )}
    </section>
  );
}

/** What a Review card draws for each of its targets: the Send to option, the run button and the confirm row's text. */
const REVIEW_TARGET_VIEW: Record<ReviewCardTarget["kind"], { option: (card: ReviewCard) => ReactNode; run: (card: ReviewCard) => string; confirm: (card: ReviewCard) => ReactNode }> = {
  lane_terminal: {
    option: ({ lane }) => `${lane.name} in ${lane.folder}`,
    run: ({ lane }) => `Run in ${lane.name}`,
    confirm: ({ lane, number }) => (
      <p>
        Checks that {lane.name} is still idle in {lane.folder} and holds #{lane.ticket.number} and PR #{lane.pullRequest.number}, types{" "}
        <code>/clear</code> then the prompt, and records PR #{number} at its head as reviewed.
      </p>
    ),
  },
  new_terminal_in_folder: {
    option: ({ lane }) => `New Claude Code terminal in ${lane.folder}`,
    run: () => "Start in new terminal",
    confirm: ({ lane, number }) => (
      <p>
        Checks that {lane.folder} is still there, starts Claude Code in it with the prompt, links it to #{lane.ticket.number} and PR #
        {lane.pullRequest.number}, and records PR #{number} at its head as reviewed.
      </p>
    ),
  },
};

/**
 * A Review changes action card, drawn directly under its lane: its type and number with its age,
 * why it appeared with a link to the pull request, the Send to list with the card's one target, a
 * two-line prompt preview, Run in the lane's terminal or Start in new terminal, which opens the
 * confirm row with Send and Back, Edit prompt, which opens an editor in place of the preview, and
 * Dismiss, through `onDismiss`, when it is given. The target is the lane's own terminal, or, when that terminal can't take the review, a new Claude
 * Code terminal in its folder, with a line that says why. A target that changes while the confirm
 * row is open closes the row and moves focus to the Send to list, so Send never goes to a target the
 * operator did not confirm. The edits live only in this view: a refused send keeps them, and a
 * redraw of the card, such as at a new head, or its going away drops them. A refused send shows one
 * alert line and moves focus to the Send to list; a sent one is reported through `onSent`, since the
 * card goes once the review is recorded. A card that no longer qualifies at the send's re-read is
 * reported through `onGone`, since it goes with the new read, and so is any send that stops after
 * the card went, as when its terminal started working; one whose pull request has a new head
 * shows that in the alert line and moves focus back to the button that opens the confirm row, so the
 * operator confirms the redrawn card again. With `takeFocus`, as when the operator opens its chip,
 * the card takes focus as it is drawn.
 */
export function ReviewCardView({
  card,
  ports,
  takeFocus,
  onDismiss,
  ...reports
}: { card: ReviewCard; ports: CardPorts; takeFocus?: boolean; onDismiss?: () => void } & SendReports) {
  const ids = useId();
  const sectionRef = useRef<HTMLElement>(null);
  useTakeFocus(sectionRef, takeFocus);
  const headingId = `${ids}-heading`;
  const targetId = `${ids}-target`;
  const becauseId = `${ids}-because`;
  const promptId = `${ids}-prompt`;
  const now = useNow();
  const view = REVIEW_TARGET_VIEW[card.target.kind];
  /** Why the review starts in a new terminal, or null when it goes to the lane's own. */
  const because = card.target.kind === "new_terminal_in_folder" ? card.target.because : null;
  const { prompt, editing, toggle, setEdited } = useEditablePrompt(cardPrompt(card), drawnFrom(card), () => recordPlain(ports, cardKey(card), card.cardId, "edited"));
  /** The target the confirm row was opened for, or null while it is closed. */
  const [confirming, setConfirming] = useState<ReviewCardTarget["kind"] | null>(null);
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const runRef = useRef<HTMLButtonElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const targetRef = useRef<HTMLSelectElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const mounted = useMounted();
  const moveFocus = useFocusMove({ send: sendRef, run: runRef, target: targetRef, editor: editorRef });
  // The confirm row was opened for the target the card had then; a send in flight settles the row itself.
  if (confirming !== null && confirming !== card.target.kind && !sending) {
    setConfirming(null);
    moveFocus("target");
  }

  const send = async (text: string) => {
    setSending(true);
    const outcome = await sendCard(card, reviewSendTarget(card), text, ports);
    const shown = reportOutcome(outcome, mounted.current, reports);
    if (!mounted.current) return;
    setSending(false);
    setConfirming(null);
    setRefusal(shown?.message ?? null);
    if (shown) moveFocus(shown.kind === "changed" ? "run" : "target");
  };

  return (
    <section
      ref={sectionRef}
      tabIndex={takeFocus ? -1 : undefined}
      aria-labelledby={headingId}
      data-action-card={card.number}
      data-card-type="review"
      className="mt-0.5 mb-1 px-1.5 py-1 rounded border border-[#30363d] bg-[#161b22] text-[11px] text-[#c9d1d9]"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h5 id={headingId} className="font-semibold text-white">
          Review changes #{card.number}
        </h5>
        <CardAge card={card} now={now} />
      </div>
      <p className="text-[#8b949e]">
        <span data-card-why>{card.why}</span>{" "}
        <GithubLink url={card.url}>Open PR #{card.number}</GithubLink>
      </p>
      <div className="mt-1 flex items-center gap-1">
        <label htmlFor={targetId} className="shrink-0 text-[#8b949e]">
          Send to
        </label>
        <select
          id={targetId}
          ref={targetRef}
          aria-describedby={because !== null ? becauseId : undefined}
          value={card.target.kind}
          onChange={() => setConfirming(null)}
          className="min-w-0 flex-1 h-6 rounded border border-[#30363d] bg-[#0d1117] text-[11px] text-[#c9d1d9]"
        >
          <option value={card.target.kind}>{view.option(card)}</option>
        </select>
      </div>
      {because !== null && (
        <p id={becauseId} data-card-because className="text-[10px] text-[#8b949e]">
          {because}
        </p>
      )}
      <PromptField id={promptId} prompt={prompt} editing={editing} editorRef={editorRef} onEdit={setEdited} />
      <p role="alert" data-card-alert className="text-[#f85149]">
        {refusal}
      </p>
      {confirming !== null ? (
        <ConfirmRow
          sendRef={sendRef}
          sending={sending}
          onSend={() => void send(prompt)}
          onBack={() => {
            setConfirming(null);
            moveFocus("run");
          }}
        >
          {REVIEW_TARGET_VIEW[confirming].confirm(card)}
        </ConfirmRow>
      ) : (
        <div className="mt-1 flex gap-1">
          <button
            type="button"
            ref={runRef}
            aria-describedby={promptId}
            onClick={() => {
              setConfirming(card.target.kind);
              confirmSend(card, card.target.kind, ports);
              moveFocus("send");
            }}
            className={PRIMARY}
          >
            {view.run(card)}
          </button>
          <EditPromptButton
            controls={promptId}
            editing={editing}
            disabled={false}
            onToggle={() => {
              toggle();
              if (!editing) moveFocus("editor");
            }}
          />
          {onDismiss && <DismissButton onDismiss={onDismiss} />}
        </div>
      )}
    </section>
  );
}
