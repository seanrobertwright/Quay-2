import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useDialogFocus, usePopupLayer } from "../overlay/useOverlay.ts";
import { ThinkingOrb } from "../thinking-orbs/ThinkingOrb.tsx";
import { rosterView, seatRecord, type RosterRow, type RosterState, type VerdictSquare } from "./rosterView.ts";
import type { Room } from "./roomTypes.ts";

/** The roster rail's width beside the stream, in pixels, and the folded roster panel's widest. */
export const RAIL_WIDTH_PX = 256;
/** The narrowest the stream's column may be beside the rail, in pixels. */
const STREAM_MIN_PX = 360;
/** Below this tab width, in pixels, the stream's column beside the rail would be narrower than `STREAM_MIN_PX`, so the rail folds behind the control bar's Roster toggle. */
export const FOLD_BELOW_PX = RAIL_WIDTH_PX + STREAM_MIN_PX;

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]";

/** A row's state, in words and colour both. */
const STATE_STYLES: Record<RosterState, string> = {
  working: "text-[#58a6ff]",
  queued: "text-[#8b949e]",
  held: "text-[#d29922]",
  satOut: "text-[#ff7b72]",
  done: "text-[#8b949e]",
  benched: "text-[#ff7b72]",
  stopped: "text-[#8b949e]",
  waiting: "text-[#8b949e]",
};

/** A verdict square's colour and the mark drawn in it, so the square never rests on colour alone. */
const SQUARE_STYLES: Record<VerdictSquare["verdict"], { mark: string; style: string }> = {
  agreed: { mark: "✓", style: "border-[#3fb950] bg-[#3fb950]/20 text-[#3fb950]" },
  objected: { mark: "✗", style: "border-[#ff7b72] bg-[#ff7b72]/20 text-[#ff7b72]" },
  satOut: { mark: "–", style: "border-dashed border-[#8b949e] text-[#8b949e]" },
};

interface RosterProps {
  room: Room;
  /** The seat whose record the rail shows, or null for the roster. */
  inspected: string | null;
  onInspect: (seatId: string | null) => void;
  /**
   * In a tab narrower than `FOLD_BELOW_PX`: the rail is folded into a panel over the stream's right
   * side with this element id, open or closed. Absent in a wider tab, where the rail is in place.
   */
  folded?: { panelId: string; open: boolean; onClose: () => void };
}

/**
 * The roster rail beside a Group chat room's stream: a row per seat and the Synthesizer with its
 * state, CLI, spend and verdict squares. Picking a row swaps the rail for that seat's record, which
 * is the whole of inspecting a seat: a seat has no terminal while it deliberates. Folded, in a
 * narrow tab, the same rail opens as a panel over the stream's right side, as wide as the rail or
 * the tab if that is narrower: focus moves into it, Tab stays in it, and Escape closes it and gives
 * focus back where it was, the Roster toggle.
 */
