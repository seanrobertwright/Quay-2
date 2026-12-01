// Whether a room's folder is there, for the band of a room paused as Folder not found: its Resume
// stays off until the room manager finds the folder again.
import { useEffect, useState } from "react";
import { folderFound } from "./groupChatApi.ts";

/** How often, while it watches, the tab asks again whether the folder is back. */
const LOOK_AGAIN_MS = 5_000;

/**
 * Whether the room manager last found room `roomId`'s folder, or null before it answers or while
 * `watching` is false. While watching it asks at once, whenever Quay's window takes focus, and every
 * `LOOK_AGAIN_MS`. Only the latest answer, while watching, is kept; a refused ask leaves it as it was.
 */
export function useFolderFound(roomId: string, watching: boolean): boolean | null {
  const [found, setFound] = useState<boolean | null>(null);
  useEffect(() => {
    setFound(null);
    if (!watching) return;
    let latest = 0;
    let live = true;
    const ask = () => {
      const id = ++latest;
      folderFound(roomId).then(
        (answer) => {
          if (live && id === latest) setFound(answer);
        },
        () => {},
      );
    };
    ask();
    window.addEventListener("focus", ask);
    const timer = setInterval(ask, LOOK_AGAIN_MS);
    return () => {
      live = false;
      window.removeEventListener("focus", ask);
      clearInterval(timer);
    };
  }, [roomId, watching]);
  return found;
}
