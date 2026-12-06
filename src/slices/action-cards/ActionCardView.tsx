import { useEffect, useId, useRef, useState } from "react";
import { GithubLink } from "../companion/TicketCellDetail.tsx";
import { asOfText, drawnFrom, type ImplementCard, type ReviewCard } from "./actionCards.ts";
import { cardPrompt } from "./cardPrompt.ts";
import { onOrigin } from "./newBranch.ts";
import { sendCard, type CardPorts, type CardTarget, type TicketTarget } from "./sendCard.ts";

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
 * An Implement ticket action card, drawn directly under its Ready to start row: its type and number
 * with its age, why it appeared, the Send to list, the Branch field, a two-line prompt preview,
 * Start in new worktree or Run in the chosen terminal, which opens the confirm row with Send and
 * Back, and Edit prompt, which opens an editor in place of the preview. The Send to list offers the
 * new worktree first, then each terminal the card offers; the choice lives only in this view, and
 * falls back to the new worktree when the chosen terminal leaves the offer or a send is refused.
 * The edits live only in this view: a refused send keeps them, and a redraw of the card or its
 * going away drops them. A refused send shows one alert line and moves focus to the field to fix; a
 * sent one is reported through `onSent`, since the card goes once the link takes hold.
 */
export function ImplementCardView({ card, ports, onSent }: { card: ImplementCard; ports: CardPorts; onSent: (text: string) => void }) {
  const ids = useId();
  const headingId = `${ids}-heading`;
  const targetId = `${ids}-target`;
  const branchId = `${ids}-branch`;
  const promptId = `${ids}-prompt`;
  const promptNoteId = `${ids}-prompt-note`;
  const now = useNow();
  const defaultBranch = useDefaultBranch(card.projectPath, ports.defaultBranch);
  const base = defaultBranch.state === "read" ? defaultBranch.base : null;
  const [branchText, setBranchText] = useState(card.branch);
  /** The Send to list's choice: an offered terminal's id, or null for the new worktree. */
  const [chosen, setChosen] = useState<string | null>(null);
  const offered = card.idleTerminals.find((t) => t.id === chosen) ?? null;
  if (chosen !== null && !offered) setChosen(null);
  const targetKind: CardTarget["kind"] = offered ? "idle_terminal" : "new_worktree";
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  /** The prompt as the operator edited it, or null while it is the one the card builds. */
  const [edited, setEdited] = useState<string | null>(null);
  const drawn = drawnFrom(card);
  const [editedFor, setEditedFor] = useState(drawn);
  if (editedFor !== drawn) {
    setEditedFor(drawn);
    setEdited(null);
    setEditing(false);
  }
  const [focus, setFocus] = useState<"send" | "run" | "branch" | "target" | "editor" | null>(null);
  const runRef = useRef<HTMLButtonElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const branchRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef<HTMLSelectElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Focus moves once the element it goes to is drawn: Send when the confirm row opens, Run on Back,
  // the editor when Edit prompt opens it.
  useEffect(() => {
    if (focus === null) return;
    const target = { send: sendRef, run: runRef, branch: branchRef, target: targetRef, editor: editorRef }[focus].current;
    target?.focus();
    setFocus(null);
  }, [focus, confirming, editing]);

  const branch = branchText.trim();
  const built = base === null ? null : cardPrompt(card, { branch, base }, targetKind);
  const prompt = built === null ? null : (edited ?? built);

  const send = async () => {
    if (base === null || prompt === null) return;
    setSending(true);
    const target: TicketTarget = offered
      ? { kind: "idle_terminal", terminalId: offered.id, name: offered.name, folder: offered.folder, branch, base }
      : { kind: "new_worktree", projectPath: card.projectPath, branch, base };
    const outcome = await sendCard(card, target, prompt, ports);
    if (!mounted.current) {
      if (outcome.kind === "sent") onSent(`Sent to ${outcome.target}`);
      return;
    }
    setSending(false);
    setConfirming(false);
    if (outcome.kind === "sent") {
      setRefusal(null);
      onSent(`Sent to ${outcome.target}`);
      return;
    }
    setRefusal(outcome.message);
    setChosen(null);
    setFocus(outcome.focus);
  };

  return (
    <section
      aria-labelledby={headingId}
      data-action-card={card.number}
      className="mt-0.5 mb-1 px-1.5 py-1 rounded border border-[#30363d] bg-[#161b22] text-[11px] text-[#c9d1d9]"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h5 id={headingId} className="font-semibold text-white">
          Implement ticket #{card.number}
        </h5>
        <span data-card-age className="shrink-0 text-[10px] text-[#8b949e]">
          {asOfText(card.readAt, now)}
        </span>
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
      {prompt !== null &&
        (editing ? (
          <div className="mt-1">
            <label htmlFor={promptId} className="block text-[#8b949e]">
              Prompt
            </label>
            <textarea
              id={promptId}
              ref={editorRef}
              data-card-editor
              spellCheck={false}
              value={prompt}
              aria-describedby={promptNoteId}
              onChange={(e) => setEdited(e.target.value)}
              className="block w-full min-h-[110px] resize-y px-1 py-0.5 rounded border border-[#30363d] bg-[#0d1117] text-[11px] leading-snug text-[#c9d1d9]"
            />
            <p id={promptNoteId} className="text-[10px] text-[#8b949e]">
              Sent as one line.
            </p>
          </div>
        ) : (
          <p id={promptId} data-card-prompt title={prompt} className="mt-1 line-clamp-2 break-words text-[#8b949e]">
            {prompt}
          </p>
        ))}
      <p role="alert" data-card-alert className="text-[#f85149]">
        {refusal}
      </p>
      {confirming && base !== null ? (
        <div data-card-confirm className="mt-1">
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
          <div className="mt-1 flex gap-1">
            <button type="button" ref={sendRef} disabled={sending} onClick={() => void send()} className={PRIMARY}>
              Send
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => {
                setConfirming(false);
                setFocus("run");
              }}
              className={SECONDARY}
            >
              Back
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-1 flex gap-1">
          <button
            type="button"
            ref={runRef}
            disabled={prompt === null || branch === ""}
            aria-describedby={prompt === null ? undefined : promptId}
            onClick={() => {
              setConfirming(true);
              setFocus("send");
            }}
            className={PRIMARY}
          >
            {offered ? `Run in ${offered.name}` : "Start in new worktree"}
          </button>
          <button
            type="button"
            disabled={prompt === null}
            aria-expanded={editing}
            aria-controls={promptId}
            onClick={() => {
              setEditing(!editing);
              if (!editing) setFocus("editor");
            }}
            className={SECONDARY}
          >
            Edit prompt
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * A Review changes action card, drawn directly under its lane: its type and number with its age,
 * why it appeared with a link to the pull request, the Send to list with the lane's own terminal,
 * the prompt, and Run in the terminal, which opens the confirm row with Send and Back. When the
 * lane's terminal can't take the review the list has no terminal, the card says why, and Run is
 * disabled. A refused send shows one alert line and moves focus to the Send to list; a sent one is
 * reported through `onSent`, since the card goes once the review is recorded.
 */
export function ReviewCardView({ card, ports, onSent }: { card: ReviewCard; ports: CardPorts; onSent: (text: string) => void }) {
  const ids = useId();
  const headingId = `${ids}-heading`;
  const targetId = `${ids}-target`;
  const noTargetId = `${ids}-no-target`;
  const promptId = `${ids}-prompt`;
  const now = useNow();
  const { lane } = card;
  const prompt = cardPrompt(card);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [focus, setFocus] = useState<"send" | "run" | "target" | null>(null);
  const runRef = useRef<HTMLButtonElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const targetRef = useRef<HTMLSelectElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A card whose terminal can no longer take the review has nothing to confirm.
  if (confirming && card.noTarget !== null) setConfirming(false);

  // Focus moves once the element it goes to is drawn: Send when the confirm row opens, Run on Back.
  useEffect(() => {
    if (focus === null) return;
    ({ send: sendRef, run: runRef, target: targetRef })[focus].current?.focus();
    setFocus(null);
  }, [focus, confirming]);

  const send = async () => {
    setSending(true);
    const outcome = await sendCard(card, { kind: "lane_terminal", terminalId: lane.id, name: lane.name, folder: lane.folder }, prompt, ports);
    if (!mounted.current) {
      if (outcome.kind === "sent") onSent(`Sent to ${outcome.target}`);
      return;
    }
    setSending(false);
    setConfirming(false);
    if (outcome.kind === "sent") {
      setRefusal(null);
      onSent(`Sent to ${outcome.target}`);
      return;
    }
    setRefusal(outcome.message);
    setFocus("target");
  };

  return (
    <section
      aria-labelledby={headingId}
      data-action-card={card.number}
      data-card-type="review"
      className="mt-0.5 mb-1 px-1.5 py-1 rounded border border-[#30363d] bg-[#161b22] text-[11px] text-[#c9d1d9]"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h5 id={headingId} className="font-semibold text-white">
          Review changes #{card.number}
        </h5>
        <span data-card-age className="shrink-0 text-[10px] text-[#8b949e]">
          {asOfText(card.readAt, now)}
        </span>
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
          disabled={card.noTarget !== null}
          aria-describedby={card.noTarget === null ? undefined : noTargetId}
          value={card.noTarget === null ? lane.id : ""}
          onChange={() => setConfirming(false)}
          className="min-w-0 flex-1 h-6 rounded border border-[#30363d] bg-[#0d1117] text-[11px] text-[#c9d1d9] disabled:opacity-50"
        >
          {card.noTarget === null ? (
            <option value={lane.id}>
              {lane.name} in {lane.folder}
            </option>
          ) : (
            <option value="">No terminal yet</option>
          )}
        </select>
      </div>
      {card.noTarget !== null && (
        <p id={noTargetId} data-card-no-target className="text-[10px] text-[#8b949e]">
          {card.noTarget}
        </p>
      )}
      <p id={promptId} data-card-prompt title={prompt} className="mt-1 line-clamp-2 break-words font-mono text-[#8b949e]">
        {prompt}
      </p>
      <p role="alert" data-card-alert className="text-[#f85149]">
        {refusal}
      </p>
      {confirming ? (
        <div data-card-confirm className="mt-1">
          <p>
            Checks that {lane.name} is still idle in {lane.folder} and holds #{lane.ticket.number} and PR #{lane.pullRequest.number}, types{" "}
            <code>/clear</code> then the prompt, and records PR #{card.number} at its head as reviewed.
          </p>
          <div className="mt-1 flex gap-1">
            <button type="button" ref={sendRef} disabled={sending} onClick={() => void send()} className={PRIMARY}>
              Send
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => {
                setConfirming(false);
                setFocus("run");
              }}
              className={SECONDARY}
            >
              Back
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-1 flex gap-1">
          <button
            type="button"
            ref={runRef}
            disabled={card.noTarget !== null}
            aria-describedby={card.noTarget === null ? promptId : noTargetId}
            onClick={() => {
              setConfirming(true);
              setFocus("send");
            }}
            className={PRIMARY}
          >
            Run in {lane.name}
          </button>
        </div>
      )}
    </section>
  );
}
