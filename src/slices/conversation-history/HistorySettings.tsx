import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { HISTORY_BUTTON } from "./ConversationHistory.tsx";
import { parseLimits, type Limits, type Preview } from "./history.ts";

/** Backend-owned settings: localStorage cannot commit a destructive policy ahead of its export. */
export function HistorySettings() {
  const daysId = useId(), bytesId = useId();
  const [days, setDays] = useState("");
  const [gib, setGib] = useState("");
  const [saved, setSaved] = useState<Limits | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const alive = useRef(true);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const hadPreview = useRef(false);
  useEffect(() => {
    if (hadPreview.current && !preview) reviewButton.current?.focus();
    hadPreview.current = !!preview;
  }, [preview]);
  useEffect(() => {
    alive.current = true;
    setError("");
    void invoke<Limits>("history_limits").then(value => {
      if (!alive.current) return;
      setSaved(value); setDays(String(value.days)); setGib(String(value.bytes / 1073741824));
    }).catch(e => { if (alive.current) setError(String(e)); });
    return () => { alive.current = false; };
  }, [retry]);
  const apply = async (decision: Preview, exportFirst: boolean) => {
    setBusy(true); setError("");
    try {
      const applied = await invoke<boolean>("history_apply", { token: decision.token, export: exportFirst });
      if (!alive.current) return;
      if (applied) { setSaved(decision.limits); setStatus("History limits saved."); }
      else { setStatus("Export cancelled. History limits are unchanged."); }
      setPreview(null);
    } catch (e) { if (alive.current) { setError(String(e)); setPreview(null); } }
    finally { if (alive.current) setBusy(false); }
  };
  const check = async () => {
    setError(""); setStatus(""); setBusy(true);
    try {
      const limits = parseLimits(days, gib);
      const decision = await invoke<Preview>("history_preview", { limits });
      if (!alive.current) return;
      if (decision.entries > 0) setPreview(decision); else await apply(decision, false);
    } catch (e) { if (alive.current) setError(String(e)); }
    finally { if (alive.current) setBusy(false); }
  };
  return <section aria-label="Conversation history settings" className="space-y-3 border-t border-[#30363d] pt-4 text-xs">
    <h3 className="font-semibold">Conversation history</h3>
    <p>Age or storage pressure may remove entries, whichever applies first. These limits cover A2A and agent/operator history across all folders. Group chat records keep their own retention policy. Increasing a limit cannot restore removed entries.</p>
    <label className="block" htmlFor={daysId}>Retention (whole days) <input id={daysId} className="ml-2 w-28 rounded border border-[#30363d] bg-[#161b22] p-1" value={days} disabled={busy || !!preview} onChange={e => setDays(e.target.value)} inputMode="numeric" /></label>
    <label className="block" htmlFor={bytesId}>Storage limit (GiB) <input id={bytesId} className="ml-2 w-36 rounded border border-[#30363d] bg-[#161b22] p-1" value={gib} disabled={busy || !!preview} onChange={e => setGib(e.target.value)} inputMode="decimal" /></label>
    <p className="text-[#8b949e]">Minimum 64 KiB. Space accounting includes reserved index and metadata space; cleanup may run before the physical file reaches the limit.</p>
    {saved && <p>Saved: {saved.days} days · {saved.bytes / 1073741824} GiB</p>}
    {error && <p role="alert" className="text-[#f85149]">{error}</p>}
    {status && <p role="status">{status}</p>}
    {!saved && error && <button className={HISTORY_BUTTON} onClick={() => setRetry(n => n + 1)}>Retry history settings</button>}
    {!preview && <button ref={reviewButton} className={HISTORY_BUTTON} disabled={busy || !saved} onClick={() => void check()}>Review and save limits</button>}
    {preview && <div role="group" aria-label="Confirm history removal" className="space-y-2 rounded border border-[#d29922] p-3">
      <p>This change removes {preview.entries} entries from {preview.count} conversations. Export saves all retained context of the affected conversations.</p>
      <ul className="max-h-32 overflow-auto">{preview.affected.map(c => <li key={c.id}>{c.title} · {c.folder}</li>)}</ul>
      {preview.count > preview.affected.length && <p>Showing the first 40 affected conversations. The export includes all {preview.count}.</p>}
      <div className="flex flex-wrap gap-2">
        <button className={HISTORY_BUTTON} disabled={busy} onClick={() => void apply(preview, true)}>Export then apply</button>
        <button className={HISTORY_BUTTON} disabled={busy} onClick={() => void apply(preview, false)}>Apply without export</button>
        <button className={HISTORY_BUTTON} disabled={busy} onClick={() => { setPreview(null); setStatus("Cancelled. History limits are unchanged."); }}>Cancel</button>
      </div>
    </div>}
  </section>;
}
