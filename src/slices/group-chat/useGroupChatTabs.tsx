// The stage tabs of the open Group chat rooms, one per room the operator opened. Closing a tab only
// closes the view: the room goes on in the backend, which owns it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessagesSquare } from "lucide-react";
import { ThinkingOrb } from "../thinking-orbs/ThinkingOrb.tsx";
import { isSamePath, normalizePath } from "../../utils/paths.ts";
import type { StageTool } from "../stage/stageTools.ts";
import { followRemovedRooms, followRooms, listRooms } from "./groupChatApi.ts";
import { roomTabLabel } from "./groupChatRows.ts";
import { GroupChatTab, type TabView } from "./GroupChatTab.tsx";
import type { HandoffWorkspace } from "./handoffApi.ts";
import { roomTabLook } from "./roomAttention.ts";
import { closeNotice, isLive, liveRoomsIn, roomName } from "./roomFolders.ts";
import type { Room } from "./roomTypes.ts";

const PREFIX = "group-chat:";

/** The stage tab id of the room `roomId`. */
export const groupChatTabId = (roomId: string) => `${PREFIX}${roomId}`;

/** How long the notice for closing a running room's tab shows, in milliseconds. */
const NOTICE_MS = 6000;

interface GroupChatTabsOptions {
  /** The selected folder: only its rooms' tabs show. */
  activeProject: string;
  /** The stage tab in front, or null while the terminals are. */
  frontId: string | null;
  onFront: (id: string | null) => void;
  /** Opens Quay's view of a folder's working-tree changes: a tab's View the change. */
  onViewChange?: (folder: string) => void;
  /** Whether `onViewChange` can show `folder`. A tab whose folder it can't show offers no View the change. */
  canViewChange?: (folder: string) => boolean;
  /** Opens the New Group chat dialog filled in from a room's record: a record tab's New Group chat from this record. */
  onNewFrom?: (room: Room) => void;
  /** What a tab needs to hand a plan to a terminal and to focus that terminal. */
  handoff?: HandoffWorkspace;
}

export interface GroupChatTabs {
  /** A tab for each room the operator opened whose folder is selected. */
  tools: StageTool[];
  /** Takes in `room`, opens its tab and brings it in front, as Start does. */
  open: (room: Room) => void;
  /**
   * Opens `room`'s tab if it was closed and brings it in front at its top, on the gate or the
   * pause, as picking its room item does. The caller selects the room's folder in the same update.
   */
  reveal: (room: Room) => void;
  /** Brings the tab `id` in front. `false` when it is no room's tab. */
  select: (id: string) => boolean;
  /** Closes the tab `id`; the room goes on. `false` when it is no room's tab. */
  close: (id: string) => boolean;
  /** The one-line notice for a running room whose tab was just closed, or null. */
  notice: string | null;
  /** The live rooms in `folders` or inside one, which removing those folders stops. */
  liveRoomsIn: (folders: readonly string[]) => Room[];
  /** Every room the room manager has reported, in every folder: what the Group chats section lists. */
  rooms: readonly Room[];
  /** Forgets the room `roomId`, whose record was deleted, and closes its tab. */
  forget: (roomId: string) => void;
}

