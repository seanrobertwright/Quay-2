import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { controlsView } from "./controlsView.ts";
import { exportView } from "./exportView.ts";
import { gateAnnouncement, gateView } from "./gateView.ts";
import { GroupChatBudget } from "./GroupChatBudget.tsx";
import { GroupChatControls, GroupChatInterject } from "./GroupChatControls.tsx";
import { GroupChatExport } from "./GroupChatExport.tsx";
import { GateSwitch, GroupChatGate, type GateShows } from "./GroupChatGate.tsx";
import type { TerminalHandoff } from "./handoffApi.ts";
import { HandedOffLine } from "./HandoffPicker.tsx";
import { GroupChatRoster } from "./GroupChatRoster.tsx";
import { cardId, GroupChatStream, type Toggled } from "./GroupChatStream.tsx";
import { codexSandboxLine } from "./codexSandboxLine.ts";
import { latestReply, streamCards } from "./phaseCards.ts";
import { isLive, roomName } from "./roomFolders.ts";
import { DeleteRoomRecord } from "./DeleteRoomRecord.tsx";
import { deleteRoomRecord } from "./groupChatApi.ts";
import { ROOM_RECORD_BUTTON } from "./roomRecordButton.ts";
import { spendView } from "./spendView.ts";
import type { Room } from "./roomTypes.ts";
import { turnsLine } from "./turnsLine.ts";

/**
 * What a Group chat tab shows of its room beyond the room itself: what the operator opened and
 * folded, where the stream was scrolled, which seat the roster rail inspects, and whether the gate or the stream shows. It lasts while the tab is open in this run of Quay
 * and is never saved.
 */
export interface TabView {
  toggled: Toggled;
  scrollTop: number | null;
  /** The seat whose record the roster rail shows in its place, or null for the roster. */
  inspected?: string | null;
  /** What the tab shows once the room has a gate: the gate, or the stream behind it. */
  gateShows?: GateShows;
}

const FRESH_VIEW: TabView = { toggled: new Map(), scrollTop: null, inspected: null };

/** How many of the room's turns are working and queued, while any are. */
const TurnsLine = ({ room }: { room: Room }) => {
  const line = turnsLine(room);
  return line && <p className="mx-auto mb-3 w-full max-w-3xl text-xs text-[#8b949e]">{line}</p>;
};

/** Which Windows sandbox mode the room's Codex seats run under, when it has any. */
const CodexSandboxLine = ({ room }: { room: Room }) => {
  const line = codexSandboxLine(room, navigator.userAgent);
  return line && <p className="mx-auto mb-3 w-full max-w-3xl text-xs text-[#8b949e]">{line}</p>;
};

interface GroupChatTabProps {
  room: Room;
  /** Each open tab's view, by room id, kept while the tab is open so a tab drawn again opens as it was left. */
  views?: Map<string, TabView>;
  /** Counts the times the room's item was picked: each new count takes the tab to its top, where the gate and the pause are. */
  reveal?: number;
  /** Opens Quay's view of a folder's working-tree changes, for a room paused by a tree change; absent when it can't. */
  onViewChange?: (folder: string) => void;
  /** Opens the New Group chat dialog filled in from this room, offered once the room has ended. */
  onNewFrom?: (room: Room) => void;
  /** What the workspace lends the tab to hand a plan to a terminal, and to focus that terminal; absent when it can't. */
  handoff?: TerminalHandoff;
  /** Told once the room's record was deleted, offered once the room has ended. */
  onDeleted?: (roomId: string) => void;
}

/**
 * A Group chat room's stage tab: the room's status, for a record New Group chat from this record and
 * Delete record, Pause or Resume and Stop, the Export menu, the
 * spend against the room budget with a control to change it, how many turns are working and queued,
 * which Windows sandbox mode its Codex seats run under, then the stream: one card per phase,
 * with a tile per seat in Proposals and Review and the draft in Synthesis, and the operator's
 * interjections between the cards. The interject box is under it. A new reply is announced without
 * moving focus. Beside the stream, the roster rail lists the seats, or the record of the seat the
 * operator picked. Once the room has a gate, the gate takes the place of the stream and the rail,
 * reaching it is announced, and a Plan and Transcript switch brings the stream back. At the gate,
 * Approve and start work opens the handoff picker; a Handed off room is a read-only record whose
 * Handed off to line focuses the terminal its plan went to.
 */
