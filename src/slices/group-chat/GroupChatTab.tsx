import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { HistoryButton } from "../conversation-history/ConversationHistory.tsx";
import { controlsView } from "./controlsView.ts";
import { gateAnnouncement, gateView } from "./gateView.ts";
import { GroupChatBand } from "./GroupChatBand.tsx";
import { GroupChatControlBar } from "./GroupChatControlBar.tsx";
import { GroupChatInterject } from "./GroupChatControls.tsx";
import { GateSwitch, GroupChatGate, type GateShows } from "./GroupChatGate.tsx";
import type { HandoffWorkspace } from "./handoffApi.ts";
import { HandedOffLine } from "./HandoffPicker.tsx";
import { GroupChatRoster } from "./GroupChatRoster.tsx";
import { FOLD_BELOW_PX, type RosterFold } from "./rosterFold.ts";
import { cardId, GroupChatStream, type Toggled } from "./GroupChatStream.tsx";
import { codexSandboxLine } from "./codexSandboxLine.ts";
import { pauseBand } from "./pauseBand.ts";
import { useFolderFound } from "./useFolderFound.ts";
import { latestReply, streamCards } from "./phaseCards.ts";
import type { Room } from "./roomTypes.ts";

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

/** Which Windows sandbox mode the room's Codex seats run under, when it has any. */
const CodexSandboxLine = ({ room }: { room: Room }) => {
  const line = codexSandboxLine(room, navigator.userAgent);
  return line && <p className="mx-auto mb-3 w-full max-w-3xl text-xs text-[#8b949e]">{line}</p>;
};

interface GroupChatTabProps {
  room: Room;
  /** Each open tab's view, by room id, kept while the tab is open so a tab drawn again opens as it was left. */
  views?: Map<string, TabView>;
  /** Counts the times the room's item was picked: each new count takes the stream to its top, where the gate is. The pause band is always in view under the control bar. */
  reveal?: number;
  /** Opens Quay's view of a folder's working-tree changes, for a room paused by a tree change; absent when it can't. */
  onViewChange?: (folder: string) => void;
  /** Opens the New Group chat dialog filled in from this room, offered once the room has ended. */
  onNewFrom?: (room: Room) => void;
  /** What the workspace lends the tab to hand a plan to a terminal, and to focus that terminal; absent when it can't. */
  handoff?: HandoffWorkspace;
  /** Told once the room's record was deleted, offered once the room has ended. */
  onDeleted?: (roomId: string) => void;
}