export function useGroupChatTabs({ activeProject, frontId, onFront, onViewChange, canViewChange, onNewFrom, handoff }: GroupChatTabsOptions): GroupChatTabs {
  const [rooms, setRooms] = useState<ReadonlyMap<string, Room>>(new Map());
  const [openIds, setOpenIds] = useState<readonly string[]>([]);
  // Each open tab's view, which lasts until its tab is closed and is never saved
  const views = useRef(new Map<string, TabView>()).current;
  const [notice, setNotice] = useState<string | null>(null);
  // How many times each room's item has been picked, so its tab goes to its top each time
  const [reveals, setReveals] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const keep = useCallback((room: Room) => setRooms((before) => new Map(before).set(room.id, room)), []);
  // A room deleted or pruned leaves the list and its tab, and its view is forgotten
  const forget = useCallback(
    (roomId: string) => {
      setRooms((before) => {
        if (!before.has(roomId)) return before;
        const after = new Map(before);
        after.delete(roomId);
        return after;
      });
      setOpenIds((before) => before.filter((id) => id !== roomId));
      views.delete(roomId);
    },
    [views],
  );
  useEffect(() => followRemovedRooms(forget, (error) => console.warn("Group chat:", error)), [forget]);
  useEffect(() => {
    const stop = followRooms(keep, (error) => console.warn("Group chat:", error));
    let current = true;
    listRooms().then(
      // A room a change has already brought is newer than the list
      (listed) => {
        if (!current) return;
        setRooms((before) => {
          const after = new Map(before);
          for (const room of listed) if (!after.has(room.id)) after.set(room.id, room);
          return after;
        });
      },
      (error) => console.warn("Group chat:", error),
    );
    return () => {
      current = false;
      stop();
    };
  }, [keep]);

  const roomList = useMemo(() => [...rooms.values()], [rooms]);
  const shown = openIds.flatMap((id) => {
    const room = rooms.get(id);
    return room && isSamePath(room.folder, activeProject) ? [room] : [];
  });

  // A tab that has gone, or whose folder is no longer selected, has been left
  const frontIsGone = frontId !== null && frontId.startsWith(PREFIX) && !shown.some((room) => groupChatTabId(room.id) === frontId);
  useEffect(() => {
    if (frontIsGone) onFront(null);
  }, [frontIsGone, onFront]);

  // The room tab in front in each folder, by normalised path, kept as the front changes there, so
  // coming back to a folder left with a room's tab in front brings that tab in front again. A
  // folder whose front is anything else has no entry. A change of folder that brings its own front,
  // as selecting a terminal in another folder does, keeps that front.
  const inFrontByFolder = useRef(new Map<string, string>()).current;
  const seen = useRef({ project: activeProject, front: frontId });
  useEffect(() => {
    const before = seen.current;
    seen.current = { project: activeProject, front: frontId };
    if (!isSamePath(before.project, activeProject)) {
      if (frontId !== before.front) return;
      const back = inFrontByFolder.get(normalizePath(activeProject));
      if (back !== undefined && shown.some((room) => groupChatTabId(room.id) === back)) onFront(back);
      return;
    }
    if (frontId === before.front) return;
    if (frontId !== null && frontId.startsWith(PREFIX)) inFrontByFolder.set(normalizePath(activeProject), frontId);
    else inFrontByFolder.delete(normalizePath(activeProject));
  });

  const keepOpen = (room: Room) => {
    keep(room);
    setOpenIds((before) => (before.includes(room.id) ? before : [...before, room.id]));
  };
  const open = (room: Room) => {
    keepOpen(room);
    if (isSamePath(room.folder, activeProject)) onFront(groupChatTabId(room.id));
  };
  const reveal = (room: Room) => {
    keepOpen(room);
    setReveals((before) => new Map(before).set(room.id, (before.get(room.id) ?? 0) + 1));
    onFront(groupChatTabId(room.id));
  };
  const select = (id: string): boolean => {
    if (!shown.some((room) => groupChatTabId(room.id) === id)) return false;
    onFront(id);
    return true;
  };
  const close = (id: string): boolean => {
    if (!id.startsWith(PREFIX)) return false;
    setOpenIds((before) => before.filter((roomId) => groupChatTabId(roomId) !== id));
    const roomId = id.slice(PREFIX.length);
    views.delete(roomId);
    // Closing asks nothing: a running room goes on, and the notice says where to find it again
    setNotice(closeNotice(rooms.get(roomId)));
    return true;
  };

  const tools = shown.map((room): StageTool => {
    const look = roomTabLook(room);
    return {
      id: groupChatTabId(room.id),
      label: roomTabLabel(room),
      // A record's accessible name starts as its label does, status included, then names the room
      name: isLive(room) ? `Group chat: ${roomName(room)}` : `${roomTabLabel(room)}: ${roomName(room)}`,
      waits: look.waits,
      icon: look.orb ? (
        <ThinkingOrb design="connecting" size="small" className="h-3.5 w-3.5" />
      ) : (
        <MessagesSquare className="h-3.5 w-3.5 text-[#58a6ff]" />
      ),
      content: (
        <GroupChatTab
          room={room}
          views={views}
          reveal={reveals.get(room.id) ?? 0}
          onViewChange={canViewChange?.(room.folder) ? onViewChange : undefined}
          onNewFrom={onNewFrom}
          handoff={handoff}
          onDeleted={forget}
        />
      ),
    };
  });
  return {
    tools,
    open,
    reveal,
    select,
    close,
    notice,
    liveRoomsIn: (folders) => liveRoomsIn(rooms.values(), folders),
    rooms: roomList,
    forget,
  };
}
