import { useCallback, useMemo, useRef, useState } from "react";
import type { PrefsStorage } from "../companion/companionPrefs.ts";
import {
  clearDismissed,
  markDismissed,
  markReviewed as withReviewed,
  markSent as withSent,
  readCardStore,
  writeCardStore,
  type CardKey,
  type CardStore,
  type ReviewedPullRequest,
} from "./cardStore.ts";

/** The card store as the app holds it, and the ways it changes. */
export interface CardStoreState {
  store: CardStore;
  /** Records that a review of `pr` was sent from a card at its head, now. */
  markReviewed: (pr: ReviewedPullRequest) => void;
  /** Records that the operator dismissed the card `key` names, now. */
  dismiss: (key: CardKey) => void;
  /** Deletes the dismissal of the card `key` names, as Undo and Restore do. */
  restore: (key: CardKey) => void;
  /** Records that a send from the card `key` names succeeded, so its end is the send and not a `gone`. */
  markSent: (key: CardKey) => void;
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
 * The card store (#1113, #1117, #1119), over the entry kept in `storage` (the WebView's `localStorage` in the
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
  const dismiss = useCallback((key: CardKey) => replace(markDismissed(latest.current, key, Date.now())), [replace]);
  const restore = useCallback((key: CardKey) => replace(clearDismissed(latest.current, key)), [replace]);
  const markSent = useCallback((key: CardKey) => replace(withSent(latest.current, key)), [replace]);
  return useMemo(() => ({ store, markReviewed, dismiss, restore, markSent, replace }), [store, markReviewed, dismiss, restore, markSent, replace]);
}
