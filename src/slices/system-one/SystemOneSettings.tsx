// The System One section of Settings › Connections, from top to bottom: the System One choice, the
// Local Laya group ("Run laya-serve when Quay starts", the Port, and a status line read out as it
// changes), and the Hosted Jev group (a write-only key field, a status line, Check now, Remove key).
// The Jev key only ever travels from here to the backend; no reply brings it back.
import { useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Cpu } from "lucide-react";

import { SYSTEM_ONE_TONE_CLASS, jevKeyView, systemOneStateView } from "./status.ts";
import type { JevKeyState, SystemOneChoice, SystemOneSnapshot } from "./types.ts";

/** The System One choice's positions, in the order the radio group shows them. */
const CHOICES: { value: SystemOneChoice; label: string; detail: string }[] = [
  { value: "local-only", label: "Local only", detail: "Only the local Laya answers. No text and no key leave this machine." },
  { value: "local-first", label: "Local first", detail: "The local Laya answers; Jev answers only while it is unavailable." },
  { value: "hosted-first", label: "Hosted first", detail: "Jev answers; the local Laya answers only while Jev is unavailable." },
];

/** Whether Quay knows a Jev key is stored, so the field offers to replace it. */
function keyIsSet(key: JevKeyState): boolean {
  return key.kind === "valid" || key.kind === "rejected" || key.kind === "not-checked" || key.kind === "saved";
}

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

  const choice = snapshot?.choice ?? "local-only";
  const choiceGroupId = useId();
  const choiceName = useId();
  const choiceErrorId = useId();
  const [choiceError, setChoiceError] = useState<string | null>(null);

  const save = async (runLocalLaya: boolean, port: string) => {
    try {
      await invoke("system_one_save_settings", { runLocalLaya, port, choice });
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };
  const commitPort = () => {
    if (!snapshot || draft === savedPort) return;
    void save(snapshot.runLocalLaya, draft);
  };
  const pickChoice = async (picked: SystemOneChoice) => {
    if (!snapshot) return;
    try {
      await invoke("system_one_save_settings", { runLocalLaya: snapshot.runLocalLaya, port: savedPort, choice: picked });
      setChoiceError(null);
    } catch (e) {
      setChoiceError(String(e));
    }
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
      <HostedJev snapshot={snapshot} />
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
            placeholder={keyIsSet(key) ? "Key set · type to replace" : "Paste a Jev key"}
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
            className="px-2 py-1 rounded-md border border-[#30363d] text-xs text-[#c9d1d9] hover:bg-[#21262d] disabled:opacity-50 disabled:cursor-not-allowed"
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
          className="px-2 py-1 rounded-md border border-[#30363d] text-xs text-[#c9d1d9] hover:bg-[#21262d] disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Check now
        </button>
        <button
          type="button"
          disabled={!snapshot}
          onClick={() => void run("system_one_remove_key")}
          className="px-2 py-1 rounded-md border border-[#30363d] text-xs text-[#c9d1d9] hover:bg-[#21262d] disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Remove key
        </button>
      </div>
    </div>
  );
};
