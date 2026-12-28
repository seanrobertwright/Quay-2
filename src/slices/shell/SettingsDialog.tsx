import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ArrowUpCircle,
  Bell,
  Coins,
  Compass,
  FolderOpen,
  Plug,
  Settings,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { PieWire } from "../pie/PieWire.tsx";
import { HistorySettings } from "../conversation-history/HistorySettings.tsx";
import { UsageDataSettings } from "../usage-data/UsageDataSettings.tsx";
import { pieRing } from "../pie/pieRing.ts";
import { SYSTEM_ONE_ANCHOR } from "../system-one/SystemOneSettings.tsx";
import { useDialogFocus, useOverlay } from "../overlay/useOverlay.ts";
import {
  parseSpendLimit,
  shellSetting,
  type AmountEntry,
  type DiscreteShellSetting,
  type SetShellPref,
  type ShellPrefKey,
  type ShellPrefs,
} from "./shellPrefs.ts";

/** The sections in the Settings dialog's left navigation. */
export type SettingsSectionId = "general" | "pie-menu" | "connections" | "quay";

/**
 * A deep-link focus request into the Settings dialog, such as `Ctrl+Shift+B u` for Check for
 * updates or a link to the Antigravity Connect row. `seq` increments so a repeat focuses again.
 */
export interface SettingsFocusRequest {
  target: "connect-antigravity" | "check-for-updates" | "system-one";
  seq: number;
}

interface SettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  prefs: ShellPrefs;
  onSetPref: SetShellPref;
  /** Today's spend in USD, or null before the first read. */
  spendTodayUsd: number | null;
  appVersion: string;
  /** The Connect row for Antigravity, rendered in the Connections section. */
  connectRow: ReactNode;
  /** The System One section, rendered in the Connections section under the Connect row. */
  systemOneSection: ReactNode;
  focusRequest: SettingsFocusRequest | null;
  onOpenTokenSpend: () => void;
  onOpenLogsFolder: () => void;
  onCheckForUpdates: () => void;
  onTestCompletionChime: () => void;
  onTestAttentionChime: () => void;
}

const SECTIONS: readonly { id: SettingsSectionId; label: string; icon: ReactNode }[] = [
  { id: "general", label: "General", icon: <SlidersHorizontal className="w-4 h-4" aria-hidden="true" /> },
  { id: "pie-menu", label: "Pie menu", icon: <Compass className="w-4 h-4" aria-hidden="true" /> },
  { id: "connections", label: "Connections", icon: <Plug className="w-4 h-4" aria-hidden="true" /> },
  { id: "quay", label: "Quay", icon: <Sparkles className="w-4 h-4" aria-hidden="true" /> },
];

const NEXT_KEYS = new Set(["ArrowRight", "ArrowDown"]);
const PREVIOUS_KEYS = new Set(["ArrowLeft", "ArrowUp"]);

/**
 * A choice setting as a radio group: one click picks a value. Arrow keys move to, and pick, the
 * next or previous value, and only the checked value is in the tab order. A checked value with a
 * detail shows it under the group, as that radio's description.
 */
