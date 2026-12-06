// The daily spend alert (P5): once a UTC day, when today's Claude spend reaches the daily spend
// limit, Quay chimes and puts one item in the attention queue. A marker kept in storage records the
// day's alert, so a restart neither chimes again nor loses an alert the operator hasn't seen, and
// the next day starts clear. The day is the spend meter's own, so the alert and the status bar's
// colour always agree on which day it is.
import type { SpendItem } from "../attention/attentionQueue.ts";
import type { PrefsStorage } from "../companion/companionPrefs.ts";
import type { ClaudeTokenStats } from "../sessions/types.ts";
import { spendDisplay } from "../shell/statusBarState.ts";

/**
 * Where the day's alert marker is kept. It names the daily limit, so a later per-session limit
 * can keep its own marker beside it.
 */
export const SPEND_ALERT_KEY = "quay_spend_alert_daily";

/** The record of the day's alert: which UTC day it fired for, when, and whether the operator has seen it. */
export interface SpendAlertMarker {
  day: string;
  alertedAt: number;
  seen: boolean;
}

/** Today's Claude spend: the UTC day the spend meter counts, and what it counts for that day, in USD. */
export interface TodaysSpend {
  day: string;
  usd: number;
}

const UTC_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Today's spend from the spend meter's `stats`: the `today` window's cost, on the last of its
 * daily entries, which the backend works out from the same UTC day. Null until both are known.
 */
export function todaysSpend(stats: ClaudeTokenStats | null): TodaysSpend | null {
  const usd = stats?.windows?.find((w) => w.key === "today")?.cost_usd;
  const daily = stats?.daily ?? [];
  const day = daily[daily.length - 1]?.date;
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return null;
  if (typeof day !== "string" || !UTC_DAY.test(day)) return null;
  return { day, usd };
}

/** Whether `today`'s spend has reached `limitUsd`, as the status bar's spend colour counts it. */
const atLimit = (today: TodaysSpend, limitUsd: number | null): boolean =>
  spendDisplay(today.usd, limitUsd).tone === "over";

/** The marker in `storage`, or null when there is none or it can't be read. */
export function readSpendAlertMarker(storage: PrefsStorage): SpendAlertMarker | null {
  const raw = storage.getItem(SPEND_ALERT_KEY);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const { day, alertedAt, seen } = parsed as Record<string, unknown>;
  if (typeof day !== "string" || !UTC_DAY.test(day)) return null;
  if (typeof alertedAt !== "number" || !Number.isFinite(alertedAt)) return null;
  if (typeof seen !== "boolean") return null;
  return { day, alertedAt, seen };
}

/** Keeps `marker` in `storage`. */
export function writeSpendAlertMarker(storage: PrefsStorage, marker: SpendAlertMarker): void {
  storage.setItem(SPEND_ALERT_KEY, JSON.stringify(marker));
}

/** What the alert does now: the marker to keep (the same object when nothing changed), and whether to chime. */
export interface SpendAlertStep {
  marker: SpendAlertMarker | null;
  chime: boolean;
}

/**
 * Whether the day's alert fires at `now`, given the stored `marker`, `today`'s spend and the
 * limit. It fires, once for each UTC day, when today's spend is at or over the limit and the
 * marker holds no alert for today: when spend climbs to the limit, or when the limit is set or
 * lowered to today's spend or under it.
 */
export function stepSpendAlert(
  marker: SpendAlertMarker | null,
  today: TodaysSpend | null,
  limitUsd: number | null,
  now: number,
): SpendAlertStep {
  if (!today || marker?.day === today.day || !atLimit(today, limitUsd)) return { marker, chime: false };
  return { marker: { day: today.day, alertedAt: now, seen: false }, chime: true };
}

/**
 * The attention item for the day's alert: shown while the alert for today is unseen and today's
 * spend is still at or over the limit. Null otherwise.
 */
export function spendAlertItem(
  marker: SpendAlertMarker | null,
  today: TodaysSpend | null,
  limitUsd: number | null,
): SpendItem | null {
  if (!marker || !today || limitUsd === null || marker.seen || marker.day !== today.day) return null;
  if (!atLimit(today, limitUsd)) return null;
  return { kind: "spend", day: today.day, spentUsd: today.usd, limitUsd, waitingSince: marker.alertedAt };
}

/** `marker` once the operator has seen its alert. */
export function acknowledgeSpendAlert(marker: SpendAlertMarker): SpendAlertMarker {
  return { ...marker, seen: true };
}
