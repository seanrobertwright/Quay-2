import { memo } from "react";
import { controlsView } from "./controlsView.ts";
import { gateView } from "./gateView.ts";
import { GroupChatGate } from "./GroupChatGate.tsx";
import { GroupChatControls, GroupChatInterject } from "./GroupChatControls.tsx";
import type { Room } from "./roomTypes.ts";
import { streamRows, type StreamRow } from "./streamView.ts";
import { turnsLine } from "./turnsLine.ts";

/** A turn not yet in: still writing, or queued for a slot. */
const PENDING_STYLE = "border-dashed border-[#30363d] bg-transparent text-[#8b949e]";

const SPEAKER_STYLES: Record<StreamRow["kind"], string> = {
  problem: "border-[#30363d] bg-[#161b22]",
  prompt: "border-[#30363d] bg-[#161b22]",
  reply: "border-[#30363d] bg-[#0d1117]",
  draft: "border-[#58a6ff]/40 bg-[#0d1117]",
  deadlock: "border-[#58a6ff]/40 bg-[#0d1117]",
  interjection: "border-[#d29922]/40 bg-[#0d1117]",
  failed: "border-[#f85149]/40 bg-[#f85149]/10",
  writing: PENDING_STYLE,
  queued: PENDING_STYLE,
};

/** How many of the room's turns are working and queued, while any are. */
const TurnsLine = ({ room }: { room: Room }) => {
  const line = turnsLine(room);
  return line && <p className="mx-auto mb-3 w-full max-w-3xl text-xs text-[#8b949e]">{line}</p>;
};

/**
 * A Group chat room's stage tab: the room's status, Pause or Resume and Stop, how many turns are
 * working and queued, the gate once the room has reached it, then the stream of what Quay, each
 * seat and the operator said, drawn as plain text, and the interject box.
 */
export const GroupChatTab = memo(({ room }: { room: Room }) => {
  const gate = gateView(room);
  const controls = controlsView(room);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-4 select-text">
      <p role="status" className="mx-auto mb-2 w-full max-w-3xl text-xs text-[#8b949e]">
        {gate ? `${gate.status} · ${gate.result}` : controls.status}
      </p>
      <GroupChatControls roomId={room.id} view={controls} />
      <TurnsLine room={room} />
      {gate && <GroupChatGate roomId={room.id} view={gate} />}
      <ol aria-label="Group chat stream" className="mx-auto w-full max-w-3xl space-y-3">
        {streamRows(room).map((row) => (
          <li key={row.key} className={`rounded-md border p-3 ${SPEAKER_STYLES[row.kind]}`}>
            <p className="mb-1 text-xs text-[#8b949e]">
              <span className="font-semibold text-[#c9d1d9]">{row.speaker}</span> · {row.heading}
              {row.verdict && <span className="ml-1 font-semibold text-[#c9d1d9]">· {row.verdict}</span>}
            </p>
            <p className={`whitespace-pre-wrap break-words text-xs ${row.kind === "failed" ? "text-[#ff7b72]" : "text-[#c9d1d9]"}`}>{row.text}</p>
            {row.disagreements !== undefined && (
              <div className="mt-2 rounded border border-[#30363d] p-2">
                <p className="mb-1 text-[11px] text-[#8b949e]">Open disagreements</p>
                <p className="whitespace-pre-wrap break-words text-xs text-[#c9d1d9]">{row.disagreements || "None listed."}</p>
              </div>
            )}
            {row.note && <p className="mt-1 text-[11px] text-[#d29922]">{row.note}</p>}
          </li>
        ))}
      </ol>
      <GroupChatInterject roomId={room.id} view={controls} />
    </div>
  );
});
GroupChatTab.displayName = "GroupChatTab";
