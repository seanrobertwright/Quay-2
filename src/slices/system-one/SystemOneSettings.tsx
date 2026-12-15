// The System One section of Settings › Connections. This first part holds the Local Laya group:
// "Run laya-serve when Quay starts", the Port, and a status line read out as it changes.
import { useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Cpu } from "lucide-react";

import type { SystemOneSnapshot } from "./types.ts";

/** The `data-settings-anchor` `SettingsDialog` scrolls to for a request to open Settings at System One. */
export const SYSTEM_ONE_ANCHOR = "system-one";

/** The Local Laya status line for `snapshot`, saying what Quay sees on the port. */
export function localLayaStatusLine(snapshot: SystemOneSnapshot | null): string {
  if (!snapshot) return "Reading…";
  const { port } = snapshot;
  switch (snapshot.local.kind) {
    case "off":
      return "Off.";
    case "checking-port":
      return `Checking port ${port}…`;
    case "adopted":
      return `Ready on port ${port}, started outside Quay. Quay won't restart or stop it.`;
    case "port-taken":
      return `Port ${port} taken by a program that isn't laya-serve. Quay won't stop it.`;
    case "not-running":
      return `Not running on port ${port}. Start laya-serve on that port and Quay will use it.`;
  }
}

/** The Local Laya status line's colour, matching the status bar item's dot. */
function statusClass(snapshot: SystemOneSnapshot | null): string {
  switch (snapshot?.local.kind) {
    case "adopted":
      return "text-[#3fb950]";
    case "port-taken":
    case "not-running":
      return "text-[#f85149]";
    default:
      return "text-[#8b949e]";
  }
}

export const SystemOneSettings = ({ snapshot }: { snapshot: SystemOneSnapshot | null }) => {
  const headingId = useId();
  const groupId = useId();
  const runId = useId();
  const runDetailId = useId();
  const portId = useId();
  const portErrorId = useId();
  const savedPort = snapshot ? String(snapshot.port) : "";
  const [draft, setDraft] = useState(savedPort);
  const [error, setError] = useState<string | null>(null);
  // A port saved from elsewhere replaces what the field shows.
  const [shownPort, setShownPort] = useState(savedPort);
  if (savedPort !== shownPort) {
    setShownPort(savedPort);
    setDraft(savedPort);
    setError(null);
  }

  const save = async (runLocalLaya: boolean, port: string) => {
    try {
      await invoke("system_one_save_settings", { runLocalLaya, port });
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };
  const commitPort = () => {
    if (!snapshot || draft === savedPort) return;
    void save(snapshot.runLocalLaya, draft);
  };

  return (
    <section data-settings-anchor={SYSTEM_ONE_ANCHOR} aria-labelledby={headingId} className="pt-4 border-t border-[#30363d] space-y-3">
      <h3 id={headingId} className="flex items-center gap-2 text-xs font-semibold text-white">
        <Cpu className="w-3.5 h-3.5 text-[#58a6ff]" aria-hidden="true" />
        <span>System One</span>
      </h3>
      <div role="group" aria-labelledby={groupId} className="p-3 rounded-md bg-[#0d1117] border border-[#30363d] space-y-3">
        <div id={groupId} className="text-xs font-medium text-[#c9d1d9]">
          Local Laya
        </div>
        <div className="flex items-start gap-2">
          <input
            id={runId}
            type="checkbox"
            checked={snapshot?.runLocalLaya ?? false}
            disabled={!snapshot}
            onChange={(e) => void save(e.target.checked, savedPort)}
            aria-describedby={runDetailId}
            className="mt-0.5 accent-[#58a6ff] cursor-pointer"
          />
          <div className="flex flex-col">
            <label htmlFor={runId} className="text-xs text-[#c9d1d9] cursor-pointer">
              Run laya-serve when Quay starts
            </label>
            <span id={runDetailId} className="text-[11px] text-[#8b949e]">
              Quay uses a laya-serve already on the port and never restarts or stops one it didn't start.
            </span>
          </div>
        </div>
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <label htmlFor={portId} className="text-xs text-[#c9d1d9]">
              Port
            </label>
            <input
              id={portId}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={draft}
              disabled={!snapshot}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitPort}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitPort();
              }}
              aria-invalid={error !== null}
              aria-errormessage={error !== null ? portErrorId : undefined}
              className={`w-20 px-2 py-1 rounded-md bg-[#161b22] border text-xs font-mono text-[#c9d1d9] focus:outline-hidden focus:border-[#58a6ff] ${
                error !== null ? "border-[#f85149]" : "border-[#30363d]"
              }`}
            />
          </div>
          {error !== null && (
            <p id={portErrorId} className="text-[11px] text-[#f85149]">
              {error}
            </p>
          )}
        </div>
        <p role="status" className={`text-[11px] ${statusClass(snapshot)}`}>
          {localLayaStatusLine(snapshot)}
        </p>
      </div>
    </section>
  );
};
