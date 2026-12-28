// The shell's own preferences: the Settings dialog's app-wide settings. They are kept in
// the WebView's `localStorage`, so per machine and for every project, and each is validated as it
// is read: a missing or unknown stored value reads as the setting's default.
import { OPENS_ON_KEY, type CompanionOpensOn, type PrefsStorage } from "../companion/companionPrefs.ts";
import { PIE_PALETTES, paletteColors, type PiePaletteId } from "../pie/piePalettes.ts";
import { CHORD_PREFIXES, DEFAULT_CHORD_PREFIX, type ChordPrefixId } from "../workspace/chordPrefix.ts";

/** Every shell preference's current value. */
export interface ShellPrefs {
  piePalette: PiePaletteId;
  pieLabelOutline: boolean;
  /** How long a held button waits before the pie draws, in ms; 0 is None. */
  pieDisplayDelayMs: 0 | 150 | 300;
  /** How long a Merge waits, with Cancel, before it runs, in s; 0 is Off. */
  mergeUndoSeconds: 0 | 3 | 5 | 10;
  companionOpensOn: CompanionOpensOn;
  /** The key combination that starts a chord. */
  chordPrefix: ChordPrefixId;
  /** Whether the full-width status bar along the bottom of the window is shown. */
  statusBar: boolean;
  soundChime: boolean;
  /** Master volume for turn completion and attention chimes, 0 to 1. */
  chimeVolume: number;
  /** Today's Claude spend that turns the status bar red and raises the day's spend alert, in USD; null is no limit. */
  dailySpendLimitUsd: number | null;
}

export type ShellPrefKey = keyof ShellPrefs;

/** Stores `value` for the setting `key`; the one signature every caller that sets a preference takes. */
export type SetShellPref = <K extends ShellPrefKey>(key: K, value: ShellPrefs[K]) => void;

/** One value a setting can take, as the Settings dialog and the palette name it. */
export interface PrefOption<V> {
  value: V;
  label: string;
  /** What picking this value means: under the setting while it is picked, and on its palette command. */
  detail?: string;
}

interface ShellSettingBase<K extends ShellPrefKey> {
  key: K;
  label: string;
  storageKey: string;
  defaultValue: ShellPrefs[K];
}

/** A discrete shell setting: "choice" shows as radio buttons, "toggle" as an on/off switch. */
export interface DiscreteShellSetting<K extends ShellPrefKey = ShellPrefKey> extends ShellSettingBase<K> {
  kind: "choice" | "toggle";
  options: readonly PrefOption<ShellPrefs[K]>[];
  /**
   * The CSS background of the swatch each value's radio shows. A choice with swatches lays its
   * radios out as a grid of swatch buttons.
   */
  swatch?: (value: ShellPrefs[K]) => string;
}

/** A bounded numeric shell setting, validated and clamped to `[min, max]`. */
export interface RangeShellSetting<K extends ShellPrefKey = ShellPrefKey> extends ShellSettingBase<K> {
  kind: "range";
  min: number;
  max: number;
  step: number;
}

/**
 * An optional amount of money, typed in by the operator: a positive number of dollars up to `max`
 * with at most two decimals, or no amount at all (null), which is its default.
 */
export interface AmountShellSetting<K extends ShellPrefKey = ShellPrefKey> extends ShellSettingBase<K> {
  kind: "amount";
  max: number;
}

/** One shell setting: its name, where it is stored, the values it takes and its default. */
export type ShellSetting<K extends ShellPrefKey = ShellPrefKey> =
  | DiscreteShellSetting<K>
  | RangeShellSetting<K>
  | AmountShellSetting<K>;

type SettingTable = {
  piePalette: DiscreteShellSetting<"piePalette">;
  pieLabelOutline: DiscreteShellSetting<"pieLabelOutline">;
  pieDisplayDelayMs: DiscreteShellSetting<"pieDisplayDelayMs">;
  mergeUndoSeconds: DiscreteShellSetting<"mergeUndoSeconds">;
  companionOpensOn: DiscreteShellSetting<"companionOpensOn">;
  chordPrefix: DiscreteShellSetting<"chordPrefix">;
  statusBar: DiscreteShellSetting<"statusBar">;
  soundChime: DiscreteShellSetting<"soundChime">;
  chimeVolume: RangeShellSetting<"chimeVolume">;
  dailySpendLimitUsd: AmountShellSetting<"dailySpendLimitUsd">;
};

