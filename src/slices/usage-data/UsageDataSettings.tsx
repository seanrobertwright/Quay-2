import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

const BUTTON =
  "px-2.5 py-1 rounded bg-[#21262d] hover:bg-[#30363d] text-[#c9d1d9] hover:text-white text-[11px] font-medium border border-[#30363d] transition-colors disabled:opacity-50";

/**
 * Feature tracking's controls: the on/off setting, Export and Reveal. The setting lives in the
 * backend, which drops every record while it is off; Export's save dialog opens there too, so no
 * page names the path it writes.
 */
export function UsageDataSettings() {
  const detailId = useId();
  const [on, setOn] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    void invoke<boolean>("usage_data_enabled")
      .then((value) => { if (alive.current) setOn(value); })
      .catch((e) => { if (alive.current) setError(String(e)); });
    return () => { alive.current = false; };
  }, []);
  const run = async (action: () => Promise<string>) => {
    setBusy(true); setError(""); setStatus("");
    try {
      const done = await action();
      if (alive.current) setStatus(done);
    } catch (e) { if (alive.current) setError(String(e)); }
    finally { if (alive.current) setBusy(false); }
  };
  const toggle = (next: boolean) =>
    run(async () => {
      try {
        await invoke("usage_data_set_enabled", { on: next });
      } finally {
        // The choice holds for this run even when it couldn't be saved.
        if (alive.current) setOn(next);
      }
      return next ? "Feature tracking is on." : "Feature tracking is off. Nothing more is recorded.";
    });
  const exportData = () =>
    run(async () => {
      const path = await invoke<string | null>("usage_data_export");
      return path === null ? "Export cancelled." : `Usage data exported to ${path}.`;
    });
  const reveal = () =>
    run(async () => {
      await invoke("usage_data_reveal");
      return "";
    });
  return (
    <section aria-label="Usage data" className="space-y-3 border-t border-[#30363d] pt-4 text-xs">
      <h3 className="font-semibold text-white">Usage data</h3>
      <p id={detailId} className="text-[11px] text-[#8b949e]">
        Records which of Quay's features you use, on this computer only. Nothing is sent anywhere: Export
        writes a zip you can choose to share.
      </p>
      <button
        type="button"
        aria-pressed={on ?? false}
        aria-describedby={detailId}
        disabled={on === null || busy}
        onClick={() => void toggle(!on)}
        className={BUTTON}
      >
        Track feature usage: {on === null ? "…" : on ? "On" : "Off"}
      </button>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => void exportData()} className={BUTTON}>
          Export usage data…
        </button>
        <button type="button" disabled={busy} onClick={() => void reveal()} className={BUTTON}>
          Reveal usage data
        </button>
      </div>
      {error && <p role="alert" className="text-[#f85149]">{error}</p>}
      {status && <p role="status">{status}</p>}
    </section>
  );
}
