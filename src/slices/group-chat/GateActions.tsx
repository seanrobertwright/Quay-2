import { useCallback, useEffect, useId, useRef, useState } from "react";
import { approveEdit } from "./handoffApi.ts";
import { anotherRound, choosePlan, discardRoom, savePlan, savePlanEdit, sendToReview, throwAwayPlanEdit } from "./groupChatApi.ts";
import type { GateAction, GateActions as Actions, GateChoice } from "./gateView.ts";

/** How long after the operator stops typing the plan edit is saved with the room. */
export const PLAN_EDIT_SAVE_MS = 1_000;

const BUTTON =
  "rounded border border-[#30363d] px-2 py-1 text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";
const DANGER =
  "rounded border border-[#f85149]/60 px-2 py-1 text-[#ff7b72] hover:bg-[#f85149]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";

/** The gate's action bar, pinned along the bottom of the tab while the plan above it scrolls. */
const PINNED = "sticky bottom-0 z-10 -mx-3 -mb-3 flex md:col-span-2 flex-col gap-2 border-t border-[#30363d] bg-[#161b22] px-3 py-2 text-xs";

/**
 * Runs the room commands of one part of the gate: one at a time, keeping only the latest one's
 * outcome while the part is drawn. The room manager reports the room as it changes.
 */
