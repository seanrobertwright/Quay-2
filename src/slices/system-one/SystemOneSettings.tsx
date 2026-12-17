// The System One section of Settings › Connections, from top to bottom: the System One choice, the
// Local Laya group ("Run laya-serve when Quay starts", Command, Port, Models, a status line read
// out as it changes, the Log link to the logs folder, and after a failure the server's last error
// lines), and the Hosted Jev group (a write-only key field, a status line, Check now,
// Remove key). The Jev key only ever travels from here to the backend; no reply brings it back.
import { useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Cpu } from "lucide-react";

import { SYSTEM_ONE_TONE_CLASS, jevKeyView, systemOneStateView } from "./status.ts";
import type { SystemOneChoice, SystemOneSnapshot } from "./types.ts";

/** The System One choice's positions, in the order the radio group shows them. */
const CHOICES: { value: SystemOneChoice; label: string; detail: string }[] = [
  { value: "local-only", label: "Local only", detail: "Only the local Laya answers. No text and no key leave this machine." },
  { value: "local-first", label: "Local first", detail: "The local Laya answers; Jev answers only while it is unavailable." },
  { value: "hosted-first", label: "Hosted first", detail: "Jev answers; the local Laya answers only while Jev is unavailable." },
];

/** The Hosted Jev group's buttons. */
const BUTTON_CLASS =
  "px-2 py-1 rounded-md border border-[#30363d] text-xs text-[#c9d1d9] hover:bg-[#21262d] disabled:opacity-50 disabled:cursor-not-allowed";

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

/** The System One settings as `system_one_save_settings` takes them: the text fields as typed. */
interface SystemOneFields {
  runLocalLaya: boolean;
  command: string;
  port: string;
  models: string;
  choice: SystemOneChoice;
}

type TextFieldName = "command" | "port" | "models";

/** The saved settings, as the fields show them. */
function savedFields(snapshot: SystemOneSnapshot | null): SystemOneFields {
  return {
    runLocalLaya: snapshot?.runLocalLaya ?? false,
    command: snapshot?.command ?? "",
    port: snapshot ? String(snapshot.port) : "",
    models: snapshot?.models ?? "",
    choice: snapshot?.choice ?? "local-only",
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
  const gaveUp = snapshot?.local.kind === "gave-up";
  const [restartError, setRestartError] = useState<string | null>(null);
  const restart = async () => {
    try {
      await invoke("system_one_restart");
      setRestartError(null);
    } catch (e) {
      setRestartError(String(e));
    }
  };

  const choice = saved.choice;
  const choiceGroupId = useId();
  const choiceName = useId();
  const choiceErrorId = useId();
  const [choiceError, setChoiceError] = useState<string | null>(null);

  /** Saves the settings, showing a refusal beside the control that made the change. */
  const save = async (fields: SystemOneFields, from: TextFieldName | "choice" | null) => {
    try {
      await invoke("system_one_save_settings", { ...fields });
      setError(null);
      setChoiceError(null);
    } catch (e) {
      if (from === "choice") setChoiceError(String(e));
      else setError(from ? { field: from, message: String(e) } : null);
    }
  };
  const errorFor = (field: TextFieldName) => (error?.field === field ? error.message : null);
  const commit = (field: TextFieldName) => (value: string) => void save({ ...saved, [field]: value }, field);
  const pickChoice = async (picked: SystemOneChoice) => {
    if (!snapshot) return;
    await save({ ...saved, choice: picked }, "choice");
  };

  return (
    <section data-settings-anchor={SYSTEM_ONE_ANCHOR} aria-labelledby={headingId} className="pt-4 border-t border-[#30363d] space-y-3">
      <h3 id={headingId} className="flex items-center gap-2 text-xs font-semibold text-white">
        <Cpu className="w-3.5 h-3.5 text-[#58a6ff]" aria-hidden="true" />
        <span>System One</span>
      </h3>
      <div
        role="radiogroup"
        aria-labelledby={choiceGroupId}
        aria-invalid={choiceError !== null}
        aria-errormessage={choiceError !== null ? choiceErrorId : undefined}
        className="space-y-1.5"
      >
        <div id={choiceGroupId} className="text-xs font-medium text-[#c9d1d9]">
          System One choice
        </div>
        {CHOICES.map((option) => (
          <ChoiceOption
            key={option.value}
            option={option}
            name={choiceName}
            checked={choice === option.value}
            disabled={!snapshot}
            onPick={pickChoice}
          />
        ))}
        {choiceError !== null && (
          <p id={choiceErrorId} className="text-[11px] text-[#f85149]">
            {choiceError}
          </p>
        )}
      </div>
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
              With the port free, Quay starts its own, restarts it a few times if it fails, and stops it when
              Quay exits or this is turned off. Quay uses a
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
        <div className="flex items-start gap-2">
          <p id={statusId} role="status" className={`flex-1 text-[11px] ${statusClass(snapshot)}`}>
            {localLayaStatusLine(snapshot)}
          </p>
          <LogLink />
        </div>
        {gaveUp && (
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void restart()} className={BUTTON_CLASS}>
              Restart
            </button>
            {restartError !== null && <span className="text-[11px] text-[#f85149]">{restartError}</span>}
          </div>
        )}
        {snapshot && snapshot.lastErrors.length > 0 && <LastErrorLines lines={snapshot.lastErrors} />}
      </div>
      <HostedJev snapshot={snapshot} />
    </section>
  );
};