/**
 * A Group chat room's stage tab. On top, across the whole tab, the control bar: the room's status,
 * its progress, the round against the cap, the pool line, the spend meter, the Export menu, Pause or
 * Resume, and Stop. Under it, the band that says why the room isn't running and carries the
 * actions for it, New Group chat from this record and Delete record on a record. Then which Windows sandbox mode
 * its Codex seats run under, and the stream: one card per phase, with a tile per seat in Proposals
 * and Review and the draft in Synthesis, and the operator's interjections between the cards. The
 * interject box is at the bottom, with a hint that names the phase a message joins. A new reply is
 * announced without moving focus. Beside the stream, the roster rail lists the seats, or the
 * record of the seat the operator picked. In a tab too narrow for the stream beside the rail, the
 * rail folds behind a Roster toggle in the control bar, which opens it as a panel over the stream;
 * widening the tab puts the rail back in place, inspecting the same seat. Once the room has a gate,
 * the gate takes the place of the stream and the rail, reaching it is announced, and a Plan and Transcript switch brings the
 * stream back. At the gate, Approve and start work opens the handoff picker; a Handed off room is
 * a read-only record whose Handed off to line, under its band, focuses the terminal its plan
 * went to.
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
  // The stream and the rail's row, whose width decides whether the rail folds
  const body = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const rosterPanelId = `${idBase}-roster`;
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
  // stream goes back to where the operator left it. The same observer watches the tab's width, and
  // folds the roster rail while the stream beside it would be too narrow; a hidden tab, which has no
  // width, keeps the rail as it was
  useLayoutEffect(() => {
    const element = scroller.current;
    const row = body.current;
    if (!element || !row || typeof ResizeObserver === "undefined") return;
    let shown = element.clientHeight > 0;
    const fold = () => {
      const width = row.clientWidth;
      if (width === 0) return;
      const narrow = width < FOLD_BELOW_PX;
      setFolded(narrow);
      if (!narrow) setRosterOpen(false);
    };
    fold();
    const observer = new ResizeObserver(() => {
      const now = element.clientHeight > 0;
      if (now && !shown && view.scrollTop !== null) element.scrollTop = view.scrollTop;
      shown = now;
      fold();
    });
    observer.observe(element);
    observer.observe(row);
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
  // Each press of a band's Stop opens the confirmation in the bar
  const [stopAsked, setStopAsked] = useState(0);
  const askStop = useCallback(() => setStopAsked((asked) => asked + 1), []);
  const folderFound = useFolderFound(room.id, room.status === "paused" && room.pauseReason === "folderNotFound");
  const band = pauseBand(room, folderFound);
  const toggleRoster = useCallback(() => setRosterOpen((open) => !open), []);
  const closeRoster = useCallback(() => setRosterOpen(false), []);
  const rosterFold: RosterFold | undefined =
    folded && !showsGate ? { open: rosterOpen, panelId: rosterPanelId, onToggle: toggleRoster, onClose: closeRoster } : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The bar and the band span the whole tab, over the stream and the roster rail, so a narrow tab keeps them whole */}
      <div className="px-4 pt-3">
        <GroupChatControlBar
          room={room}
          controls={controls}
          status={gate ? `${gate.status} · ${gate.result}` : controls.status}
          statusRef={status}
          stopAsked={stopAsked}
          onStopSent={focusStatus}
          roster={rosterFold}
        />
        {band && (
          <GroupChatBand
            room={room}
            band={band}
            onViewChange={onViewChange && (() => onViewChange(room.folder))}
            onStop={askStop}
            onResumed={focusStatus}
            onNewFrom={onNewFrom}
            onDeleted={onDeleted}
          />
        )}
        <HandedOffLine room={room} handoff={handoff} />
      </div>
      <div ref={body} className="relative flex min-h-0 flex-1">
        <div data-stream-column="" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* At the gate the stream's place holds still, and the gate scrolls its plan above its pinned action bar */}
          <div
            ref={scroller}
            onScroll={onScroll}
            data-stream-scroller=""
            className={`flex min-h-0 min-w-0 flex-1 flex-col px-4 pb-2 select-text ${showsGate ? "overflow-hidden" : "overflow-auto"}`}
          >
            <p aria-live="polite" className="sr-only">
              {latestReply(room) ?? ""}
            </p>
            <p data-gate-announcement="" aria-live="polite" className="sr-only">
              {gateAnnouncement(room)}
            </p>
            <div className="mx-auto mb-3 w-full max-w-3xl"><HistoryButton folder={room.folder} id={`room:${room.id}`} /></div>
            <CodexSandboxLine room={room} />
            {gate && <GateSwitch shows={gateShows} onShow={setGateShows} />}
            {showsGate ? <GroupChatGate room={room} view={gate} handoff={handoff} onLeftGate={focusStatus} /> : <GroupChatStream items={items} toggled={toggled} onToggle={onToggle} idBase={idBase} />}
          </div>
          <div className="border-t border-[#30363d] px-4 pb-3">
            <GroupChatInterject roomId={room.id} view={controls} />
          </div>
        </div>
        {!showsGate && (
          <GroupChatRoster
            room={room}
            inspected={inspected}
            onInspect={setInspected}
            folded={rosterFold}
          />
        )}
      </div>
    </div>
  );
});
GroupChatTab.displayName = "GroupChatTab";
