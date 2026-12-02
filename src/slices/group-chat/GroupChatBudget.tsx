import { useEffect, useId, useRef, useState } from "react";
import { BUTTON, POPOVER, useRoomCommand } from "./GroupChatControls.tsx";
import { setBudget } from "./groupChatApi.ts";
import type { SpendMeter } from "./spendMeter.ts";
import { parseBudgetText, type SpendView } from "./spendView.ts";

/** The bar's colour at each level; the level is in the meter's words as well. */
const FILL: Record<SpendMeter["level"], string> = { under: "bg-[#3fb950]", near: "bg-[#d29922]", reached: "bg-[#f85149]", none: "" };
const BORDER: Record<SpendMeter["level"], string> = { under: "border-[#30363d]", near: "border-[#d29922]", reached: "border-[#f85149]", none: "border-[#30363d]" };

/** The meter's face: dollars against the budget, the bar, its level in words and the unpriced seats' tokens. */
function MeterFace({ meter }: { meter: SpendMeter }) {
  return (
    <>
      <span className="tabular-nums text-[#c9d1d9]">
        {meter.spent} <span className="text-[#8b949e]">{meter.budget}</span>
      </span>
      {meter.fillPercent !== null && (
        <span aria-hidden="true" className="h-1.5 w-16 overflow-hidden rounded bg-[#21262d]">
          <span className={`block h-full ${FILL[meter.level]}`} style={{ width: `${meter.fillPercent}%` }} />
        </span>
      )}
      {/* In a narrow tab the words fold away from sight, and are still read */}
      <span className="text-[#8b949e] @max-[36rem]:sr-only">{meter.levelText}</span>
      {meter.unpriced && <span className="text-[#8b949e] @max-[36rem]:sr-only">{meter.unpriced}</span>}
    </>
  );
}

/**
 * The control bar's spend meter: the priced seats' dollars against the room budget, with a bar
 * that is green, amber from 80% and red at 100%, its level in words, and the unpriced seats'
 * tokens. While the budget can change, pressing the meter opens a small editor to set or clear it;
 * Escape or pressing the meter again closes it. On a room record the meter is a reading only. The
 * budget pause's own actions are on its band.
 */
export function GroupChatBudget({ roomId, meter, view }: { roomId: string; meter: SpendMeter; view: SpendView }) {
  const editorId = useId();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [refused, setRefused] = useState<string | null>(null);
  const { busy, error, send } = useRoomCommand();
  const meterButton = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  const close = () => {
    setOpen(false);
    setRefused(null);
    meterButton.current?.focus();
  };
  const sendBudget = async (usd: number | null) => {
    if (await send(() => setBudget(roomId, usd))) {
      setText("");
      close();
    }
  };
  const submit = async () => {
    const parsed = parseBudgetText(text);
    if (!parsed.ok) {
      setRefused(parsed.reason);
      return;
    }
    setRefused(null);
    await sendBudget(parsed.usd);
  };
  const shown = refused ?? error;
  const face = `inline-flex flex-nowrap items-center gap-2 whitespace-nowrap rounded border px-2 py-1 ${BORDER[meter.level]}`;
  if (!view.canEdit) {
    return (
      <p data-bar-part="meter" className={face}>
        <MeterFace meter={meter} />
      </p>
    );
  }
  // The editor is a POPOVER: it opens from the bar's POPOVER_ANCHOR row
  return (
    <div>
      <button
        ref={meterButton}
        type="button"
        data-bar-part="meter"
        aria-label={meter.label}
        aria-expanded={open}
        aria-controls={editorId}
        onClick={() => (open ? close() : setOpen(true))}
        className={`${face} hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]`}
      >
        <MeterFace meter={meter} />
      </button>
      {/* Kept in the page while closed, so the meter's aria-controls always names it */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape anywhere in the open editor closes it */}
      <div
        id={editorId}
        hidden={!open}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          close();
        }}
        className={`${POPOVER} w-72 max-w-full rounded border border-[#30363d] bg-[#161b22] p-3 text-[#8b949e] shadow-lg`}
      >
        {open && (
          <>
            <p>{view.readout}</p>
            {view.unpriced && <p className="mt-1">{view.unpriced}</p>}
            <form
              className="mt-2 flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <label htmlFor={fieldId}>Room budget in dollars</label>
              <input
                ref={field}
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
                  void sendBudget(null);
                }}
                className={BUTTON}
              >
                Clear budget
              </button>
            </form>
            <p className="mt-2">Clearing it means No budget. Lowering it below {meter.spent} pauses the room at once.</p>
            {shown && (
              <p role="alert" className="mt-1 text-[#ff7b72]">
                {shown}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