/** The Log link: opens Quay's logs folder, which holds laya-serve.log. */
const LogLink = () => {
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    try {
      await invoke("open_logs_folder");
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <div className="flex flex-col items-end">
      <button
        type="button"
        title="Open the logs folder, which holds laya-serve.log"
        onClick={() => void open()}
        aria-describedby={error !== null ? errorId : undefined}
        className="text-[11px] text-[#58a6ff] underline hover:text-[#79c0ff]"
      >
        Log
      </button>
      {error !== null && (
        <p id={errorId} className="text-[11px] text-[#f85149]">
          {error}
        </p>
      )}
    </div>
  );
};

/** The last lines a server Quay started wrote to stderr before it failed, oldest first. */
const LastErrorLines = ({ lines }: { lines: string[] }) => {
  const labelId = useId();
  return (
    <section aria-labelledby={labelId} className="space-y-1">
      <div id={labelId} className="text-[11px] text-[#c9d1d9]">
        Last error lines
      </div>
      <pre className="p-2 rounded-md bg-[#161b22] border border-[#30363d] text-[11px] font-mono text-[#c9d1d9] whitespace-pre-wrap break-all">
        {lines.join("\n")}
      </pre>
    </section>
  );
};

/** One position of the System One choice: a radio with its label and a line on what it means. */
const ChoiceOption = ({
  option,
  name,
  checked,
  disabled,
  onPick,
}: {
  option: (typeof CHOICES)[number];
  name: string;
  checked: boolean;
  disabled: boolean;
  onPick: (choice: SystemOneChoice) => Promise<void>;
}) => {
  const id = useId();
  const detailId = useId();
  return (
    <div className="flex items-start gap-2">
      <input
        id={id}
        type="radio"
        name={name}
        value={option.value}
        checked={checked}
        disabled={disabled}
        onChange={() => void onPick(option.value)}
        aria-describedby={detailId}
        className="mt-0.5 accent-[#58a6ff] cursor-pointer"
      />
      <div className="flex flex-col">
        <label htmlFor={id} className="text-xs text-[#c9d1d9] cursor-pointer">
          {option.label}
        </label>
        <span id={detailId} className="text-[11px] text-[#8b949e]">
          {option.detail}
        </span>
      </div>
    </div>
  );
};

/** The Hosted Jev group: the write-only key field, the key's status line, Check now and Remove key. */
const HostedJev = ({ snapshot }: { snapshot: SystemOneSnapshot | null }) => {
  const groupId = useId();
  const fieldId = useId();
  const detailId = useId();
  const errorId = useId();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const key = snapshot?.jevKey ?? { kind: "not-read" };
  const view = jevKeyView(key);
  const allowsHosted = snapshot !== null && snapshot.choice !== "local-only";

  const run = async (command: string, args?: Record<string, unknown>) => {
    try {
      await invoke(command, args);
      setError(null);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  };
  const saveKey = async () => {
    if (!snapshot) return;
    // The typed key goes to the backend and is dropped from the field whatever the answer, so it
    // never lingers in the page.
    const typed = draft;
    setDraft("");
    await run("system_one_save_key", { key: typed });
  };

  return (
    <div role="group" aria-labelledby={groupId} className="p-3 rounded-md bg-[#0d1117] border border-[#30363d] space-y-3">
      <div id={groupId} className="text-xs font-medium text-[#c9d1d9]">
        Hosted Jev
      </div>
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <label htmlFor={fieldId} className="text-xs text-[#c9d1d9]">
            Jev key
          </label>
          <input
            id={fieldId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            disabled={!snapshot}
            placeholder={view.stored ? "Key set · type to replace" : "Paste a Jev key"}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void saveKey();
            }}
            aria-describedby={detailId}
            aria-invalid={error !== null}
            aria-errormessage={error !== null ? errorId : undefined}
            className={`flex-1 min-w-0 px-2 py-1 rounded-md bg-[#161b22] border text-xs font-mono text-[#c9d1d9] focus:outline-hidden focus:border-[#58a6ff] ${
              error !== null ? "border-[#f85149]" : "border-[#30363d]"
            }`}
          />
          <button
            type="button"
            disabled={!snapshot || draft === ""}
            onClick={() => void saveKey()}
            className={BUTTON_CLASS}
          >
            Save key
          </button>
        </div>
        <span id={detailId} className="block text-[11px] text-[#8b949e]">
          Kept in Windows Credential Manager. Quay never shows it again and sends it only to api.typesafe.ai.
        </span>
        {error !== null && (
          <p id={errorId} className="text-[11px] text-[#f85149]">
            {error}
          </p>
        )}
      </div>
      <p role="status" className={`text-[11px] ${SYSTEM_ONE_TONE_CLASS[view.tone].text}`}>
        {view.settingsLine}
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={!allowsHosted || key.kind === "checking"}
          onClick={() => void run("system_one_check_key")}
          className={BUTTON_CLASS}
        >
          Check now
        </button>
        <button
          type="button"
          disabled={!snapshot}
          onClick={() => void run("system_one_remove_key")}
          className={BUTTON_CLASS}
        >
          Remove key
        </button>
      </div>
    </div>
  );
};
