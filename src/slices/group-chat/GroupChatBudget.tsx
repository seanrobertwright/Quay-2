import { useId, useState } from "react";
import { BUTTON, useRoomCommand } from "./GroupChatControls.tsx";
import { goToGateNow, raiseBudget, setBudget } from "./groupChatApi.ts";
import { parseBudgetText, type SpendView } from "./spendView.ts";

/**
 * The room's spend against its budget, in plain words, and a control to set or clear the budget.
 * While the room is paused at its budget it also offers Raise the budget by 50% and Go to the gate
 * now; Stop is with the room's other controls. The room manager decides what each does.
 */
export function GroupChatBudget({ roomId, view }: { roomId: string; view: SpendView }) {
  const fieldId = useId();
  const [text, setText] = useState("");
  const [refused, setRefused] = useState<string | null>(null);
  const { busy, error, send } = useRoomCommand();
  const submit = async () => {
    const parsed = parseBudgetText(text);
    if (!parsed.ok) {
      setRefused(parsed.reason);
      return;
    }
    setRefused(null);
    if (await send(() => setBudget(roomId, parsed.usd))) setText("");
  };
  const shown = refused ?? error;
  return (
    <div className="mx-auto mb-2 w-full max-w-3xl text-xs text-[#8b949e]">
      <p>{view.readout}</p>
      {view.unpriced && <p>{view.unpriced}</p>}
      {view.budgetPaused && (
        <div role="group" aria-label="Budget reached" className="mt-1 flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} onClick={() => void send(() => raiseBudget(roomId))} className={BUTTON}>
            Raise the budget by 50%
          </button>
          <button type="button" disabled={busy} onClick={() => void send(() => goToGateNow(roomId))} className={BUTTON}>
            Go to the gate now
          </button>
        </div>
      )}
      {view.canEdit && (
        <form
          className="mt-1 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label htmlFor={fieldId}>Room budget in dollars</label>
          <input
            id={fieldId}
            type="text"
            inputMode="decimal"
            value={text}
            onChange={(event) => setText(event.target.value)}
            className="w-24 rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 text-[#c9d1d9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
          />
          <button type="submit" disabled={busy} className={BUTTON}>
            Set budget
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setRefused(null);
              void send(() => setBudget(roomId, null));
            }}
            className={BUTTON}
          >
            Clear budget
          </button>
        </form>
      )}
      {shown && (
        <p role="alert" className="mt-1 text-[#ff7b72]">
          {shown}
        </p>
      )}
    </div>
  );
}
