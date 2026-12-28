import { createContext, useContext, useMemo } from "react";
import {
  DEFAULT_CHORD_PREFIX,
  chordHint,
  chordPrefix,
  type ChordHint,
  type ChordPrefix,
  type ChordPrefixId,
} from "./chordPrefix.ts";

/** The operator's chord prefix, which the app provides from the Chord prefix setting. */
export const ChordPrefixContext = createContext<ChordPrefixId>(DEFAULT_CHORD_PREFIX);

/** The operator's chord prefix, for a hint that writes it some other way than `useChordHint` does. */
export function useChosenChordPrefix(): ChordPrefix {
  return chordPrefix(useContext(ChordPrefixContext));
}

/**
 * Writes a chord with the operator's chord prefix, so every hint names the prefix that works:
 * `chord("z")` is `Ctrl+Shift+B z` until another prefix is picked in Settings.
 */
export function useChordHint(): ChordHint {
  const id = useContext(ChordPrefixContext);
  return useMemo(() => chordHint(id), [id]);
}