export function GroupChatRoster({ room, inspected, onInspect, folded }: RosterProps) {
  const headingId = useId();
  const panel = useRef<HTMLElement>(null);
  const panelOpen = folded?.open === true;
  const onClose = folded?.onClose;
  const closePanel = useCallback(() => onClose?.(), [onClose]);
  useDialogFocus(panelOpen, panel);
  usePopupLayer(panelOpen, closePanel, panel);
  const record = inspected === null ? null : seatRecord(room, inspected);
  // Where focus goes after the rail swaps: the record's way back, or the row it was opened from
  const [focusTo, setFocusTo] = useState<{ to: "back" } | { to: "row"; seatId: string } | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    if (focusTo === null) return;
    (focusTo.to === "back" ? back.current : rows.current.get(focusTo.seatId))?.focus();
    setFocusTo(null);
  }, [focusTo]);

  const open = (seatId: string) => {
    onInspect(seatId);
    setFocusTo({ to: "back" });
  };
  const close = () => {
    if (inspected !== null) setFocusTo({ to: "row", seatId: inspected });
    onInspect(null);
  };

  return (
    <aside
      ref={panel}
      id={folded?.panelId}
      aria-label="Roster"
      role={folded ? "dialog" : undefined}
      aria-modal={folded ? true : undefined}
      hidden={folded !== undefined && !folded.open}
      style={{ width: RAIL_WIDTH_PX }}
      className={`shrink-0 overflow-auto border-l border-[#30363d] bg-[#0d1117] p-3 text-xs select-text ${folded ? "absolute inset-y-0 right-0 z-10 max-w-full shadow-lg" : ""}`}
    >
      {record ? (
        <section aria-labelledby={headingId} className="space-y-2">
          <button ref={back} type="button" onClick={close} className={`rounded text-[#58a6ff] hover:underline ${FOCUS}`}>
            <span aria-hidden="true">← </span>All seats
          </button>
          <h3 id={headingId} className="flex flex-wrap items-center gap-2">
            <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: record.colour }} />
            <span className="font-semibold text-[#c9d1d9]">{record.name}</span>
            <span className="text-[#8b949e]">{record.cli}</span>
          </h3>
          <p className="text-[#8b949e]">{record.about}</p>
          {record.benchedNote && <p className="rounded border border-[#d29922]/40 bg-[#d29922]/10 px-2 py-1 text-[#d29922]">{record.benchedNote}</p>}
          {record.rows.length === 0 ? (
            <p className="text-[#8b949e]">No turn yet.</p>
          ) : (
            <table className="w-full border-collapse tabular-nums">
              <caption className="sr-only">{`${record.name}'s turns`}</caption>
              <thead>
                <tr className="text-left text-[10px] uppercase text-[#8b949e]">
                  <th scope="col" className="py-1 pr-1 font-normal">Phase</th>
                  <th scope="col" className="py-1 pr-1 font-normal">Result</th>
                  <th scope="col" className="py-1 pr-1 font-normal">Time</th>
                  <th scope="col" className="py-1 pr-1 font-normal">Tokens</th>
                  <th scope="col" className="py-1 font-normal">Dollars</th>
                </tr>
              </thead>
              <tbody>
                {record.rows.map((row) => (
                  <tr key={row.key} className="border-t border-[#30363d] align-top text-[#c9d1d9]">
                    <th scope="row" className="py-1 pr-1 text-left font-normal">{row.phase}</th>
                    <td className="py-1 pr-1 break-words">{row.result}</td>
                    <td className="py-1 pr-1">{row.time}</td>
                    <td className="py-1 pr-1">{row.tokens}</td>
                    <td className="py-1">{row.cost}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="font-semibold text-[#c9d1d9]">{record.totals}</p>
          <p className="text-[#8b949e]">
            A seat has no terminal while it deliberates: each turn is one headless run, so this is its whole record. Open a reply in the stream to read it.
          </p>
        </section>
      ) : (
        <Roster room={room} headingId={headingId} onOpen={open} rows={rows.current} />
      )}
    </aside>
  );
}

function Roster({ room, headingId, onOpen, rows }: { room: Room; headingId: string; onOpen: (seatId: string) => void; rows: Map<string, HTMLButtonElement> }) {
  const view = rosterView(room);
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-[#8b949e]">
        {view.heading}
      </h3>
      <ul className="space-y-1">
        {view.rows.map((row) => (
          <li key={row.key}>
            <RowButton
              row={row}
              onOpen={onOpen}
              buttonRef={(element) => {
                if (element) rows.set(row.seatId, element);
                else rows.delete(row.seatId);
              }}
            />
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[11px] text-[#8b949e]">
        Squares are verdicts, one per Review round: ✓ agreed, ✗ objected, – sat out. Pick a seat to see its turns and spend.
      </p>
    </section>
  );
}

function RowButton({ row, onOpen, buttonRef }: { row: RosterRow; onOpen: (seatId: string) => void; buttonRef: (element: HTMLButtonElement | null) => void }) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={() => onOpen(row.seatId)}
      className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-[#21262d] ${row.benched ? "opacity-60" : ""} ${FOCUS}`}
    >
      <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: row.colour }} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={`truncate font-semibold text-[#c9d1d9] ${row.benched ? "line-through" : ""}`}>{row.name}</span>
        <span className="truncate text-[11px] text-[#8b949e]">
          {row.cli} · {row.synthesizer ? `drafts, never votes · ${row.spend}` : row.spend}
        </span>
        <span className={`flex items-center gap-1 text-[11px] ${STATE_STYLES[row.state]}`}>
          {row.state === "working" && <ThinkingOrb design="weaving" size="small" />}
          {row.stateText}
        </span>
      </span>
      {row.squares.length > 0 && (
        <span className="flex shrink-0 gap-0.5">
          {row.squares.map((square) => (
            <span key={square.key} className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-sm border text-[9px] leading-none ${SQUARE_STYLES[square.verdict].style}`}>
              <span aria-hidden="true">{SQUARE_STYLES[square.verdict].mark}</span>
              <span className="sr-only">{square.text}</span>
            </span>
          ))}
        </span>
      )}
    </button>
  );
}
