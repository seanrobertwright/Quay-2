// The stage's tab in front, and its memory of which tab was in front in each folder: a stage tab,
// such as a surface's or a room's, or the terminals. Coming back to a folder brings its tab in front
// again while that tab is still open there; one that closed meanwhile leaves the front to fall back
// as it would anyway.
import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";
import { isSamePath, normalizePath } from "../../utils/paths.ts";

/** The stage tab in front, or null while the terminals are, and how many times it has been set. */
export interface StageFront {
  id: string | null;
  sets: number;
}

/**
 * The stage's front and its setter. Each call that names a front counts as setting it, even to the
 * one already in front, so a change of folder made with it is seen to bring its own front. An
 * updater that returns the front unchanged sets nothing.
 */
export function useStageFront(): [StageFront, (next: SetStateAction<string | null>) => void] {
  const [front, setFront] = useState<StageFront>({ id: null, sets: 0 });
  const set = useCallback(
    (next: SetStateAction<string | null>) =>
      setFront((before) => {
        const id = typeof next === "function" ? next(before.id) : next;
        return typeof next === "function" && id === before.id ? before : { id, sets: before.sets + 1 };
      }),
    [],
  );
  return [front, set];
}

export interface FrontByFolderOptions {
  /** The selected folder. */
  folder: string;
  /** The stage's front, from `useStageFront`. */
  front: StageFront;
  onFront: (id: string | null) => void;
  /** The ids of the stage tabs open in `folder`, every tool tab the stage draws. */
  toolIds: readonly string[];
}

/**
 * Keeps the front of each folder, by normalised path, as it is set there, and brings it back when
 * the folder is selected again. A change of folder that sets its own front, as picking a terminal in
 * another folder does, keeps that front. A tab that stays open across the change, as the Praxis
 * builder's does, stays in front. Call it after the hooks whose tabs `toolIds` lists, so its effect
 * runs after theirs.
 */
export function useFrontByFolder({ folder, front, onFront, toolIds }: FrontByFolderOptions): void {
  const inFrontByFolder = useRef(new Map<string, string | null>()).current;
  const seen = useRef({ folder, sets: front.sets });
  useEffect(() => {
    const before = seen.current;
    seen.current = { folder, sets: front.sets };
    const key = normalizePath(folder);
    if (!isSamePath(before.folder, folder) && front.sets === before.sets) {
      if (front.id !== null && toolIds.includes(front.id)) {
        inFrontByFolder.set(key, front.id);
        return;
      }
      const back = inFrontByFolder.get(key);
      if (back !== undefined && back !== null && toolIds.includes(back)) onFront(back);
      return;
    }
    if (front.sets !== before.sets) inFrontByFolder.set(key, front.id);
  });
}
