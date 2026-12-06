import { useCallback, useMemo, useRef, useState } from "react";
import type { PrefsStorage } from "../companion/companionPrefs.ts";
import { markReviewed as withReviewed, readCardStore, writeCardStore, type CardStore } from "./cardStore.ts";
import type { ReviewedPullRequest } from "./sendCard.ts";

/** The card store as the app holds it, and the two ways it changes. */
export interface CardStoreState {
  store: CardStore;
  /** Records that a review of `pr` was sent from a card at its head, now. */
  markReviewed: (pr: ReviewedPullRequest) => void;
  /** Keeps `store` in place of the stored one, as after `actionCards` pruned it. */
  replace: (store: CardStore) => void;
}

/** Keeps `store` in `storage`; a write that fails is logged, and the store still changes for this run. */
function save(storage: PrefsStorage, store: CardStore): void {
  try {
    writeCardStore(storage, store);
  } catch (err) {
    console.warn("Could not write the action card store:", err);
  }
}

/**
 * The card store (#1113), over the entry kept in `storage` (the WebView's `localStorage` in the
 * app). It is read once when the hook mounts; each change is written before it is drawn, so a
 * restart reads what the panel last showed.
 */
export function useCardStore(storage: PrefsStorage): CardStoreState {
  const [store, setStore] = useState(() => readCardStore(storage));
  // The latest store, so two changes in one render build on each other.
  const latest = useRef(store);
  const replace = useCallback(
    (next: CardStore) => {
      latest.current = next;
      save(storage, next);
      setStore(next);
    },
    [storage],
  );
  const markReviewed = useCallback((pr: ReviewedPullRequest) => replace(withReviewed(latest.current, pr, Date.now())), [replace]);
  return useMemo(() => ({ store, markReviewed, replace }), [store, markReviewed, replace]);
}
