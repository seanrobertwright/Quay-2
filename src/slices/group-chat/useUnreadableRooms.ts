// The rooms Quay found in its storage folder at startup but couldn't read, as the Group chats
// section lists them. A room deleted or pruned leaves the list.
import { useCallback, useEffect, useState } from "react";
import { followRemovedRooms, unreadableRooms } from "./groupChatApi.ts";
import type { UnreadableRoom } from "./groupChatRows.ts";

export function useUnreadableRooms(): { unreadable: readonly UnreadableRoom[]; forget: (roomId: string) => void } {
  const [unreadable, setUnreadable] = useState<readonly UnreadableRoom[]>([]);
  const forget = useCallback((roomId: string) => setUnreadable((before) => before.filter((room) => room.id !== roomId)), []);
  useEffect(() => {
    let current = true;
    unreadableRooms().then(
      (listed) => {
        if (current) setUnreadable(listed);
      },
      (error) => console.warn("Group chat:", error),
    );
    const stop = followRemovedRooms(forget, (error) => console.warn("Group chat:", error));
    return () => {
      current = false;
      stop();
    };
  }, [forget]);
  return { unreadable, forget };
}
