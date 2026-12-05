// Unit tests for the daily spend alert (P5): which UTC day the spend meter counts, the marker that
// records the day's alert in storage, when the alert fires and chimes, and the attention item it shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SPEND_ALERT_KEY,
  acknowledgeSpendAlert,
  readSpendAlertMarker,
  spendAlertItem,
  stepSpendAlert,
  todaysSpend,
  writeSpendAlertMarker,
  type SpendAlertMarker,
} from "./spendAlert.ts";
import type { ClaudeTokenStats } from "../sessions/types.ts";
import { memoryStorage } from "../companion/fixtures/companionFixtures.ts";

const stats = (todayUsd: number, lastDay = "2026-12-05"): ClaudeTokenStats =>
  ({
    windows: [{ key: "today", cost_usd: todayUsd }],
    daily: [
      { date: "2026-12-04", cost_usd: 1, output_tokens: 0 },
      { date: lastDay, cost_usd: todayUsd, output_tokens: 0 },
    ],
  }) as unknown as ClaudeTokenStats;

const DAY = "2026-12-05";
const NOW = 1_000;

test("today's spend is the today window's cost on the spend meter's last UTC day", () => {
  assert.deepEqual(todaysSpend(stats(12.34)), { day: DAY, usd: 12.34 });
  assert.equal(todaysSpend(null), null);
  assert.equal(todaysSpend({ ...stats(5), daily: [] }), null, "no day");
  assert.equal(todaysSpend(stats(5, "12/05/2026")), null, "a day not in YYYY-MM-DD");
  assert.equal(todaysSpend(stats(Number.NaN)), null);
  assert.equal(todaysSpend(stats(-1)), null);
  assert.equal(todaysSpend({ ...stats(5), windows: [] }), null, "no today window");
});

test("the alert fires and chimes the first time the day's spend reaches the limit", () => {
  const under = stepSpendAlert(null, { day: DAY, usd: 9.99 }, 10, NOW);
  assert.deepEqual(under, { marker: null, chime: false });
  const reached = stepSpendAlert(null, { day: DAY, usd: 10 }, 10, NOW);
  assert.deepEqual(reached, { marker: { day: DAY, alertedAt: NOW, seen: false }, chime: true });
});

test("the alert fires once a day, however much more is spent", () => {
  const marker: SpendAlertMarker = { day: DAY, alertedAt: NOW, seen: false };
  for (const usd of [10, 15, 100]) {
    const step = stepSpendAlert(marker, { day: DAY, usd }, 10, NOW + 5);
    assert.equal(step.chime, false, `at $${usd}`);
    assert.equal(step.marker, marker, "the marker is kept as it is");
  }
  const seen = { ...marker, seen: true };
  assert.deepEqual(stepSpendAlert(seen, { day: DAY, usd: 50 }, 10, NOW + 5), { marker: seen, chime: false });
});

test("a marker kept in storage stops the alert repeating after a restart", () => {
  const storage = memoryStorage();
  const first = stepSpendAlert(readSpendAlertMarker(storage), { day: DAY, usd: 12 }, 10, NOW);
  assert.equal(first.chime, true);
  assert.ok(first.marker);
  writeSpendAlertMarker(storage, first.marker);
  // A restart reads the marker back from the same storage.
  const again = stepSpendAlert(readSpendAlertMarker(storage), { day: DAY, usd: 12 }, 10, NOW + 60_000);
  assert.equal(again.chime, false);
  assert.deepEqual(spendAlertItem(readSpendAlertMarker(storage), { day: DAY, usd: 12 }, 10), {
    kind: "spend",
    day: DAY,
    spentUsd: 12,
    limitUsd: 10,
    waitingSince: NOW,
  });
});

test("the alert fires again on the next day", () => {
  const yesterday: SpendAlertMarker = { day: "2026-12-04", alertedAt: NOW, seen: true };
  assert.deepEqual(stepSpendAlert(yesterday, { day: DAY, usd: 3 }, 10, NOW + 1), { marker: yesterday, chime: false });
  assert.deepEqual(stepSpendAlert(yesterday, { day: DAY, usd: 11 }, 10, NOW + 2), {
    marker: { day: DAY, alertedAt: NOW + 2, seen: false },
    chime: true,
  });
  assert.equal(spendAlertItem(yesterday, { day: DAY, usd: 11 }, 10), null, "yesterday's alert is not today's item");
});

test("setting or lowering the limit below what was already spent today fires the day's alert", () => {
  assert.equal(stepSpendAlert(null, { day: DAY, usd: 8 }, null, NOW).chime, false, "no limit");
  assert.equal(stepSpendAlert(null, { day: DAY, usd: 8 }, 20, NOW).chime, false);
  assert.equal(stepSpendAlert(null, { day: DAY, usd: 8 }, 5, NOW).chime, true, "lowered under today's spend");
});

test("nothing fires before today's spend is known", () => {
  assert.deepEqual(stepSpendAlert(null, null, 10, NOW), { marker: null, chime: false });
});

test("the item shows while today's alert is unseen and the spend is still at the limit", () => {
  const marker: SpendAlertMarker = { day: DAY, alertedAt: NOW, seen: false };
  assert.ok(spendAlertItem(marker, { day: DAY, usd: 10 }, 10));
  assert.equal(spendAlertItem(acknowledgeSpendAlert(marker), { day: DAY, usd: 10 }, 10), null, "seen");
  assert.equal(spendAlertItem(marker, { day: DAY, usd: 10 }, null), null, "limit cleared");
  assert.equal(spendAlertItem(marker, { day: DAY, usd: 10 }, 50), null, "limit raised above today's spend");
  assert.equal(spendAlertItem(marker, null, 10), null);
  assert.equal(spendAlertItem(null, { day: DAY, usd: 10 }, 10), null);
});

test("a raised limit lowered again the same day shows the day's alert again without a second chime", () => {
  const marker: SpendAlertMarker = { day: DAY, alertedAt: NOW, seen: false };
  assert.equal(spendAlertItem(marker, { day: DAY, usd: 12 }, 50), null);
  const step = stepSpendAlert(marker, { day: DAY, usd: 12 }, 10, NOW + 9);
  assert.equal(step.chime, false);
  assert.ok(spendAlertItem(step.marker, { day: DAY, usd: 12 }, 10));
});

test("a marker that can't be read is no marker, so a bad stored value never blocks an alert", () => {
  for (const bad of ["", "{", "null", "[]", '{"day":"x","alertedAt":1,"seen":false}', '{"day":"2026-12-05","alertedAt":"1","seen":false}', '{"day":"2026-12-05","alertedAt":1}']) {
    assert.equal(readSpendAlertMarker(memoryStorage({ [SPEND_ALERT_KEY]: bad })), null, bad);
  }
  assert.equal(readSpendAlertMarker(memoryStorage()), null);
});

test("a marker written is read back as it was", () => {
  const storage = memoryStorage();
  const marker: SpendAlertMarker = { day: DAY, alertedAt: NOW, seen: true };
  writeSpendAlertMarker(storage, marker);
  assert.deepEqual(readSpendAlertMarker(storage), marker);
  assert.deepEqual(acknowledgeSpendAlert({ ...marker, seen: false }), marker);
});
