import type { RefObject } from "react";
import { progressChips, roundLine, type ChipState } from "./controlBarView.ts";
import type { ControlsView } from "./controlsView.ts";
import { exportView } from "./exportView.ts";
import { GroupChatBudget } from "./GroupChatBudget.tsx";
import { GroupChatControls, POPOVER_ANCHOR } from "./GroupChatControls.tsx";
import { GroupChatExport } from "./GroupChatExport.tsx";
import type { Room } from "./roomTypes.ts";
import { spendMeter } from "./spendMeter.ts";
import { spendView } from "./spendView.ts";
import { turnsLine } from "./turnsLine.ts";

const CHIP: Record<ChipState, string> = {
  done: "border-[#3fb950]/50 text-[#c9d1d9]",
  now: "border-[#58a6ff] text-[#f0f6fc] font-semibold",
  upcoming: "border-[#30363d] text-[#8b949e]",
  unused: "border-[#30363d] text-[#8b949e] line-through opacity-60",
  stopped: "border-[#f85149]/60 text-[#c9d1d9]",
};

interface ControlBarProps {
  room: Room;
  controls: ControlsView;
  /** What the status says: the controls' status, or the gate's status and result. */
  status: string;
  /** The status line, which Stop room hands focus to. */
  statusRef: RefObject<HTMLParagraphElement | null>;
  /** Counts the times a band's Stop was pressed, which opens Stop's confirmation here. */
  stopAsked: number;
  onStopSent: () => void;
  /** The Roster toggle, in a tab where the roster rail is folded: whether its panel is open, and the panel's element id. */
  roster?: { open: boolean; panelId: string; onToggle: () => void };
}

/**
 * The bar on top of a Group chat tab, left to right: the room's status, the progress chips, the
 * round against the cap, the pool line, the spend meter, the Export menu, Pause or Resume, and
 * Stop. The status is a live region, so a change of status or a pause is announced. It is two rows
 * at most from the narrowest tab the stage gives it up, so a narrow tab keeps room for the stream:
 * the room's state on the first, where in a narrow tab the status and the pool line shorten and the
 * chips fold from sight, and the controls on the second, where the meter's words fold from sight.
 * Where the tab has folded the roster rail, the state's row ends with the Roster toggle that opens it.
 * What folds or shortens is still read. Stop's confirmation takes a row of its own under the
 * controls, and the meter's editor and Export's menu open from the controls' right edge.
 */
export function GroupChatControlBar({ room, controls, status, statusRef, stopAsked, onStopSent, roster }: ControlBarProps) {
  const pool = turnsLine(room);
  return (
    <div data-control-bar="" className="@container mb-2 flex flex-col gap-y-1.5 border-b border-[#30363d] pb-2 text-xs">
      <div className="flex min-w-0 flex-nowrap items-center gap-x-3 overflow-hidden p-0.5">
        <p
          ref={statusRef}
          role="status"
          tabIndex={-1}
          data-bar-part="status"
          title={status}
          className="max-w-[60%] shrink-0 truncate rounded-full border border-[#30363d] px-2 py-0.5 font-semibold text-[#c9d1d9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]"
        >
          {status}
        </p>
        <ol data-bar-part="progress" aria-label="Room progress" className="flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden @max-[44rem]:sr-only">
          {progressChips(room).map((chip) => (
            <li key={chip.key} className={`rounded-full border px-2 py-0.5 whitespace-nowrap ${CHIP[chip.state]}`}>
              {chip.state === "done" && (
                <span aria-hidden="true" className="text-[#3fb950]">
                  ✓{" "}
                </span>
              )}
              {chip.label}
              <span className="sr-only">, {chip.stateText}</span>
            </li>
          ))}
        </ol>
        <span data-bar-part="round" className="shrink-0 whitespace-nowrap text-[#8b949e]">
          {roundLine(room)}
        </span>
        <span data-bar-part="pool" title={pool ?? "No turns running"} className="min-w-0 truncate text-[#8b949e]">
          {pool ?? "No turns running"}
        </span>
        {roster && (
          <button
            type="button"
            aria-expanded={roster.open}
            aria-controls={roster.panelId}
            onClick={roster.onToggle}
            className={`ml-auto shrink-0 whitespace-nowrap rounded border px-2 hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] ${roster.open ? "border-[#58a6ff] text-[#f0f6fc]" : "border-[#30363d] text-[#c9d1d9]"}`}
          >
            Roster
            <span aria-hidden="true" className="ml-1 text-[#8b949e]">
              {roster.open ? "▴" : "▾"}
            </span>
          </button>
        )}
      </div>
      {/* Its popovers open from its right edge, so they open inside the tab; Stop's confirmation takes a row of its own */}
      <div className={`${POPOVER_ANCHOR} flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1.5`}>
        <GroupChatBudget roomId={room.id} meter={spendMeter(room)} view={spendView(room)} />
        <GroupChatExport roomId={room.id} view={exportView(room)} />
        <GroupChatControls
          roomId={room.id}
          view={controls}
          pausedByYou={room.status === "paused" && room.pauseReason === "operator"}
          stopAsked={stopAsked}
          onStopSent={onStopSent}
        />
      </div>
    </div>
  );
}
