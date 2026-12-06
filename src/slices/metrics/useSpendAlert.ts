import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SpendItem } from "../attention/attentionQueue.ts";
import type { PrefsStorage } from "../companion/companionPrefs.ts";
import { playAttentionChime } from "./audioChime.ts";
import {
  acknowledgeSpendAlert,
  readSpendAlertMarker,
  spendAlertItem,
  stepSpendAlert,
  writeSpendAlertMarker,
  type TodaysSpend,
} from "./spendAlert.ts";

/**
 * The daily spend alert (P5), over the marker kept in `storage` (the WebView's `localStorage` in
 * the app). Each time `today`'s spend or `limitUsd` changes, the alert fires if it hasn't fired for
 * today yet: the marker is stored first, then `chime` plays, so a restart never chimes twice.
 *
 * Returns the alert's attention item while the operator hasn't seen it (null otherwise), and
 * `acknowledge`, which marks it seen.
 */
export function useSpendAlert(
  storage: PrefsStorage,
  today: TodaysSpend | null,
  limitUsd: number | null,
  chime: () => void = playAttentionChime,
): { item: SpendItem | null; acknowledge: () => void } {
  const [marker, setMarker] = useState(() => readSpendAlertMarker(storage));
  const chimeRef = useRef(chime);
  chimeRef.current = chime;

  const day = today?.day ?? null;
  const usd = today?.usd ?? null;
  useEffect(() => {
    if (day === null || usd === null) return;
    // Storage is the record; another read of it keeps this in step with what a restart would read.
    const stored = readSpendAlertMarker(storage);
    const step = stepSpendAlert(stored, { day, usd }, limitUsd, Date.now());
    if (step.marker && step.marker !== stored) writeSpendAlertMarker(storage, step.marker);
    setMarker(step.marker);
    if (step.chime) chimeRef.current();
  }, [storage, day, usd, limitUsd]);

  const acknowledge = useCallback(() => {
    const stored = readSpendAlertMarker(storage);
    if (!stored || stored.seen) return;
    const seen = acknowledgeSpendAlert(stored);
    writeSpendAlertMarker(storage, seen);
    setMarker(seen);
  }, [storage]);

  const item = useMemo(
    () => spendAlertItem(marker, day === null || usd === null ? null : { day, usd }, limitUsd),
    [marker, day, usd, limitUsd],
  );
  return { item, acknowledge };
}