export const GroupChatTab = memo(({ room, views, reveal = 0, onViewChange, onNewFrom, onDeleted, handoff }: GroupChatTabProps) => {
  const gate = gateView(room);
  const controls = controlsView(room);
  const idBase = useId();
  // The view the tab keeps up to date as the operator folds and scrolls, held in `views` from the start
  const [view] = useState<TabView>(() => {
    const kept = views?.get(room.id) ?? { ...FRESH_VIEW };
    views?.set(room.id, kept);
    return kept;
  });
  const [shownAt] = useState(view.scrollTop);
  const [toggled, setToggled] = useState<Toggled>(view.toggled);
  const [inspected, setInspected] = useState<string | null>(view.inspected ?? null);
  const [gateShows, setGateShows] = useState<GateShows>(view.gateShows ?? "plan");
  const showsGate = gate !== null && gateShows === "plan";
  const scroller = useRef<HTMLDivElement>(null);
  const items = streamCards(room);

  useEffect(() => {
    view.toggled = toggled;
  }, [view, toggled]);

  useEffect(() => {
    view.inspected = inspected;
  }, [view, inspected]);

  useEffect(() => {
    view.gateShows = gateShows;
  }, [view, gateShows]);

  // Shown again, the tab opens where it was left; shown first, where the room is now
  const runningKey = items.find((item) => item.kind === "card" && item.running)?.key ?? null;
  const firstRunningKey = useRef(runningKey);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (shownAt !== null) element.scrollTop = shownAt;
    else if (firstRunningKey.current) document.getElementById(cardId(idBase, firstRunningKey.current))?.scrollIntoView?.({ block: "start" });
  }, [shownAt, idBase]);

  useLayoutEffect(() => {
    if (reveal === 0 || !scroller.current) return;
    scroller.current.scrollTop = 0;
    view.scrollTop = 0;
  }, [reveal, view]);

  // A tab drawn while its panel is hidden, as when its folder is selected again, can't be scrolled,
  // and a browser forgets a hidden panel's scroll position: each time the panel is shown again, the
  // stream goes back to where the operator left it
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let shown = element.clientHeight > 0;
    const observer = new ResizeObserver(() => {
      const now = element.clientHeight > 0;
      if (now && !shown && view.scrollTop !== null) element.scrollTop = view.scrollTop;
      shown = now;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [view]);

  const onScroll = () => {
    const element = scroller.current;
    // A hidden panel reports no scroll position worth keeping
    if (!element || element.clientHeight === 0) return;
    view.scrollTop = element.scrollTop;
  };
  const status = useRef<HTMLParagraphElement>(null);
  const focusStatus = useCallback(() => status.current?.focus(), []);
  const onToggle = useCallback((key: string, open: boolean) => setToggled((before) => new Map(before).set(key, open)), []);

  return (
    <div className="flex min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto p-4 select-text">
        <p ref={status} role="status" tabIndex={-1} className="mx-auto mb-2 w-full max-w-3xl text-xs text-[#8b949e] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff]">
          {gate ? `${gate.status} · ${gate.result}` : controls.status}
        </p>
        <HandedOffLine room={room} handoff={handoff} />
        {(onNewFrom || onDeleted) && !isLive(room) && (
          <div className="mx-auto mb-2 flex w-full max-w-3xl flex-wrap items-center gap-2">
            {onNewFrom && (
              <button
                type="button"
                onClick={() => onNewFrom(room)}
                className={ROOM_RECORD_BUTTON}
              >
                New Group chat from this record
              </button>
            )}
            {onDeleted && (
              <DeleteRoomRecord
                name={`the record of ${roomName(room)}`}
                onDelete={async () => {
                  await deleteRoomRecord(room.id);
                  onDeleted(room.id);
                }}
              />
            )}
          </div>
        )}
        <GroupChatControls roomId={room.id} view={controls} onViewChange={onViewChange && (() => onViewChange(room.folder))} onStopSent={focusStatus} />
        <GroupChatExport roomId={room.id} view={exportView(room)} />
        <GroupChatBudget roomId={room.id} view={spendView(room)} />
        <p aria-live="polite" className="sr-only">
          {latestReply(room) ?? ""}
        </p>
        <p data-gate-announcement="" aria-live="polite" className="sr-only">
          {gateAnnouncement(room)}
        </p>
        <TurnsLine room={room} />
        <CodexSandboxLine room={room} />
        {gate && <GateSwitch shows={gateShows} onShow={setGateShows} />}
        {showsGate ? <GroupChatGate room={room} view={gate} handoff={handoff} /> : <GroupChatStream items={items} toggled={toggled} onToggle={onToggle} idBase={idBase} />}
        <GroupChatInterject roomId={room.id} view={controls} />
      </div>
      {!showsGate && <GroupChatRoster room={room} inspected={inspected} onInspect={setInspected} />}
    </div>
  );
});
GroupChatTab.displayName = "GroupChatTab";
