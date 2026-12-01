// The Group chat rooms that wait on the operator, for the attention queue's room items. The room
// manager reports whether each room waits, why and since when; this only follows its reports.
import { useEffect, useMemo, useRef, useState } from "react";
import { playAttentionChime } from "../metrics/audioChime.ts";
import { followRooms, listRooms } from "./groupChatApi.ts";
import { chimes } from "./roomAttention.ts";
import type { Room } from "./roomTypes.ts";

/**
 * Every room that waits on the operator now, as the room manager last reported it. The rooms are
 * read from the room manager's list once, then kept up from its stream of room changes.
 *
 * `chime` plays once when a room starts to wait and once more when the reason it waits for changes.
 * Rooms read from the list, as at startup or a webview reload, keep their waiting time and don't
 * chime, nor does a change heard before the list arrives.
 */
export function useWaitingRooms(chime: () => void = playAttentionChime): Room[] {
  const [rooms, setRooms] = useState<ReadonlyMap<string, Room>>(new Map());
  // Each room's wait as last heard, to tell a new wait or a new reason from the same one heard again
  const heard = useRef(new Map<string, Room["waiting"]>());
  const chimeRef = useRef(chime);
  chimeRef.current = chime;

  useEffect(() => {
    let current = true;
    let listed = false;
    const stop = followRooms(
      (room) => {
        if (!current) return;
        const before = heard.current.get(room.id);
        heard.current.set(room.id, room.waiting);
        if (listed && chimes(before, room.waiting)) chimeRef.current();
        setRooms((all) => new Map(all).set(room.id, room));
      },
      (error) => console.warn("Group chat:", error),
    );
    listRooms().then(
      (list) => {
        if (!current) return;
        listed = true;
        // A room a change has already brought is newer than the list
        const fresh = list.filter((room) => !heard.current.has(room.id));
        for (const room of fresh) heard.current.set(room.id, room.waiting);
        setRooms((all) => {
          const after = new Map(all);
          for (const room of fresh) after.set(room.id, room);
          return after;
        });
      },
      (error) => {
        if (current) listed = true;
        console.warn("Group chat:", error);
      },
    );
    return () => {
      current = false;
      stop();
    };
  }, []);

  return useMemo(() => [...rooms.values()].filter((room) => room.waiting !== null), [rooms]);
}
