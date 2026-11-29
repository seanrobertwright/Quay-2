import { useCallback, useEffect, useState } from "react";
import {
  builderCameInFront,
  builderLeftFront,
  companionAsked,
  foldChoice,
  foldToggled,
  startingFold,
} from "./companionFold.ts";
import type { CompanionPrefs } from "./companionPrefs.ts";

/** The companion's fold, and the operator's two ways to change it. */
export interface CompanionFoldControl {
  /** Whether the companion is out of sight. */
  folded: boolean;
  /** Folds the companion, or unfolds it while it is folded. */
  toggle: () => void;
  /** Unfolds the companion because the operator asked for something in it. */
  unfold: () => void;
}

/**
 * The companion's fold. It starts as the operator left it, and their choice is remembered in
 * `prefs`. While `builderInFront`, the Praxis Builder's stage tab being in front, a folded
 * companion is unfolded for the builder's Inspector view; that unfold is not remembered.
 */
export function useCompanionFold(prefs: CompanionPrefs, builderInFront: boolean): CompanionFoldControl {
  const [fold, setFold] = useState(() => startingFold(prefs.readFolded()));
  const [inFront, setInFront] = useState(false);
  if (builderInFront !== inFront) {
    setInFront(builderInFront);
    setFold(builderInFront ? builderCameInFront(fold) : builderLeftFront(fold));
  }
  const choice = foldChoice(fold);
  useEffect(() => prefs.writeFolded(choice), [prefs, choice]);
  const toggle = useCallback(() => setFold(foldToggled), []);
  const unfold = useCallback(() => setFold(companionAsked), []);
  return { folded: fold.folded, toggle, unfold };
}