export function useGateCommand() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );
  const run = useCallback(async (command: () => Promise<unknown>, after?: () => void) => {
    const id = ++request.current;
    setBusy(true);
    setError(null);
    try {
      await command();
      if (id === request.current) after?.();
    } catch (e) {
      if (id === request.current) setError(String(e));
    } finally {
      if (id === request.current) setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

function Alert({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-[#ff7b72]">
      {error}
    </p>
  ) : null;
}

/** A gate action's button, with the reason beside it when it is off. */
function ActionButton({ label, action, busy, onClick }: { label: string; action: GateAction; busy?: boolean; onClick: () => void }) {
  const reasonId = useId();
  return (
    <span className="flex flex-wrap items-center gap-1">
      <button type="button" disabled={!action.enabled || busy} aria-describedby={action.reason ? reasonId : undefined} onClick={onClick} className={BUTTON}>
        {label}
      </button>
      {action.reason && (
        <span id={reasonId} className="text-[#8b949e]">
          {action.reason}
        </span>
      )}
    </span>
  );
}

/**
 * At a No-consensus gate: a row of cards, the leading draft and each competing option with the seats
 * that back it, one of which the operator picks for the actions to apply to. Each card is a radio
 * button whose label covers the card, so the whole card picks it and the arrow keys move between them.
 */
export function PlanPick({ roomId, choices }: { roomId: string; choices: GateChoice[] }) {
  const name = useId();
  const { busy, error, run } = useGateCommand();
  return (
    <div className="mb-3 text-xs">
      <div role="radiogroup" aria-label="Pick the plan the actions apply to" className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {choices.map((choice) => (
          <PickCard key={choice.key} name={name} choice={choice} busy={busy} onPick={() => void run(() => choosePlan(roomId, choice.choice))} />
        ))}
      </div>
      <Alert error={error} />
    </div>
  );
}

function PickCard({ name, choice, busy, onPick }: { name: string; choice: GateChoice; busy: boolean; onPick: () => void }) {
  const inputId = useId();
  const aboutId = useId();
  return (
    <div
      className={`relative flex flex-col gap-1 rounded-md border p-2 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[#58a6ff] ${
        choice.picked ? "border-[#58a6ff] bg-[#58a6ff]/10" : "border-[#30363d] hover:border-[#8b949e]"
      }`}
    >
      <span className="flex items-center gap-2">
        <input id={inputId} type="radio" name={name} checked={choice.picked} disabled={busy} aria-describedby={aboutId} onChange={onPick} className="outline-none" />
        <label htmlFor={inputId} className="font-semibold text-[#c9d1d9] after:absolute after:inset-0 after:content-['']">
          {choice.label}
        </label>
      </span>
      <span id={aboutId} className="flex flex-col gap-1">
        <span className="line-clamp-4 whitespace-pre-wrap break-words text-[#c9d1d9]">{choice.text}</span>
        <span className="text-[#8b949e]">{choice.backers}</span>
        {choice.picked && <span className="text-[#58a6ff]">Picked</span>}
      </span>
    </div>
  );
}

/**
 * The plan as a Markdown editor in the plan's place, with its own actions in the pinned bar in the
 * place of the gate's: Approve as edited, Send to Review and Cancel. The edit is saved with the room
 * about a second after typing stops, before it is sent, when Cancel closes the editor, and when the
 * tab closes; Cancel keeps it as an unfinished edit. Send to Review puts it straight into a Review;
 * Approve as edited makes it the plan, then opens the handoff picker. It is drawn inside the gate's
 * grid.
 */
export function PlanEditor({
  roomId,
  initial,
  actions,
  onClose,
  onApproved,
}: {
  roomId: string;
  initial: string;
  actions: Actions;
  onClose: () => void;
  onApproved?: () => void;
}) {
  const fieldId = useId();
  const [text, setText] = useState(initial);
  const { busy, error, run } = useGateCommand();
  // The text typed since the last save, and the timer that saves it
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const unsaved = pending.current;
    pending.current = null;
    if (unsaved !== null) await savePlanEdit(roomId, unsaved);
  }, [roomId]);

  // Closing the tab keeps what was typed: the timer is cleared and its save sent now
  useEffect(
    () => () => {
      void flush().catch(() => undefined);
    },
    [flush],
  );

  const onChange = (value: string) => {
    setText(value);
    pending.current = value;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => void run(flush), PLAN_EDIT_SAVE_MS);
  };

  return (
    <>
      <div className="flex min-w-0 flex-col gap-2 text-xs md:col-start-1 md:row-start-1">
        <label htmlFor={fieldId} className="text-[#8b949e]">
          Edit the plan in Markdown
        </label>
        <textarea
          id={fieldId}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          rows={18}
          className="w-full rounded border border-[#30363d] bg-[#0d1117] p-2 font-mono text-xs text-[#c9d1d9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
        />
      </div>
      <div data-gate-bar="" className={PINNED}>
        <div role="group" aria-label="Edit actions" className="flex flex-wrap items-center gap-2">
          <ActionButton
            label="Approve as edited"
            action={actions.approveEdited}
            busy={busy}
            onClick={() =>
              void run(
                async () => {
                  pending.current ??= text;
                  await flush();
                  await approveEdit(roomId);
                },
                () => {
                  onClose();
                  onApproved?.();
                },
              )
            }
          />
          <ActionButton
            label="Send to Review"
            action={actions.sendToReview}
            busy={busy}
            onClick={() =>
              void run(async () => {
                pending.current ??= text;
                await flush();
                await sendToReview(roomId);
              })
            }
          />
          <button type="button" disabled={busy} onClick={() => void run(flush, onClose)} className={BUTTON}>
            Cancel
          </button>
        </div>
        <Alert error={error} />
      </div>
    </>
  );
}

/**
 * The gate's action bar: Approve and start work, Edit (or Continue editing and Throw it away when an
 * unfinished edit is kept), Another round, Save plan and Discard. Save plan and Discard ask first.
 * Another round asks "What should change?"; its answer is not saved.
 */
export function GateActions({
  roomId,
  actions,
  planEdit,
  editing,
  onEdit,
  onSaved,
  onApprove,
}: {
  roomId: string;
  actions: Actions;
  planEdit: string | null;
  editing: boolean;
  onEdit: () => void;
  onSaved: (path: string) => void;
  /** Approve and start work: opens the handoff picker. */
  onApprove?: () => void;
}) {
  const answerId = useId();
  const [asking, setAsking] = useState<null | "anotherRound" | "savePlan" | "discard">(null);
  const [answer, setAnswer] = useState("");
  const { busy, error, run } = useGateCommand();

  return (
    <div data-gate-bar="" className={PINNED}>
      {planEdit !== null && !editing && (
        <div role="group" aria-label="Unfinished edit" className="flex flex-wrap items-center gap-2">
          <span className="text-[#c9d1d9]">You have an unfinished edit of the plan. The plan above is as it was.</span>
          <ActionButton label="Continue editing" action={actions.edit} onClick={onEdit} />
          <button type="button" disabled={busy} onClick={() => void run(() => throwAwayPlanEdit(roomId))} className={BUTTON}>
            Throw it away
          </button>
        </div>
      )}
      {/* Another round, Save plan and Discard ask in the bar itself, in the place of the actions */}
      <div role="group" aria-label="Gate actions" className="flex flex-wrap items-center gap-2">
        {asking === "anotherRound" && actions.anotherRound.enabled ? (
          <div className="flex w-full flex-col gap-1">
            <label htmlFor={answerId} className="text-[#c9d1d9]">
              What should change?
            </label>
            <textarea
              id={answerId}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              rows={3}
              className="w-full rounded border border-[#30363d] bg-[#0d1117] p-2 text-xs text-[#c9d1d9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy || answer.trim() === ""}
                onClick={() =>
                  void run(
                    () => anotherRound(roomId, answer),
                    () => {
                      setAnswer("");
                      setAsking(null);
                    },
                  )
                }
                className={BUTTON}
              >
                Start another round
              </button>
              <button type="button" onClick={() => setAsking(null)} className={BUTTON}>
                Cancel
              </button>
            </div>
          </div>
        ) : asking === "savePlan" && actions.savePlan.enabled ? (
          <div role="group" aria-label="Confirm save plan" className="flex flex-wrap items-center gap-2">
            <span className="text-[#c9d1d9]">Save the plan to a file? The room then ends as Plan saved. The transcript and the plan are kept.</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                let path: string | null = null;
                void run(
                  async () => {
                    path = (await savePlan(roomId))?.path ?? null;
                  },
                  () => {
                    setAsking(null);
                    if (path !== null) onSaved(path);
                  },
                );
              }}
              className={BUTTON}
            >
              Save plan…
            </button>
            <button type="button" onClick={() => setAsking(null)} className={BUTTON}>
              Cancel
            </button>
          </div>
        ) : asking === "discard" && actions.discard.enabled ? (
          <div role="group" aria-label="Confirm discard" className="flex flex-wrap items-center gap-2">
            <span className="text-[#c9d1d9]">Discard this room? It ends as Discarded. The transcript and the plan are kept.</span>
            <button type="button" disabled={busy} onClick={() => void run(() => discardRoom(roomId), () => setAsking(null))} className={DANGER}>
              Discard room
            </button>
            <button type="button" onClick={() => setAsking(null)} className={BUTTON}>
              Cancel
            </button>
          </div>
        ) : (
          <>
            <ActionButton label="Approve and start work" action={actions.approve} busy={busy} onClick={() => onApprove?.()} />
            {planEdit === null && !editing && <ActionButton label="Edit" action={actions.edit} onClick={onEdit} />}
            <ActionButton label="Another round" action={actions.anotherRound} busy={busy} onClick={() => setAsking("anotherRound")} />
            <ActionButton label="Save plan" action={actions.savePlan} busy={busy} onClick={() => setAsking("savePlan")} />
            <ActionButton label="Discard" action={actions.discard} busy={busy} onClick={() => setAsking("discard")} />
          </>
        )}
      </div>
      <Alert error={error} />
    </div>
  );
}
