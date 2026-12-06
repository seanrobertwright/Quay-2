// Unit tests for the card store (#1113): its one versioned `localStorage` entry read and written
// through a storage interface, as the daily spend alert's tests do, with a corrupt or
// unknown-version entry discarded and logged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CARD_STORE_KEY, EMPTY_CARD_STORE, markReviewed, readCardStore, writeCardStore } from "./cardStore.ts";

const SHA = "a".repeat(40);

/** A storage held in a map, as `localStorage` holds strings. */
function memoryStorage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), map };
}

/** A log that keeps each line it is given. */
function memoryLog() {
  const lines: string[] = [];
  return { log: (line: string) => void lines.push(line), lines };
}

test("an empty storage reads as the empty store and logs nothing", () => {
  const { log, lines } = memoryLog();
  assert.deepEqual(readCardStore(memoryStorage(), log), EMPTY_CARD_STORE);
  assert.deepEqual(lines, []);
});

test("a review marked and written reads back from the one versioned entry, keyed by repository, number and head", () => {
  const storage = memoryStorage();
  let store = markReviewed(EMPTY_CARD_STORE, { repo: "owner/repo", number: 574, headSha: SHA }, 1000);
  store = markReviewed(store, { repo: "owner/repo", number: 580, headSha: SHA }, 2000);
  store = markReviewed(store, { repo: "owner/repo", number: 574, headSha: SHA }, 3000);
  writeCardStore(storage, store);
  assert.deepEqual([...storage.map.keys()], [CARD_STORE_KEY]);
  assert.deepEqual(JSON.parse(storage.map.get(CARD_STORE_KEY)!), {
    version: 1,
    reviewed: [
      { repo: "owner/repo", number: 580, headSha: SHA, at: 2000 },
      { repo: "owner/repo", number: 574, headSha: SHA, at: 3000 },
    ],
  });
  assert.deepEqual(readCardStore(storage, memoryLog().log), store);
});

test("a corrupt or unknown-version entry is discarded and logged once, never thrown", () => {
  const record = { repo: "owner/repo", number: 574, headSha: SHA, at: 1000 };
  const bad = [
    "{not json",
    "null",
    "[]",
    JSON.stringify({ version: 2, reviewed: [record] }),
    JSON.stringify({ reviewed: [record] }),
    JSON.stringify({ version: 1, reviewed: "none" }),
    JSON.stringify({ version: 1, reviewed: [{ ...record, headSha: "abc" }] }),
    JSON.stringify({ version: 1, reviewed: [{ ...record, number: 0 }] }),
    JSON.stringify({ version: 1, reviewed: [{ ...record, number: 1.5 }] }),
    JSON.stringify({ version: 1, reviewed: [{ ...record, repo: "owner" }] }),
    JSON.stringify({ version: 1, reviewed: [{ ...record, at: "yesterday" }] }),
  ];
  for (const raw of bad) {
    const storage = memoryStorage({ [CARD_STORE_KEY]: raw });
    const { log, lines } = memoryLog();
    assert.deepEqual(readCardStore(storage, log), EMPTY_CARD_STORE, raw);
    assert.equal(lines.length, 1, raw);
    assert.match(lines[0], /^Discarded the action card store: /);
    assert.deepEqual(readCardStore(storage, log), EMPTY_CARD_STORE, raw);
    assert.equal(lines.length, 1, `${raw} logged again`);
  }
});
