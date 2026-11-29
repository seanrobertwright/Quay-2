// Background Archon server health probe for the status bar: polls the lightweight
// `archon_check_health` command only while the status bar is visible and the window is not hidden,
// and immediately mirrors any fresher online/offline reading from the Workflows panel.
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ArchonHealth } from "../archon/types.ts";
import { archonHealthFrom, mergeArchonHealth, type ArchonHealthState } from "./statusBarState.ts";

/** How often the status bar probes Archon when the bar is shown and visible, in ms. */
export const ARCHON_HEALTH_POLL_MS = 15_000;

interface Options {
  /** True while the status bar is shown. Polling stops completely while hidden. */
  enabled: boolean;
  /** The Workflows panel's latest Archon reading while that panel is active, else null. */
  workflowsOnline: boolean | null;
}

export function useArchonHealth({ enabled, workflowsOnline }: Options): ArchonHealthState {
  const [polled, setPolled] = useState<ArchonHealthState>({ kind: "unknown" });
  const seqRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    let active = true;

    const probe = async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const seq = ++seqRef.current;
      try {
        const result = await invoke<ArchonHealth>("archon_check_health");
        if (!active || seq !== seqRef.current) return;
        setPolled(archonHealthFrom(result));
      } catch {
        // Keep the last known state on a transient IPC error.
      }
    };

    void probe();
    const timer = window.setInterval(() => void probe(), ARCHON_HEALTH_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState !== "hidden") void probe();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);

    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [enabled]);

  return mergeArchonHealth(polled, workflowsOnline);
}
