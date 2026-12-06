// Unit tests for the card store (#1113, #1117, #1119): its one versioned `localStorage` entry, with the
// reviews sent from cards, the cards dismissed and the cards shown, read and written through a storage interface,
// as the daily spend alert's tests do, with a corrupt or unknown-version entry discarded and logged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStorage } from "../companion/fixtures/companionFixtures.ts";
import { CARD_STORE_KEY, EMPTY_CARD_STORE, clearDismissed, isDismissed, isReviewed, markDismissed, markReviewed, markSent, readCardStore, writeCardStore } from "./cardStore.ts";

const SHA = "a".repeat(40);
const CARD_ID = "00000000-0000-4000-8000-000000000001";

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
  assert.deepEqual([...storage.data.keys()], [CARD_STORE_KEY]);
  assert.deepEqual(JSON.parse(storage.data.get(CARD_STORE_KEY)!), {
    version: 3,
    reviewed: [
      { repo: "owner/repo", number: 580, headSha: SHA, at: 2000 },
      { repo: "owner/repo", number: 574, headSha: SHA, at: 3000 },
    ],
    dismissed: [],
    shown: [],
  });
  assert.deepEqual(readCardStore(storage, memoryLog().log), store);
});

test("a corrupt or unknown-version entry is discarded and logged once, never thrown", () => {
  const record = { repo: "owner/repo", number: 574, headSha: SHA, at: 1000 };
  const dismissal = { type: "review", repo: "owner/repo", number: 574, headSha: SHA, at: 1000 };
  const shownCard = { type: "implement", repo: "owner/repo", number: 1097, cardId: CARD_ID, at: 1000 };
  const bad = [
    "{not json",
    "null",
    "[]",
    JSON.stringify({ version: 4, reviewed: [record], dismissed: [], shown: [] }),
    JSON.stringify({ reviewed: [record] }),
    JSON.stringify({ version: 1, reviewed: "none" }),
    JSON.stringify({ version: 1, reviewed: [{ ...record, headSha: "abc" }] }),
    JSON.stringify({ version: 1, reviewed: [{ ...record, number: 0 }] }),
    JSON.stringify({ version: 1, reviewed: [{ ...record, number: 1.5 }] }),
    JSON.stringify({ version: 1, reviewed: [{ ...record, repo: "owner" }] }),
    JSON.stringify({ version: 1, reviewed: [{ ...record, at: "yesterday" }] }),
    JSON.stringify({ version: 2, reviewed: [record] }),
    JSON.stringify({ version: 2, reviewed: [record], dismissed: "none" }),
    JSON.stringify({ version: 2, reviewed: [], dismissed: [{ ...dismissal, type: "merge" }] }),
    JSON.stringify({ version: 2, reviewed: [], dismissed: [{ ...dismissal, headSha: undefined }] }),
    JSON.stringify({ version: 2, reviewed: [], dismissed: [{ ...dismissal, headSha: "abc" }] }),
    JSON.stringify({ version: 2, reviewed: [], dismissed: [{ ...dismissal, number: -1 }] }),
    JSON.stringify({ version: 2, reviewed: [], dismissed: [{ ...dismissal, repo: "owner/repo/extra" }] }),
    JSON.stringify({ version: 2, reviewed: [], dismissed: [{ type: "implement", repo: "owner/repo", number: 1097 }] }),
    JSON.stringify({ version: 3, reviewed: [], dismissed: [] }),
    JSON.stringify({ version: 3, reviewed: [], dismissed: [], shown: "none" }),
    JSON.stringify({ version: 3, reviewed: [], dismissed: [], shown: [{ ...shownCard, cardId: "card-1" }] }),
    JSON.stringify({ version: 3, reviewed: [], dismissed: [], shown: [{ ...shownCard, cardId: undefined }] }),
    JSON.stringify({ version: 3, reviewed: [], dismissed: [], shown: [{ ...shownCard, at: undefined }] }),
    JSON.stringify({ version: 3, reviewed: [], dismissed: [], shown: [{ ...shownCard, sent: "yes" }] }),
    JSON.stringify({ version: 3, reviewed: [], dismissed: [], shown: [{ ...shownCard, type: "review" }] }),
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

test("a dismissal is kept by repository and ticket for Implement and by repository, pull request and head for Review, with its time, and reads back", () => {
  const storage = memoryStorage();
  let store = markDismissed(EMPTY_CARD_STORE, { type: "implement", repo: "owner/repo", number: 1097 }, 1000);
  store = markDismissed(store, { type: "review", repo: "owner/repo", number: 574, headSha: SHA }, 2000);
  store = markDismissed(store, { type: "implement", repo: "Owner/Repo", number: 1097 }, 3000);
  writeCardStore(storage, store);
  assert.deepEqual(JSON.parse(storage.data.get(CARD_STORE_KEY)!), {
    version: 3,
    reviewed: [],
    dismissed: [
      { type: "review", repo: "owner/repo", number: 574, headSha: SHA, at: 2000 },
      { type: "implement", repo: "Owner/Repo", number: 1097, at: 3000 },
    ],
    shown: [],
  });
  const read = readCardStore(storage, memoryLog().log);
  assert.deepEqual(read, store);
  assert.equal(isDismissed(read, { type: "implement", repo: "owner/repo", number: 1097 }), true);
  assert.equal(isDismissed(read, { type: "implement", repo: "owner/repo", number: 1098 }), false);
  assert.equal(isDismissed(read, { type: "review", repo: "owner/repo", number: 574, headSha: SHA }), true);
  assert.equal(isDismissed(read, { type: "review", repo: "owner/repo", number: 574, headSha: "b".repeat(40) }), false);
  assert.equal(isDismissed(read, { type: "review", repo: "owner/repo", number: 1097, headSha: SHA }), false);
});

test("a dismissal keeps only what names the card, whatever else the key it was given carries", () => {
  const implement = { type: "implement", repo: "owner/repo", number: 1097, title: "Dismiss a card", prompt: "/lril 1097" } as const;
  const review = { type: "review", repo: "owner/repo", number: 574, headSha: SHA, terminalId: "t1" } as const;
  const store = markDismissed(markDismissed(EMPTY_CARD_STORE, implement, 1000), review, 2000);
  assert.deepEqual(store.dismissed, [
    { type: "implement", repo: "owner/repo", number: 1097, at: 1000 },
    { type: "review", repo: "owner/repo", number: 574, headSha: SHA, at: 2000 },
  ]);
});

test("clearing a dismissal deletes its record and nothing else, and dismissing a Review card does not mark it reviewed", () => {
  const review = { type: "review", repo: "owner/repo", number: 574, headSha: SHA } as const;
  let store = markDismissed(EMPTY_CARD_STORE, review, 1000);
  store = markDismissed(store, { type: "implement", repo: "owner/repo", number: 1097 }, 2000);
  assert.equal(isReviewed(store, review), false);
  assert.deepEqual(store.reviewed, []);
  const cleared = clearDismissed(store, { type: "review", repo: "Owner/Repo", number: 574, headSha: SHA });
  assert.deepEqual(cleared.dismissed, [{ type: "implement", repo: "owner/repo", number: 1097, at: 2000 }]);
  assert.equal(clearDismissed(cleared, review) === cleared, true);
});

test("an entry of the version before dismissals reads with its reviews kept and no dismissals", () => {
  const record = { repo: "owner/repo", number: 574, headSha: SHA, at: 1000 };
  const storage = memoryStorage({ [CARD_STORE_KEY]: JSON.stringify({ version: 1, reviewed: [record] }) });
  const { log, lines } = memoryLog();
  assert.deepEqual(readCardStore(storage, log), { reviewed: [record], dismissed: [], shown: [] });
  assert.deepEqual(lines, []);
});

test("an entry of the version before shown cards reads with its reviews and dismissals kept and no shown cards", () => {
  const record = { repo: "owner/repo", number: 574, headSha: SHA, at: 1000 };
  const dismissal = { type: "implement", repo: "owner/repo", number: 1097, at: 2000 } as const;
  const storage = memoryStorage({ [CARD_STORE_KEY]: JSON.stringify({ version: 2, reviewed: [record], dismissed: [dismissal] }) });
  const { log, lines } = memoryLog();
  assert.deepEqual(readCardStore(storage, log), { reviewed: [record], dismissed: [dismissal], shown: [] });
  assert.deepEqual(lines, []);
});

test("a shown card is kept by its key with its card_id, when it was first shown and whether a send from it succeeded, and reads back", () => {
  const storage = memoryStorage();
  const shown = [
    { type: "implement", repo: "owner/repo", number: 1097, cardId: CARD_ID, at: 1000 },
    { type: "review", repo: "owner/repo", number: 574, headSha: SHA, cardId: CARD_ID.replace("1", "2"), at: 2000, sent: true },
  ] as const;
  writeCardStore(storage, { ...EMPTY_CARD_STORE, shown });
  assert.deepEqual(JSON.parse(storage.data.get(CARD_STORE_KEY)!).shown, shown);
  assert.deepEqual(readCardStore(storage, () => assert.fail("the store should read back")).shown, shown);
});

test("marking a shown card sent keeps its card_id and when it was shown, and leaves a card that has no shown record as it is", () => {
  const shown = { type: "implement", repo: "owner/repo", number: 1097, cardId: CARD_ID, at: 1000 } as const;
  const store = { ...EMPTY_CARD_STORE, shown: [shown] };
  assert.deepEqual(markSent(store, { type: "implement", repo: "Owner/Repo", number: 1097 }).shown, [{ ...shown, sent: true }]);
  assert.equal(markSent(store, { type: "implement", repo: "owner/repo", number: 1098 }) === store, true);
});
