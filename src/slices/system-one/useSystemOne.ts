// The System One snapshot for the status bar and Settings: read once, then kept current by the
// `system-one-changed` event the backend sends whenever it changes.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { SYSTEM_ONE_CHANGED_EVENT, type SystemOneSnapshot } from "./types.ts";

/** The latest System One snapshot, or null before the first read. */
export function useSystemOne(): SystemOneSnapshot | null {
  const [snapshot, setSnapshot] = useState<SystemOneSnapshot | null>(null);

  useEffect(() => {
    let active = true;
    // An event that lands before the first read answers is newer than that answer.
    let heard = false;
    const stopListening = listen<SystemOneSnapshot>(SYSTEM_ONE_CHANGED_EVENT, (event) => {
      if (!active) return;
      heard = true;
      setSnapshot(event.payload);
    });
    invoke<SystemOneSnapshot>("system_one_snapshot")
      .then((read) => {
        if (active && !heard) setSnapshot(read);
      })
      .catch(() => {
        // The event still brings the next change.
      });
    return () => {
      active = false;
      void stopListening.then((stop) => stop());
    };
  }, []);

  return snapshot;
}