const SPECTRUM_SWATCH = "linear-gradient(90deg,hsl(170,100%,62%),hsl(260,100%,62%),hsl(350,100%,62%),hsl(80,100%,62%))";

/** A pie palette's swatch: Spectrum's hues, else its two colours side by side. */
function paletteSwatch(id: PiePaletteId): string {
  if (id === "spectrum") return SPECTRUM_SWATCH;
  const [a, b] = paletteColors(id);
  return `linear-gradient(90deg,${a} 50%,${b} 50%)`;
}

const ON_OFF = [
  { value: true, label: "On" },
  { value: false, label: "Off" },
] as const;

// The table's key order is the order the command palette lists preferences.
const SETTINGS: SettingTable = {
  piePalette: {
    key: "piePalette",
    label: "Pie palette",
    storageKey: "quay_pie_palette",
    kind: "choice",
    options: PIE_PALETTES.map((p) => ({ value: p.id, label: p.label })),
    defaultValue: "spectrum",
    swatch: paletteSwatch,
  },
  pieLabelOutline: {
    key: "pieLabelOutline",
    label: "Pie label outline",
    storageKey: "quay_pie_label_outline",
    kind: "toggle",
    options: ON_OFF,
    defaultValue: true,
  },
  pieDisplayDelayMs: {
    key: "pieDisplayDelayMs",
    label: "Pie display delay",
    storageKey: "quay_pie_display_delay_ms",
    kind: "choice",
    options: [
      { value: 0, label: "None" },
      { value: 150, label: "150 ms" },
      { value: 300, label: "300 ms" },
    ],
    defaultValue: 150,
  },
  mergeUndoSeconds: {
    key: "mergeUndoSeconds",
    label: "Merge undo window",
    storageKey: "quay_merge_undo_seconds",
    kind: "choice",
    options: [
      { value: 0, label: "Off" },
      { value: 3, label: "3 s" },
      { value: 5, label: "5 s" },
      { value: 10, label: "10 s" },
    ],
    defaultValue: 5,
  },
  companionOpensOn: {
    key: "companionOpensOn",
    label: "Companion opens on",
    // Shared with the companion, which reads the setting when it picks its first view.
    storageKey: OPENS_ON_KEY,
    kind: "choice",
    options: [
      { value: "pull-request", label: "Pull request" },
      { value: "ticket", label: "Ticket" },
      { value: "activity", label: "Activity" },
    ],
    defaultValue: "pull-request",
  },
  chordPrefix: {
    key: "chordPrefix",
    label: "Chord prefix",
    storageKey: "quay_chord_prefix",
    kind: "choice",
    options: CHORD_PREFIXES.map((prefix) => ({ value: prefix.id, label: prefix.label, detail: prefix.detail })),
    defaultValue: DEFAULT_CHORD_PREFIX,
  },
  statusBar: {
    key: "statusBar",
    label: "Status bar",
    storageKey: "quay_status_bar",
    kind: "toggle",
    options: ON_OFF,
    defaultValue: true,
  },
  soundChime: {
    key: "soundChime",
    label: "Sound chime",
    // Shared with the chime player, which reads it before each chime.
    storageKey: "quay_chime_enabled",
    kind: "toggle",
    options: ON_OFF,
    defaultValue: true,
  },
  chimeVolume: {
    key: "chimeVolume",
    label: "Chime volume",
    // Shared with the chime player, which reads it before each chime.
    storageKey: "quay_chime_volume",
    kind: "range",
    min: 0.05,
    max: 1,
    step: 0.05,
    defaultValue: 0.3,
  },
  dailySpendLimitUsd: {
    key: "dailySpendLimitUsd",
    label: "Daily spend limit",
    storageKey: "quay_daily_spend_limit_usd",
    kind: "amount",
    max: 1_000_000,
    defaultValue: null,
  },
};

/** The shell settings, in the order the command palette lists them. */
export const SHELL_SETTINGS: readonly ShellSetting[] = Object.values(SETTINGS) as ShellSetting[];

/** The setting `key` names. */
export function shellSetting<K extends ShellPrefKey>(key: K): SettingTable[K] {
  return SETTINGS[key];
}

/** A setting's value as it is stored: its value as a string. */
const stored = (value: ShellPrefs[ShellPrefKey]): string => String(value);

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** What the operator typed for an amount, read: its value (null for none), or why it can't be one. */
export type AmountEntry = { ok: true; value: number | null } | { ok: false; error: string };

