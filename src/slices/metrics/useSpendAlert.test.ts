/// <reference types="node" />
// Hook tests for the daily spend alert (P5) in the running app's terms: it chimes once a day when
// today's spend reaches the limit, a restart over the same storage doesn't chime again, the item
// stays until the operator sees it, and the next day can chime again.
import { mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { memoryStorage } from "../companion/fixtures/companionFixtures.ts";
import type { SpendItem } from "../attention/attentionQueue.ts";
import type { PrefsStorage } from "../companion/companionPrefs.ts";
import type { TodaysSpend } from "./spendAlert.ts";

const { useSpendAlert } = await import("./useSpendAlert.ts");

afterEach(unmount);

interface Seen {
  item: SpendItem | null;
  acknowledge: () => void;
}

/** Renders the hook over `storage` with `today` and `limit`, and returns what it last gave and the chimes so far. */
function harness(storage: PrefsStorage) {
  const chimes: number[] = [];
  const seen: { current: Seen | null } = { current: null };
  const Probe = ({ today, limit }: { today: TodaysSpend | null; limit: number | null }) => {
    seen.current = useSpendAlert(storage, today, limit, () => chimes.push(1));
    return null;
  };
  const render = (today: TodaysSpend | null, limit: number | null) => mount(createElement(Probe, { today, limit }));
  /** The item the hook last gave; a call, so each read sees the latest render. */
  const item = (): SpendItem | null => seen.current?.item ?? null;
  return { chimes, seen, item, render };
}

const DAY = "2026-12-05";

test("spend reaching the limit chimes once and queues one item; more spend that day adds neither", async () => {
  const app = harness(memoryStorage());
  await app.render({ day: DAY, usd: 4 }, 10);
  assert.equal(app.chimes.length, 0);
  assert.equal(app.item(), null);
  await app.render({ day: DAY, usd: 10 }, 10);
  assert.equal(app.chimes.length, 1);
  assert.equal(app.item()?.spentUsd, 10);
  await app.render({ day: DAY, usd: 14 }, 10);
  assert.equal(app.chimes.length, 1);
  assert.equal(app.item()?.spentUsd, 14, "the item shows the latest spend");
});

test("a restart over the same storage keeps an unseen alert and doesn't chime again", async () => {
  const storage = memoryStorage();
  const before = harness(storage);
  await before.render({ day: DAY, usd: 12 }, 10);
  assert.equal(before.chimes.length, 1);
  unmount();

  const after = harness(storage);
  // The spend meter's first read arrives after the app starts.
  await after.render(null, 10);
  await after.render({ day: DAY, usd: 12 }, 10);
  assert.equal(after.chimes.length, 0);
  assert.ok(after.item(), "the unseen alert is still waiting");
});

test("seeing the alert clears its item, and a restart keeps it cleared", async () => {
  const storage = memoryStorage();
  const app = harness(storage);
  await app.render({ day: DAY, usd: 12 }, 10);
  await act(async () => app.seen.current?.acknowledge());
  assert.equal(app.item(), null);
  unmount();

  const after = harness(storage);
  await after.render({ day: DAY, usd: 20 }, 10);
  assert.equal(after.item(), null);
  assert.equal(after.chimes.length, 0);
});

test("the next day chimes again when its spend reaches the limit", async () => {
  const app = harness(memoryStorage());
  await app.render({ day: "2026-12-04", usd: 12 }, 10);
  await act(async () => app.seen.current?.acknowledge());
  await app.render({ day: DAY, usd: 0.5 }, 10);
  assert.equal(app.chimes.length, 1);
  assert.equal(app.item(), null);
  await app.render({ day: DAY, usd: 11 }, 10);
  assert.equal(app.chimes.length, 2);
  assert.equal(app.item()?.day, DAY);
});

test("setting a limit under what was already spent today fires the day's alert", async () => {
  const app = harness(memoryStorage());
  await app.render({ day: DAY, usd: 8 }, null);
  assert.equal(app.chimes.length, 0);
  await app.render({ day: DAY, usd: 8 }, 5);
  assert.equal(app.chimes.length, 1);
  assert.ok(app.item());
});
