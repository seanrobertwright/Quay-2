import { useEffect, useId, useRef, useState } from "react";
import { asOfText, type ImplementCard } from "./actionCards.ts";
import { cardPrompt } from "./cardPrompt.ts";
import { onOrigin } from "./newBranch.ts";
import { sendCard, type CardPorts } from "./sendCard.ts";

/** How often the card's age is drawn again, in ms. */
const AGE_TICK_MS = 30_000;

/** The default branch while `origin/HEAD` is unread or can't be read. */
const FALLBACK_BASE = "master";

const BUTTON = "shrink-0 h-6 px-1.5 rounded border text-[11px] disabled:opacity-50";
const PRIMARY = `${BUTTON} border-[#238636] bg-[#238636] text-white hover:bg-[#2ea043]`;
const SECONDARY = `${BUTTON} border-[#30363d] bg-[#21262d] text-[#c9d1d9] hover:bg-[#30363d]`;

/** The default branch of the card's project, read once per project; `FALLBACK_BASE` while unread or when the read fails. */
function useDefaultBranch(projectPath: string, read: CardPorts["defaultBranch"]): { base: string; known: boolean } {
  const [state, setState] = useState<{ projectPath: string; base: string } | null>(null);
  useEffect(() => {
    let current = true;
    read(projectPath)
      .catch(() => FALLBACK_BASE)
      .then((base) => {
        if (current) setState({ projectPath, base: base || FALLBACK_BASE });
      });
    return () => {
      current = false;
    };
  }, [projectPath, read]);
  return state && state.projectPath === projectPath ? { base: state.base, known: true } : { base: FALLBACK_BASE, known: false };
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
 * with its age, why it appeared, the Send to list, the Branch field, a two-line prompt preview and
 * Start in new worktree, which opens the confirm row with Send and Back. A refused send shows one
 * alert line and moves focus to the field to fix; a sent one is reported through `onSent`, since
 * the card goes once the link takes hold.
 */
export function ImplementCardView({ card, ports, onSent }: { card: ImplementCard; ports: CardPorts; onSent: (text: string) => void }) {
  const ids = useId();
  const headingId = `${ids}-heading`;
  const targetId = `${ids}-target`;
  const branchId = `${ids}-branch`;
  const promptId = `${ids}-prompt`;
  const now = useNow();
  const { base, known } = useDefaultBranch(card.projectPath, ports.defaultBranch);
  const [branchText, setBranchText] = useState(card.branch);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [focus, setFocus] = useState<"send" | "run" | "branch" | "target" | null>(null);
  const runRef = useRef<HTMLButtonElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  const branchRef = useRef<HTMLInputElement>(null);
  const targetRef = useRef<HTMLSelectElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Focus moves once the element it goes to is drawn: Send when the confirm row opens, Run on Back.
  useEffect(() => {
    if (focus === null) return;
    const target = { send: sendRef, run: runRef, branch: branchRef, target: targetRef }[focus].current;
    target?.focus();
    setFocus(null);
  }, [focus, confirming]);

  const branch = branchText.trim();
  const prompt = cardPrompt(card, { branch, base });

  const send = async () => {
    setSending(true);
    const outcome = await sendCard(card, { kind: "new_worktree", projectPath: card.projectPath, branch, base }, prompt, ports);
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
          defaultValue="new_worktree"
          className="min-w-0 flex-1 h-6 rounded border border-[#30363d] bg-[#0d1117] text-[11px] text-[#c9d1d9]"
        >
          <option value="new_worktree">New worktree with Claude Code</option>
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
      <p data-card-base className="text-[10px] text-[#8b949e]">
        from <code>{onOrigin(base)}</code>, fetched just before sending
      </p>
      <p id={promptId} data-card-prompt title={prompt} className="mt-1 line-clamp-2 break-words text-[#8b949e]">
        {prompt}
      </p>
      <p role="alert" data-card-alert className="text-[#f85149]">
        {refusal}
      </p>
      {confirming ? (
        <div data-card-confirm className="mt-1">
          <p>
            Fetches <code>{onOrigin(base)}</code>, creates the branch <code>{branch}</code>, starts Claude Code with the prompt and links it
            to the ticket.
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
            disabled={!known || branch === ""}
            aria-describedby={promptId}
            onClick={() => {
              setConfirming(true);
              setFocus("send");
            }}
            className={PRIMARY}
          >
            Start in new worktree
          </button>
        </div>
      )}
    </section>
  );
}