// Dollars with at most two decimals and an optional leading "$": no signs, exponents or separators.
const DOLLARS = /^\$?\s*(\d+(?:\.\d{1,2})?|\.\d{1,2})$/;

/** Reads `text` as an amount for `setting`: empty is no amount; anything else must be dollars in (0, max]. */
function parseAmount(setting: AmountShellSetting, text: string): AmountEntry {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  const match = DOLLARS.exec(trimmed);
  if (!match) return { ok: false, error: "Enter an amount in dollars, such as 25 or 12.50" };
  const value = Number(match[1]);
  if (!(value > 0)) return { ok: false, error: "Enter an amount above $0, or leave it empty for no limit" };
  if (value > setting.max) return { ok: false, error: `Enter at most $${setting.max.toLocaleString("en-US")}` };
  return { ok: true, value };
}

/** Whether `value` is an amount `setting` takes: null, or a finite number in (0, max]. */
const takesAmount = (setting: AmountShellSetting, value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isFinite(value) && value > 0 && value <= setting.max);

/** Reads what the operator typed for the daily spend limit; empty is no limit. */
export function parseSpendLimit(text: string): AmountEntry {
  return parseAmount(SETTINGS.dailySpendLimitUsd, text);
}

function readSetting<K extends ShellPrefKey>(storage: PrefsStorage, setting: ShellSetting<K>): ShellPrefs[K] {
  const raw = storage.getItem(setting.storageKey);
  if (setting.kind === "amount") {
    const entry = raw === null ? null : parseAmount(setting, raw);
    return (entry?.ok ? entry.value : setting.defaultValue) as ShellPrefs[K];
  }
  if (setting.kind === "range") {
    if (raw === null || raw.trim() === "") return setting.defaultValue;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return setting.defaultValue;
    return clamp(parsed, setting.min, setting.max) as ShellPrefs[K];
  }
  const match = setting.options.find((option) => stored(option.value) === raw);
  return match ? match.value : setting.defaultValue;
}

/** Every shell preference in `storage`; a missing or unknown value reads as its default. */
export function readShellPrefs(storage: PrefsStorage): ShellPrefs {
  // SETTINGS is keyed by every ShellPrefKey, so the entries cover the whole of ShellPrefs.
  return Object.fromEntries(SHELL_SETTINGS.map((setting) => [setting.key, readSetting(storage, setting)])) as unknown as ShellPrefs;
}

/** Stores `value` for the setting `key`. A value the setting does not take is not stored. */
export function writeShellPref<K extends ShellPrefKey>(storage: PrefsStorage, key: K, value: ShellPrefs[K]): void {
  const setting = shellSetting(key);
  if (setting.kind === "amount") {
    // No amount is stored as an empty text, which reads back as none.
    if (takesAmount(setting, value)) storage.setItem(setting.storageKey, value === null ? "" : stored(value));
    return;
  }
  if (setting.kind === "range") {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    storage.setItem(setting.storageKey, stored(clamp(value, setting.min, setting.max)));
    return;
  }
  if (!setting.options.some((option) => option.value === value)) return;
  storage.setItem(setting.storageKey, stored(value));
}

/** A `Preferences: …` palette command: running it stores `value` for the setting `key`. */
export interface PreferenceCommand {
  id: string;
  title: string;
  key: ShellPrefKey;
  value: ShellPrefs[ShellPrefKey];
  /** What picking the value means, for a value that says so. */
  detail?: string;
  /** Whether the setting already has this value. */
  current: boolean;
}

/**
 * The `Preferences: …` palette commands for `prefs`: one per value of a choice, so each change is
 * one pick, and one per toggle that flips it. Range and amount settings are set in the Settings dialog.
 */
export function preferenceCommands(prefs: ShellPrefs): PreferenceCommand[] {
  return SHELL_SETTINGS.flatMap((setting): PreferenceCommand[] => {
    if (setting.kind === "range" || setting.kind === "amount") return [];
    const now = prefs[setting.key];
    if (setting.kind === "toggle") {
      return [
        {
          id: `preferences-${setting.key}`,
          title: `Preferences: ${setting.label}: ${now ? "Turn off" : "Turn on"}`,
          key: setting.key,
          value: !now,
          current: false,
        },
      ];
    }
    return setting.options.map((option) => ({
      id: `preferences-${setting.key}-${String(option.value)}`,
      title: `Preferences: ${setting.label}: ${option.label}`,
      key: setting.key,
      value: option.value,
      detail: option.detail,
      current: option.value === now,
    }));
  });
}
