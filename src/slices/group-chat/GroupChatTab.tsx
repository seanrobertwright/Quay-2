import { memo } from "react";
import type { Room } from "./roomTypes.ts";
import { streamRows, type StreamRow } from "./streamView.ts";
import { turnsLine } from "./turnsLine.ts";

/** A turn not yet in: still writing, or queued for a slot. */
const PENDING_STYLE = "border-dashed border-[#30363d] bg-transparent text-[#8b949e]";

const SPEAKER_STYLES: Record<StreamRow["kind"], string> = {
  problem: "border-[#30363d] bg-[#161b22]",
  prompt: "border-[#30363d] bg-[#161b22]",
  reply: "border-[#30363d] bg-[#0d1117]",
  failed: "border-[#f85149]/40 bg-[#f85149]/10",
  writing: PENDING_STYLE,
  queued: PENDING_STYLE,
};

/** How many of the room's turns are working and queued, while any are. */
const TurnsLine = ({ room }: { room: Room }) => {
  const line = turnsLine(room);
  return line && <p className="mx-auto mb-3 w-full max-w-3xl text-xs text-[#8b949e]">{line}</p>;
};

/** A Group chat room's stage tab: how many turns are working and queued, then the stream of what
 * Quay and each seat said, drawn as plain text. */
export const GroupChatTab = memo(({ room }: { room: Room }) => (
  <div className="flex min-h-0 flex-1 flex-col overflow-auto p-4 select-text">
    <TurnsLine room={room} />
    <ol aria-label="Group chat stream" className="mx-auto w-full max-w-3xl space-y-3">
      {streamRows(room).map((row) => (
        <li key={row.key} className={`rounded-md border p-3 ${SPEAKER_STYLES[row.kind]}`}>
          <p className="mb-1 text-xs text-[#8b949e]">
            <span className="font-semibold text-[#c9d1d9]">{row.speaker}</span> · {row.heading}
          </p>
          <p className={`whitespace-pre-wrap break-words text-xs ${row.kind === "failed" ? "text-[#ff7b72]" : "text-[#c9d1d9]"}`}>{row.text}</p>
          {row.note && <p className="mt-1 text-[11px] text-[#d29922]">{row.note}</p>}
        </li>
      ))}
    </ol>
  </div>
));
GroupChatTab.displayName = "GroupChatTab";