function ChoiceSetting<K extends ShellPrefKey>({
  setting,
  value,
  onSet,
}: {
  setting: DiscreteShellSetting<K>;
  value: ShellPrefs[K];
  onSet: (value: ShellPrefs[K]) => void;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const options = setting.options;
  const checked = Math.max(
    0,
    options.findIndex((option) => option.value === value)
  );
  const swatchOf = setting.swatch;
  const palette = swatchOf !== undefined;
  const detail = options[checked]?.detail;
  const detailId = useId();
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = NEXT_KEYS.has(e.key) ? 1 : PREVIOUS_KEYS.has(e.key) ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = (checked + step + options.length) % options.length;
    onSet(options[next].value);
    buttons.current[next]?.focus();
  };
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-[#c9d1d9]">{setting.label}</div>
      <div
        role="radiogroup"
        aria-label={setting.label}
        className={palette ? "grid grid-cols-2 gap-1.5" : "flex rounded-md border border-[#30363d] bg-[#0d1117] p-0.5"}
      >
        {options.map((option, index) => {
          const isChecked = index === checked;
          const swatch = swatchOf?.(option.value);
          return (
            <button
              key={String(option.value)}
              ref={(el) => {
                buttons.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={isChecked}
              aria-describedby={isChecked && detail ? detailId : undefined}
              tabIndex={isChecked ? 0 : -1}
              onClick={() => onSet(option.value)}
              onKeyDown={onKeyDown}
              className={`min-h-7 flex items-center gap-2 rounded px-2.5 text-xs transition-colors ${
                palette ? "flex-none border" : "flex-1 justify-center"
              } ${
                isChecked
                  ? `bg-[#21262d] text-white ${palette ? "border-[#58a6ff]" : ""}`
                  : `text-[#8b949e] hover:text-[#c9d1d9] ${palette ? "border-[#30363d]" : ""}`
              }`}
            >
              {swatch && <span aria-hidden="true" className="shrink-0 w-3.5 h-3.5 rounded-sm" style={{ background: swatch }} />}
              <span className="truncate">{option.label}</span>
            </button>
          );
        })}
      </div>
      {detail && (
        <div id={detailId} className="text-[11px] text-[#8b949e]">
          {detail}
        </div>
      )}
    </div>
  );
}

/** An on/off setting as one toggle button, named by the setting and pressed while on. */
const ToggleSetting = ({ label, detail, on, onSet }: { label: string; detail?: string; on: boolean; onSet: (on: boolean) => void }) => {
  const detailId = useId();
  return (
    <button
      type="button"
      aria-label={label}
      aria-describedby={detail ? detailId : undefined}
      aria-pressed={on}
      onClick={() => onSet(!on)}
      className="w-full min-h-8 flex items-center gap-3 rounded-md text-left text-xs text-[#c9d1d9] hover:text-white"
    >
      <span className="flex-1 min-w-0 flex flex-col">
        <span className="font-medium text-[#c9d1d9]">{label}</span>
        {detail && (
          <span id={detailId} className="text-[11px] text-[#8b949e]">
            {detail}
          </span>
        )}
      </span>
      <span aria-hidden="true" className={`relative shrink-0 w-8 h-4.5 rounded-full transition-colors ${on ? "bg-[#238636]" : "bg-[#30363d]"}`}>
        <span className={`absolute top-0.5 w-3.5 h-3.5 rounded-full bg-[#e6edf3] transition-all ${on ? "left-4" : "left-0.5"}`} />
      </span>
      <span aria-hidden="true" className="w-6 text-right text-[11px] text-[#8b949e]">
        {on ? "On" : "Off"}
      </span>
    </button>
  );
};

/** A limit as the field shows it: "12.50", or empty for none. */
const amountText = (value: number | null): string => (value === null ? "" : value.toFixed(2));

/**
 * A text field for an optional dollar amount. What is typed is stored when the field loses focus
 * or on Enter, read by `parse`; an entry `parse` refuses is not stored, and the field says why.
 */
const AmountSetting = ({
  label,
  detail,
  value,
  parse,
  onSet,
}: {
  label: string;
  detail: string;
  value: number | null;
  parse: (text: string) => AmountEntry;
  onSet: (value: number | null) => void;
}) => {
  const fieldId = useId();
  const detailId = useId();
  const errorId = useId();
  const [draft, setDraft] = useState(() => amountText(value));
  const [error, setError] = useState<string | null>(null);
  // A value stored from elsewhere replaces what the field shows.
  const [shownValue, setShownValue] = useState(value);
  if (value !== shownValue) {
    setShownValue(value);
    setDraft(amountText(value));
    setError(null);
  }
  const commit = () => {
    const entry = parse(draft);
    if (!entry.ok) {
      setError(entry.error);
      return;
    }
    setError(null);
    if (entry.value !== value) onSet(entry.value);
    else setDraft(amountText(value));
  };
  return (
    <div className="space-y-1.5">
      <label htmlFor={fieldId} className="block text-xs font-medium text-[#c9d1d9]">
        {label}
      </label>
      <p id={detailId} className="text-[11px] text-[#8b949e]">
        {detail}
      </p>
      <div className="flex items-center gap-1.5">
        <span aria-hidden="true" className="text-xs text-[#8b949e]">
          $
        </span>
        <input
          id={fieldId}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="No limit"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
          }}
          aria-describedby={detailId}
          aria-invalid={error !== null}
          aria-errormessage={error !== null ? errorId : undefined}
          className={`w-28 px-2 py-1 rounded-md bg-[#0d1117] border text-xs font-mono text-[#c9d1d9] focus:outline-hidden focus:border-[#58a6ff] ${
            error !== null ? "border-[#f85149]" : "border-[#30363d]"
          }`}
        />
      </div>
      {error !== null && (
        <p id={errorId} className="text-[11px] text-[#f85149]">
          {error}
        </p>
      )}
    </div>
  );
};

interface ActionRowProps {
  label: string;
  detail?: string;
  icon: ReactNode;
  onClick: () => void;
  buttonRef?: (el: HTMLButtonElement | null) => void;
}

const ActionRow = ({ label, detail, icon, onClick, buttonRef }: ActionRowProps) => {
  const detailId = useId();
  return (
    <li>
      <button
        ref={buttonRef}
        type="button"
        onClick={onClick}
        aria-label={label}
        aria-describedby={detail ? detailId : undefined}
        className="w-full min-h-11 flex items-center gap-3 px-3 rounded-md border border-[#30363d] bg-[#0d1117] text-left text-xs text-[#c9d1d9] hover:bg-[#21262d] hover:text-white transition-colors"
      >
        <span className="shrink-0 w-4 h-4 grid place-items-center" aria-hidden="true">
          {icon}
        </span>
        <span className="flex-1 min-w-0 flex flex-col">
          <span className="font-medium truncate">{label}</span>
          {detail && (
            <span id={detailId} className="truncate text-[11px] text-[#8b949e]">
              {detail}
            </span>
          )}
        </span>
      </button>
    </li>
  );
};

/** What the preview pie shows: the ring over a terminal, which fills every wedge but Merge's. */
const PREVIEW_RING = pieRing({ surface: "terminal", terminalId: "", zoomable: true });

const COMPANION_OPENS_ON = shellSetting("companionOpensOn");
const MERGE_UNDO = shellSetting("mergeUndoSeconds");
const CHORD_PREFIX = shellSetting("chordPrefix");
const PIE_PALETTE = shellSetting("piePalette");
const PIE_DELAY = shellSetting("pieDisplayDelayMs");
const CHIME_VOLUME = shellSetting("chimeVolume");
const DAILY_SPEND_LIMIT = shellSetting("dailySpendLimitUsd");

/**
 * The Settings dialog: Quay's app-wide preferences, connections, logs, token spend, and updates.
 * Every preference applies immediately on click or drag.
 */
export const SettingsDialog = ({
  isOpen,
  onClose,
  prefs,
  onSetPref,
  spendTodayUsd,
  appVersion,
  connectRow,
  systemOneSection,
  focusRequest,
  onOpenTokenSpend,
  onOpenLogsFolder,
  onCheckForUpdates,
  onTestCompletionChime,
  onTestAttentionChime,
}: SettingsDialogProps) => {
  const titleId = useId();
  const volumeId = useId();
  const [section, setSection] = useState<SettingsSectionId>("general");
  const [wasOpen, setWasOpen] = useState(isOpen);
  const [handledFocusSeq, setHandledFocusSeq] = useState<number | null>(null);
  const updatesButtonRef = useRef<HTMLButtonElement | null>(null);
  const connectionsRef = useRef<HTMLDivElement | null>(null);

  if (focusRequest && focusRequest.seq !== handledFocusSeq) {
    setHandledFocusSeq(focusRequest.seq);
    setSection(focusRequest.target === "check-for-updates" ? "quay" : "connections");
  } else if (isOpen && !wasOpen && !focusRequest) {
    setSection("general");
  }
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
  }

  const { backdropProps, panelProps } = useOverlay({ isOpen, onClose });
  useDialogFocus(isOpen, panelProps.ref);

  const focusSeq = focusRequest?.seq;
  const focusTarget = focusRequest?.target;
  useEffect(() => {
    if (!isOpen || focusSeq === undefined || !focusTarget) return;
    if (focusTarget === "check-for-updates") {
      updatesButtonRef.current?.focus();
    } else if (focusTarget === "connect-antigravity") {
      connectionsRef.current?.querySelector<HTMLButtonElement>("button[aria-expanded]")?.focus();
    } else if (focusTarget === "system-one") {
      const section = connectionsRef.current?.querySelector<HTMLElement>(`[data-settings-anchor="${SYSTEM_ONE_ANCHOR}"]`);
      section?.scrollIntoView?.({ block: "start" });
      // The choice's checked position is where a radio group takes focus.
      (section?.querySelector<HTMLElement>('input[type="radio"]:checked') ?? section?.querySelector<HTMLElement>("input, button"))?.focus();
    }
  }, [isOpen, focusSeq, focusTarget]);

  if (!isOpen) return null;

  const spendDetail = spendTodayUsd === null ? undefined : `$${spendTodayUsd.toFixed(2)} today`;
  const openSpend = () => {
    onClose();
    onOpenTokenSpend();
  };
  const openUpdates = () => {
    onClose();
    onCheckForUpdates();
  };

  return (
    <div {...backdropProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div
        {...panelProps}
        aria-labelledby={titleId}
        className="focus:outline-hidden w-full max-w-2xl h-[540px] max-h-[85vh] bg-[#161b22] border border-[#30363d] rounded-lg shadow-2xl overflow-hidden flex flex-col text-[#c9d1d9] select-none"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#30363d] flex items-center justify-between bg-[#0d1117]/80 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-md bg-[#58a6ff]/10 text-[#58a6ff] border border-[#58a6ff]/20">
              <Settings className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <h2 id={titleId} className="text-sm font-bold text-white">
                Settings
              </h2>
              <p className="text-[11px] text-[#8b949e]">Quay · every project</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 text-[#8b949e] hover:text-white hover:bg-[#21262d] rounded-md transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Two-column body */}
        <div className="flex-1 min-h-0 flex">
          <nav
            aria-label="Settings sections"
            className="w-44 shrink-0 border-r border-[#30363d] bg-[#0d1117]/60 p-2 space-y-1 overflow-y-auto"
          >
            {SECTIONS.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => setSection(item.id)}
                  className={`w-full min-h-9 flex items-center gap-2.5 px-2.5 rounded-md text-left text-xs font-medium transition-colors ${
                    active
                      ? "bg-[#21262d] text-white"
                      : "text-[#8b949e] hover:bg-[#161b22] hover:text-[#c9d1d9]"
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex-1 min-w-0 overflow-y-auto p-5 space-y-5">
            {section === "general" && (
              <>
                <HistorySettings />
                <ChoiceSetting
                  setting={COMPANION_OPENS_ON}
                  value={prefs.companionOpensOn}
                  onSet={(value) => onSetPref("companionOpensOn", value)}
                />
                <ChoiceSetting
                  setting={MERGE_UNDO}
                  value={prefs.mergeUndoSeconds}
                  onSet={(value) => onSetPref("mergeUndoSeconds", value)}
                />
                <ChoiceSetting
                  setting={CHORD_PREFIX}
                  value={prefs.chordPrefix}
                  onSet={(value) => onSetPref("chordPrefix", value)}
                />
                <div className="pt-4 border-t border-[#30363d]">
                  <ToggleSetting
                    label="Status bar"
                    detail="Shows the selected project, branch, waiting count, Archon health, System One, and today's spend at the bottom of the window"
                    on={prefs.statusBar}
                    onSet={(on) => onSetPref("statusBar", on)}
                  />
                </div>

                <div className="pt-4 border-t border-[#30363d]">
                  <AmountSetting
                    label={DAILY_SPEND_LIMIT.label}
                    detail="Today's Claude spend (UTC) turns amber at 80% of it and red at it, and the first time each day it reaches the limit an alert joins Waiting on you with a chime. Leave it empty for no limit."
                    value={prefs.dailySpendLimitUsd}
                    parse={parseSpendLimit}
                    onSet={(value) => onSetPref("dailySpendLimitUsd", value)}
                  />
                </div>

                <div className="pt-4 border-t border-[#30363d] space-y-3">
                  <h3 className="flex items-center gap-2 text-xs font-semibold text-white">
                    <Bell className="w-3.5 h-3.5 text-[#d29922]" aria-hidden="true" />
                    <span>Sound</span>
                  </h3>
                  <ToggleSetting
                    label="Sound chime"
                    detail="Plays when an agent turn completes or asks for input"
                    on={prefs.soundChime}
                    onSet={(on) => onSetPref("soundChime", on)}
                  />
                  {prefs.soundChime && (
                    <div className="p-3 rounded-md bg-[#0d1117] border border-[#30363d] space-y-3">
                      <div className="flex items-center gap-3">
                        <label htmlFor={volumeId} className="text-xs text-[#8b949e] shrink-0">
                          Chime volume
                        </label>
                        <input
                          id={volumeId}
                          type="range"
                          min={CHIME_VOLUME.min}
                          max={CHIME_VOLUME.max}
                          step={CHIME_VOLUME.step}
                          value={prefs.chimeVolume}
                          onChange={(e) => onSetPref("chimeVolume", parseFloat(e.target.value))}
                          className="flex-1 accent-[#58a6ff] cursor-pointer"
                        />
                        <span className="font-mono text-[11px] text-[#c9d1d9] w-9 text-right">
                          {Math.round(prefs.chimeVolume * 100)}%
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={onTestCompletionChime}
                          className="px-2.5 py-1 rounded bg-[#21262d] hover:bg-[#30363d] text-[#58a6ff] hover:text-white text-[11px] font-medium border border-[#30363d] transition-colors"
                        >
                          Test completion chime
                        </button>
                        <button
                          type="button"
                          onClick={onTestAttentionChime}
                          className="px-2.5 py-1 rounded bg-[#21262d] hover:bg-[#30363d] text-[#d29922] hover:text-white text-[11px] font-medium border border-[#30363d] transition-colors"
                        >
                          Test attention ping
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {section === "pie-menu" && (
              <>
                <div className="flex justify-center py-1">
                  <PieWire
                    as="preview"
                    label="Pie preview"
                    ring={PREVIEW_RING}
                    palette={prefs.piePalette}
                    labelOutline={prefs.pieLabelOutline}
                    aimed={null}
                    className="w-[200px] h-[200px]"
                  />
                </div>
                <ChoiceSetting
                  setting={PIE_PALETTE}
                  value={prefs.piePalette}
                  onSet={(value) => onSetPref("piePalette", value)}
                />
                <ToggleSetting
                  label="Pie label outline"
                  on={prefs.pieLabelOutline}
                  onSet={(on) => onSetPref("pieLabelOutline", on)}
                />
                <ChoiceSetting
                  setting={PIE_DELAY}
                  value={prefs.pieDisplayDelayMs}
                  onSet={(value) => onSetPref("pieDisplayDelayMs", value)}
                />
              </>
            )}

            {/* Keep Connections mounted while the dialog is open so switching sections does not
                remount AntigravityRow and re-trigger an already-handled openRequest. */}
            <div ref={connectionsRef} hidden={section !== "connections"} className="space-y-3">
              <p className="text-xs text-[#8b949e]">
                Connect external agent CLIs that need a static MCP relay entry to reach Quay.
              </p>
              {connectRow}
              {systemOneSection}
            </div>

            {section === "quay" && (
              <>
                <ul className="space-y-2">
                  <ActionRow
                    label="Token spend"
                    detail={spendDetail}
                    icon={<Coins className="w-4 h-4 text-[#e3b341]" />}
                    onClick={openSpend}
                  />
                  <ActionRow
                    label="Logs folder"
                    detail="Quay's log files and crash.log, beside the surface record"
                    icon={<FolderOpen className="w-4 h-4 text-[#8b949e]" />}
                    onClick={onOpenLogsFolder}
                  />
                  <ActionRow
                    label="Check for updates"
                    detail={`Quay v${appVersion}`}
                    icon={<ArrowUpCircle className="w-4 h-4 text-[#58a6ff]" />}
                    onClick={openUpdates}
                    buttonRef={(el) => {
                      updatesButtonRef.current = el;
                    }}
                  />
                </ul>
                <UsageDataSettings />
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
