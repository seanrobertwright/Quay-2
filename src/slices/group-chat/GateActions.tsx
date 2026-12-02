import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { approveEdit } from "./handoffApi.ts";
import { anotherRound, choosePlan, discardRoom, savePlan, savePlanEdit, sendToReview, throwAwayPlanEdit } from "./groupChatApi.ts";
import type { GateAction, GateActions as Actions, GateChoice } from "./gateView.ts";
import { GATE_BUTTON } from "./gateButton.ts";
import { sharedReason } from "./gateReasons.ts";
import { joinReservations, reservationsBody, splitReservations } from "./planReservations.ts";
import { useFocusRequest } from "./useFocusRequest.ts";

/** How long after the operator stops typing the plan edit is saved with the room. */
export const PLAN_EDIT_SAVE_MS = 1_000;

const DANGER =
  "rounded border border-[#f85149]/60 px-2 py-1 text-[#ff7b72] hover:bg-[#f85149]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";

/** The gate's action bar, pinned along the bottom of the gate under the part that scrolls. */
const PINNED = "flex flex-col gap-2 border-t border-[#30363d] bg-[#161b22] px-3 py-2 text-xs";

/** Draws an action bar into the gate's place for it, under the part that scrolls, once that place is drawn. */
const inBar = (content: ReactNode, bar: HTMLElement | null) => (bar ? createPortal(content, bar) : null);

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

/** A reason the bar says once for every action it keeps off, and the id of the line that says it. */
interface SaidOnce {
  id: string;
  reason: string;
}

/**
 * A gate action's button, with the reason beside it when it is off, or tied to the bar's line when
 * the bar says it once.
 */
function ActionButton({
  label,
  action,
  busy,
  onClick,
  buttonRef,
  saidOnce,
}: {
  label: string;
  action: GateAction;
  busy?: boolean;
  onClick: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
  saidOnce?: SaidOnce | null;
}) {
  const reasonId = useId();
  const shared = saidOnce && !action.enabled && action.reason === saidOnce.reason ? saidOnce : null;
  return (
    <span className="flex flex-wrap items-center gap-1">
      <button
        ref={buttonRef}
        type="button"
        disabled={!action.enabled || busy}
        aria-describedby={shared ? shared.id : action.reason ? reasonId : undefined}
        onClick={onClick}
        className={GATE_BUTTON}
      >
        {label}
      </button>
      {action.reason && !shared && (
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

/** What the plan editor says of the Reservations section beside it. */
export const QUAY_WRITES_RESERVATIONS = "Quay writes this section from the seats' own reasons.";
/** What it adds when the saved edit it opened had changed that section. */
export const RESERVATIONS_WRITTEN_AGAIN = "Your saved edit changed this section. It will be written again from the seats' reasons.";

/**
 * The plan as a Markdown editor in the plan's place, with its own actions in the pinned bar in the
 * place of the gate's: Approve as edited, Send to Review and Cancel. The editor opens with focus in
 * it, on the operator's unfinished edit when one is kept, otherwise on `plan`. It offers every
 * section but Reservations, which Quay writes from the seats' reasons: that section shows under the
 * editor as text, and every save puts the plan's own Reservations back after the operator's text.
 * The edit is saved with the room about a second after typing stops, before it is sent, when Cancel
 * closes the editor, and when the tab closes; Cancel keeps it as an unfinished edit. Send to Review
 * puts it straight into a Review, then calls `onLeftGate`; Approve as edited makes it the plan,
 * then opens the handoff picker. The editor is drawn inside the gate's grid, its actions in `bar`.
 */
export function PlanEditor({
  roomId,
  plan,
  planEdit,
  actions,
  onClose,
  onApproved,
  onLeftGate,
  bar,
}: {
  roomId: string;
  /** The plan the gate's actions apply to. */
  plan: string;
  /** The operator's unfinished edit kept with the room, or null. */
  planEdit: string | null;
  actions: Actions;
  /** Closes the editor: `cancelled` when Cancel closed it, so focus goes back to the control that opened it. */
  onClose: (cancelled: boolean) => void;
  onApproved?: () => void;
  /** Takes focus to the room's status line once Send to Review has taken the room on from its gate. */
  onLeftGate?: () => void;
  /** Where the gate draws its action bar, under the part that scrolls. */
  bar: HTMLElement | null;
}) {
  const fieldId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const quays = splitReservations(plan).reservations;
  // What the editor opened on, and whether the kept edit it opened had changed Quay's section
  const [opened] = useState(() => {
    const edit = planEdit === null ? null : splitReservations(planEdit);
    if (quays === null) return { text: planEdit ?? plan, rewritten: false };
    return { text: (edit ?? splitReservations(plan)).editable, rewritten: edit !== null && edit.reservations !== quays };
  });
  const [text, setText] = useState(opened.text);
  const { busy, error, run } = useGateCommand();

  useEffect(() => {
    field.current?.focus();
  }, []);
  // The text typed since the last save, and the timer that saves it
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const unsaved = pending.current;
    pending.current = null;
    if (unsaved !== null) await savePlanEdit(roomId, joinReservations(unsaved, quays));
  }, [roomId, quays]);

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
          ref={field}
          id={fieldId}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          rows={18}
          className="w-full rounded border border-[#30363d] bg-[#0d1117] p-2 font-mono text-xs text-[#c9d1d9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
        />
        {quays !== null && (
          <section aria-label="Reservations, written by Quay" className="space-y-1 rounded border border-[#30363d] p-2 text-[#c9d1d9]">
            <h3 className="text-sm font-semibold">Reservations</h3>
            <p className="text-[#8b949e]">
              {QUAY_WRITES_RESERVATIONS}
              {opened.rewritten && ` ${RESERVATIONS_WRITTEN_AGAIN}`}
            </p>
            <p className="whitespace-pre-wrap break-words">{reservationsBody(quays)}</p>
          </section>
        )}
      </div>
      {inBar(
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
                  onClose(false);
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
                // The room leaves its gate: focus goes where its status shows, even if the editor is gone by now
                onLeftGate?.();
              })
            }
          />
          <button type="button" disabled={busy} onClick={() => void run(flush, () => onClose(true))} className={GATE_BUTTON}>
            Cancel
          </button>
        </div>
        <Alert error={error} />
      </div>,
      bar,
      )}
    </>
  );
}

