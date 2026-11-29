// One shared requestAnimationFrame clock so every visible thinking orb stays in phase and
// stops ticking completely when no orbs are visible or the document is hidden.

export type OrbClockListener = (seconds: number) => void;

export interface OrbClockHost {
  now: () => number;
  requestFrame: (cb: (timestampMs: number) => void) => number;
  cancelFrame: (id: number) => void;
  isHidden: () => boolean;
  onVisibilityChange: (cb: () => void) => () => void;
}

export interface OrbClock {
  /** Subscribes `listener` to clock ticks and returns an unsubscribe function. */
  subscribe: (listener: OrbClockListener) => () => void;
  /** Elapsed seconds since the clock's origin (0 before first tick). */
  seconds: () => number;
  /** Number of active listeners, useful for testing lifecycle cleanup. */
  size: () => number;
}

/** Creates a shared animation clock backed by `host`. */
export function createOrbClock(host: OrbClockHost): OrbClock {
  const listeners = new Set<OrbClockListener>();
  let originMs: number | null = null;
  let rafId: number | null = null;
  let stopVisibility: (() => void) | null = null;

  const elapsed = (ms: number): number => {
    if (originMs === null) originMs = ms;
    return Math.max(0, (ms - originMs) / 1000);
  };

  const stopLoop = () => {
    if (rafId !== null) {
      host.cancelFrame(rafId);
      rafId = null;
    }
  };

  const tick = (timestampMs: number) => {
    rafId = null;
    if (listeners.size === 0 || host.isHidden()) return;
    const sec = elapsed(timestampMs);
    for (const listener of [...listeners]) {
      listener(sec);
    }
    if (listeners.size > 0 && !host.isHidden()) {
      rafId = host.requestFrame(tick);
    }
  };

  const ensureLoop = () => {
    if (rafId !== null || listeners.size === 0 || host.isHidden()) return;
    rafId = host.requestFrame(tick);
  };

  const handleVisibility = () => {
    if (host.isHidden()) {
      stopLoop();
    } else {
      ensureLoop();
    }
  };

  return {
    subscribe(listener: OrbClockListener) {
      listeners.add(listener);
      if (stopVisibility === null) {
        stopVisibility = host.onVisibilityChange(handleVisibility);
      }
      ensureLoop();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stopLoop();
          stopVisibility?.();
          stopVisibility = null;
        }
      };
    },
    seconds() {
      return elapsed(host.now());
    },
    size() {
      return listeners.size;
    },
  };
}

const browserHost: OrbClockHost = {
  now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
  isHidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  onVisibilityChange: (cb) => {
    if (typeof document === "undefined") return () => {};
    document.addEventListener("visibilitychange", cb);
    return () => document.removeEventListener("visibilitychange", cb);
  },
};

/** The window-wide shared clock used by every `<ThinkingOrb />`. */
export const sharedOrbClock: OrbClock = createOrbClock(browserHost);
