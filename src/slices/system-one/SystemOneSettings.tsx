// The System One section of Settings › Connections. This first part holds the Local Laya group:
// "Run laya-serve when Quay starts", Command, Port, Models, and a status line read out as it changes.
import { useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Cpu } from "lucide-react";

import { SYSTEM_ONE_TONE_CLASS, systemOneStateView } from "./status.ts";
import type { SystemOneSnapshot } from "./types.ts";

/** The `data-settings-anchor` `SettingsDialog` scrolls to for a request to open Settings at System One. */
export const SYSTEM_ONE_ANCHOR = "system-one";

/** The Local Laya status line for `snapshot`, saying what Quay sees on the port. */
export function localLayaStatusLine(snapshot: SystemOneSnapshot | null): string {
  return snapshot ? systemOneStateView(snapshot.local, snapshot.port).settingsLine : "Reading…";
}

/** The Local Laya status line's colour, the same tone as the status bar item's dot. */
function statusClass(snapshot: SystemOneSnapshot | null): string {
  return SYSTEM_ONE_TONE_CLASS[snapshot ? systemOneStateView(snapshot.local, snapshot.port).tone : "grey"].text;
}

/** The Local Laya settings as `system_one_save_settings` takes them: the text fields as typed. */
interface LocalLayaFields {
  runLocalLaya: boolean;
  command: string;
  port: string;
  models: string;
}

type TextFieldName = "command" | "port" | "models";

/** The saved settings, as the fields show them. */
function savedFields(snapshot: SystemOneSnapshot | null): LocalLayaFields {
  return {
    runLocalLaya: snapshot?.runLocalLaya ?? false,
    command: snapshot?.command ?? "",
    port: snapshot ? String(snapshot.port) : "",
    models: snapshot?.models ?? "",
  };
}

interface TextFieldProps {
  label: string;
  /** The saved value; a new one replaces what the field shows. */
  saved: string;
  disabled: boolean;
  /** The backend's refusal of the last value saved from this field. */
  error: string | null;
  /** Marks the field as needing attention without an error of its own. */
  flagged?: boolean;
  /** A short hint read with the field. */
  hint?: string;
  /** Another element's id that describes the field too. */
  alsoDescribedBy?: string;
  inputClassName: string;
  inputMode?: "numeric";
  onCommit: (value: string) => void;
}

/** A text field saved on Enter or on leaving it, when its value differs from the saved one. */
const TextField = ({ label, saved, disabled, error, flagged, hint, alsoDescribedBy, inputClassName, inputMode, onCommit }: TextFieldProps) => {
  const id = useId();
  const hintId = useId();
  const errorId = useId();
  const [draft, setDraft] = useState(saved);
  const [shown, setShown] = useState(saved);
  if (saved !== shown) {
    setShown(saved);
    setDraft(saved);
  }
  const commit = () => {
    if (!disabled && draft !== saved) onCommit(draft);
  };
  const invalid = error !== null || flagged === true;
  const describedBy = [hint ? hintId : null, alsoDescribedBy ?? null].filter(Boolean).join(" ") || undefined;

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="w-16 shrink-0 text-xs text-[#c9d1d9]">
          {label}
        </label>
        <input
          id={id}
          type="text"
          inputMode={inputMode}
          autoComplete="off"
          spellCheck={false}
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
          }}
          aria-invalid={invalid}
          aria-errormessage={error !== null ? errorId : undefined}
          aria-describedby={describedBy}
          className={`px-2 py-1 rounded-md bg-[#161b22] border text-xs font-mono text-[#c9d1d9] focus:outline-hidden focus:border-[#58a6ff] ${inputClassName} ${
            invalid ? "border-[#f85149]" : "border-[#30363d]"
          }`}
        />
      </div>
      {hint && (
        <p id={hintId} className="pl-[4.5rem] text-[11px] text-[#8b949e]">
          {hint}
        </p>
      )}
      {error !== null && (
        <p id={errorId} className="pl-[4.5rem] text-[11px] text-[#f85149]">
          {error}
        </p>
      )}
    </div>
  );
};

export const SystemOneSettings = ({ snapshot }: { snapshot: SystemOneSnapshot | null }) => {
  const headingId = useId();
  const groupId = useId();
  const runId = useId();
  const runDetailId = useId();
  const statusId = useId();
  const saved = savedFields(snapshot);
  const [error, setError] = useState<{ field: TextFieldName; message: string } | null>(null);
  const notFound = snapshot?.local.kind === "not-found";

  const save = async (fields: LocalLayaFields, from: TextFieldName | null) => {
    try {
      await invoke("system_one_save_settings", { ...fields });
      setError(null);
    } catch (e) {
      setError(from ? { field: from, message: String(e) } : null);
    }
  };
  const errorFor = (field: TextFieldName) => (error?.field === field ? error.message : null);
  const commit = (field: TextFieldName) => (value: string) => void save({ ...saved, [field]: value }, field);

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
            checked={saved.runLocalLaya}
            disabled={!snapshot}
            onChange={(e) => void save({ ...saved, runLocalLaya: e.target.checked }, null)}
            aria-describedby={runDetailId}
            className="mt-0.5 accent-[#58a6ff] cursor-pointer"
          />
          <div className="flex flex-col">
            <label htmlFor={runId} className="text-xs text-[#c9d1d9] cursor-pointer">
              Run laya-serve when Quay starts
            </label>
            <span id={runDetailId} className="text-[11px] text-[#8b949e]">
              With the port free, Quay starts its own and stops it when Quay exits or this is turned off. Quay uses a
              laya-serve already on the port and never restarts or stops one it didn't start.
            </span>
          </div>
        </div>
        <TextField
          label="Command"
          saved={saved.command}
          disabled={!snapshot}
          error={errorFor("command")}
          flagged={notFound}
          hint="Program path and arguments. Empty runs laya-serve from PATH."
          alsoDescribedBy={notFound ? statusId : undefined}
          inputClassName="flex-1 min-w-0"
          onCommit={commit("command")}
        />
        <TextField
          label="Port"
          saved={saved.port}
          disabled={!snapshot}
          error={errorFor("port")}
          inputClassName="w-20"
          inputMode="numeric"
          onCommit={commit("port")}
        />
        <TextField
          label="Models"
          saved={saved.models}
          disabled={!snapshot}
          error={errorFor("models")}
          hint="A comma list, such as english. Empty uses laya-serve's default set."
          inputClassName="flex-1 min-w-0"
          onCommit={commit("models")}
        />
        <p id={statusId} role="status" className={`text-[11px] ${statusClass(snapshot)}`}>
          {localLayaStatusLine(snapshot)}
        </p>
      </div>
    </section>
  );
};
