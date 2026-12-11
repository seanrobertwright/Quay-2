// Whether Quay's window is showing, the one answer for everything that stops while it isn't.
//
// The page can't tell by itself. WebView2 reports a page hidden only when its host says so, and wry
// doesn't when the window is minimized, so `document.visibilityState` stays "visible" there. Quay
// asks Tauri instead. It doesn't hide the page to match, because the browser slows a hidden page's
// timers, and terminals and messages to agents run on them.
import { useSyncExternalStore } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

let minimized = false;
const listeners = new Set<() => void>();
let stopWatching: (() => void) | null = null;

/**
 * True unless the window is minimized or the page is hidden. Minimizing is followed only while
 * something is subscribed with `onWindowShownChange`; with no subscriber the window counts as not minimized.
 */
export function isWindowShown(): boolean {
  return !minimized && document.visibilityState !== "hidden";
}

/** Follows the window until the returned function is called, calling `changed` each time `isWindowShown` changes. */
function watchWindow(changed: () => void): () => void {
  let live = true;
  let shown = isWindowShown();
  let asking = false;
  let askAgain = false;

  const update = () => {
    if (isWindowShown() === shown) return;
    shown = !shown;
    changed();
  };
  // One question at a time, so answers land in order and dragging an edge doesn't queue hundreds.
  const ask = async () => {
    if (asking) {
      askAgain = true;
      return;
    }
    asking = true;
    do {
      askAgain = false;
      try {
        const answer = await getCurrentWindow().isMinimized();
        if (!live) return;
        minimized = answer;
        update();
      } catch (err) {
        if (!live) return;
        console.warn("Could not tell whether the window is minimized:", err);
      }
    } while (askAgain);
    asking = false;
  };

  document.addEventListener("visibilitychange", update);
  // Minimizing and restoring both resize the window.
  const listening = (async () => getCurrentWindow().onResized(() => void ask()))();
  listening.catch((err) => console.warn("Could not follow the window being minimized:", err));
  // Asked once listening, so a change in between isn't missed.
  void listening.then(() => (live ? ask() : undefined), () => {});

  return () => {
    live = false;
    minimized = false;
    document.removeEventListener("visibilitychange", update);
    void listening.then((unlisten) => unlisten(), () => {});
  };
}

/** Calls `listener` each time `isWindowShown` changes, until the returned function is called. */
export function onWindowShownChange(listener: () => void): () => void {
  listeners.add(listener);
  stopWatching ??= watchWindow(() => {
    for (const each of [...listeners]) each();
  });
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    stopWatching?.();
    stopWatching = null;
  };
}

/** `isWindowShown`, for a view that stops or puts off its reads while the window isn't showing (#362, #1240). */
export function useWindowShown(): boolean {
  return useSyncExternalStore(onWindowShownChange, isWindowShown);
}
