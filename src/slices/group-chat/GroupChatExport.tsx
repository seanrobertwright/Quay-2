import { useEffect, useId, useRef, useState } from "react";
import type { ExportView } from "./exportView.ts";
import { exportRoom, type ExportKind } from "./groupChatApi.ts";

const BUTTON =
  "rounded border border-[#30363d] px-2 py-1 text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#58a6ff] disabled:opacity-50";

/**
 * The room's Export menu, in the control bar: Export plan and Export transcript. Each asks the room manager, which
 * opens the save dialog and writes the file the operator confirms; the menu then names the file.
 * Only the latest export, while the menu is drawn, may set anything.
 */
export function GroupChatExport({ roomId, view }: { roomId: string; view: ExportView }) {
  const listId = useId();
  const noteId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );
  const run = async (kind: ExportKind) => {
    const id = ++request.current;
    setBusy(true);
    setSaved(null);
    setError(null);
    try {
      const result = await exportRoom(roomId, kind);
      if (id !== request.current) return;
      setSaved(result && result.path);
      setOpen(false);
    } catch (e) {
      if (id === request.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (id === request.current) setBusy(false);
    }
  };
  return (
    <div data-bar-part="export" className="relative">
      <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)} className={BUTTON}>
        Export
      </button>
      {open && (
        <ul id={listId} aria-label="Export" className="absolute right-0 top-full z-10 mt-1 flex w-max flex-col items-start gap-2 rounded border border-[#30363d] bg-[#161b22] p-2">
          <li>
            <button
              type="button"
              disabled={busy || !view.canExportPlan}
              aria-describedby={view.planNote ? noteId : undefined}
              onClick={() => void run("plan")}
              className={BUTTON}
            >
              Export plan
            </button>
          </li>
          <li>
            <button type="button" disabled={busy} onClick={() => void run("transcript")} className={BUTTON}>
              Export transcript
            </button>
          </li>
          {view.planNote && (
            <li id={noteId} className="text-[#8b949e]">
              {view.planNote}
            </li>
          )}
        </ul>
      )}
      <p role="status" className="absolute right-0 top-full z-10 mt-1 w-max max-w-xs rounded bg-[#161b22] text-[#8b949e]">
        {saved ? `Saved ${saved}.` : ""}
      </p>
      {error && (
        <p role="alert" className="absolute right-0 top-full z-10 mt-1 w-max max-w-xs rounded bg-[#161b22] p-1 text-[#ff7b72]">
          {error}
        </p>
      )}
    </div>
  );
}