/** The confirmations the action bar opens in its own place. */
type Asking = "anotherRound" | "savePlan" | "discard";

/**
 * Where the action bar puts focus as it is drawn again: the control that opens the editor, after the
 * editor's Cancel, or Approve and start work, after the handoff picker's Back.
 */
export type BarFocus = "editOpener" | "approve";

/**
 * The gate's action bar: Approve and start work, Edit (or Continue editing and Throw it away when an
 * unfinished edit is kept), Another round, Save plan and Discard. Save plan and Discard ask first.
 * Another round asks "What should change?"; its answer is not saved, and once it is sent the bar
 * calls `onLeftGate`. A reason every off action shares is said once, after them and before
 * Discard, and each off action refers to it; actions off for different reasons each show their
 * own. A confirmation takes focus as it opens, and its Cancel gives it back to the action that
 * opened it. Drawn again after
 * Cancel closed the editor, the bar takes focus back to the control that opens the editor, Edit or
 * Continue editing, and follows it when the room's report of the kept edit swaps one for the other;
 * drawn again after the handoff picker's Back, it takes focus to Approve and start work. Either way
 * it moves focus only while focus has nowhere else to be. It draws into `bar`, under the part of the
 * gate that scrolls.
 */
export function GateActions({
  roomId,
  actions,
  planEdit,
  editing,
  onEdit,
  onSaved,
  onApprove,
  focusOnDraw = null,
  onLeftGate,
  bar,
}: {
  roomId: string;
  actions: Actions;
  planEdit: string | null;
  editing: boolean;
  onEdit: () => void;
  onSaved: (path: string) => void;
  /** Approve and start work: opens the handoff picker. */
  onApprove?: () => void;
  /** Where focus goes as the bar is drawn again, or null to leave it where it is. */
  focusOnDraw?: BarFocus | null;
  /** Takes focus to the room's status line once Another round has taken the room on from its gate. */
  onLeftGate?: () => void;
  /** Where the gate draws its action bar, under the part that scrolls. */
  bar: HTMLElement | null;
}) {
  const answerId = useId();
  const [asking, setAsking] = useState<Asking | null>(null);
  // A confirmation takes focus as it opens, and its Cancel gives focus back to the action that opened it
  const requestFocus = useFocusRequest();
  const openers = { anotherRound: useRef<HTMLButtonElement>(null), savePlan: useRef<HTMLButtonElement>(null), discard: useRef<HTMLButtonElement>(null) };
  const confirmations = { anotherRound: useRef<HTMLTextAreaElement>(null), savePlan: useRef<HTMLDivElement>(null), discard: useRef<HTMLDivElement>(null) };
  const ask = (which: Asking) => {
    setAsking(which);
    const confirmation = confirmations[which];
    requestFocus(() => confirmation.current);
  };
  const cancelAsk = () => {
    if (asking !== null) {
      const opener = openers[asking];
      requestFocus(() => opener.current);
    }
    setAsking(null);
  };
  const [answer, setAnswer] = useState("");
  const { busy, error, run } = useGateCommand();
  const editButton = useRef<HTMLButtonElement>(null);
  const continueButton = useRef<HTMLButtonElement>(null);
  const approveButton = useRef<HTMLButtonElement>(null);
  const hasEdit = planEdit !== null;
  // A reason every off action in the bar shares is said once, after them
  const reasonOnceId = useId();
  const showsEdit = planEdit === null && !editing;
  // Discard is never off while the room waits at the gate, so the reason said once comes before it
  const once = sharedReason([actions.approve, ...(showsEdit ? [actions.edit] : []), actions.anotherRound, actions.savePlan]);
  const saidOnce = once === null ? null : { id: reasonOnceId, reason: once };

  // Focus moves only while it has nowhere else to be: the control that held it (the editor's Cancel,
  // the picker's Back, or the button the kept edit swapped out) is gone
  useEffect(() => {
    if (focusOnDraw === null) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active.isConnected) return;
    const target = focusOnDraw === "approve" ? approveButton : hasEdit ? continueButton : editButton;
    target.current?.focus();
  }, [focusOnDraw, hasEdit, bar]);

  return inBar(
    <div data-gate-bar="" className={PINNED}>
      {planEdit !== null && !editing && (
        <div role="group" aria-label="Unfinished edit" className="flex flex-wrap items-center gap-2">
          <span className="text-[#c9d1d9]">You have an unfinished edit of the plan. The plan above is as it was.</span>
          <ActionButton label="Continue editing" action={actions.edit} onClick={onEdit} buttonRef={continueButton} />
          <button type="button" disabled={busy} onClick={() => void run(() => throwAwayPlanEdit(roomId))} className={GATE_BUTTON}>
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
              ref={confirmations.anotherRound}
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
                    async () => {
                      await anotherRound(roomId, answer);
                      // The room leaves its gate: focus goes where its status shows, even if the bar is gone by now
                      onLeftGate?.();
                    },
                    () => {
                      setAnswer("");
                      setAsking(null);
                    },
                  )
                }
                className={GATE_BUTTON}
              >
                Start another round
              </button>
              <button type="button" onClick={cancelAsk} className={GATE_BUTTON}>
                Cancel
              </button>
            </div>
          </div>
        ) : asking === "savePlan" && actions.savePlan.enabled ? (
          <div
            ref={confirmations.savePlan}
            role="group"
            tabIndex={-1}
            aria-label="Confirm save plan"
            className="flex flex-wrap items-center gap-2 outline-none focus-visible:ring-1 focus-visible:ring-(--quay-accent)"
          >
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
              className={GATE_BUTTON}
            >
              Save plan…
            </button>
            <button type="button" onClick={cancelAsk} className={GATE_BUTTON}>
              Cancel
            </button>
          </div>
        ) : asking === "discard" && actions.discard.enabled ? (
          <div
            ref={confirmations.discard}
            role="group"
            tabIndex={-1}
            aria-label="Confirm discard"
            className="flex flex-wrap items-center gap-2 outline-none focus-visible:ring-1 focus-visible:ring-(--quay-accent)"
          >
            <span className="text-[#c9d1d9]">Discard this room? It ends as Discarded. The transcript and the plan are kept.</span>
            <button type="button" disabled={busy} onClick={() => void run(() => discardRoom(roomId), () => setAsking(null))} className={DANGER}>
              Discard room
            </button>
            <button type="button" onClick={cancelAsk} className={GATE_BUTTON}>
              Cancel
            </button>
          </div>
        ) : (
          <>
            <ActionButton label="Approve and start work" action={actions.approve} busy={busy} onClick={() => onApprove?.()} buttonRef={approveButton} saidOnce={saidOnce} />
            {showsEdit && <ActionButton label="Edit" action={actions.edit} onClick={onEdit} buttonRef={editButton} saidOnce={saidOnce} />}
            <ActionButton label="Another round" action={actions.anotherRound} busy={busy} onClick={() => ask("anotherRound")} buttonRef={openers.anotherRound} saidOnce={saidOnce} />
            <ActionButton label="Save plan" action={actions.savePlan} busy={busy} onClick={() => ask("savePlan")} buttonRef={openers.savePlan} saidOnce={saidOnce} />
            {saidOnce && (
              <span id={saidOnce.id} className="text-[#8b949e]">
                {saidOnce.reason}
              </span>
            )}
            <ActionButton label="Discard" action={actions.discard} busy={busy} onClick={() => ask("discard")} buttonRef={openers.discard} />
          </>
        )}
      </div>
      <Alert error={error} />
    </div>,
    bar,
  );
}
