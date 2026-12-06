/// <reference types="node" />
// Hook tests for the card store (#1113, #1117) in the running app's terms: a review marked from a
// card, and a card dismissed, are kept across a restart over the same storage, restoring a
// dismissed card deletes its record, and a pruned store replaces the stored one.
import { mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { memoryStorage } from "../companion/fixtures/companionFixtures.ts";
import type { PrefsStorage } from "../companion/companionPrefs.ts";
import type { CardStoreState } from "./useCardStore.ts";

const { useCardStore } = await import("./useCardStore.ts");

afterEach(unmount);

const SHA = "a".repeat(40);

/** Renders the hook over `storage`, and gives what it last returned. */
async function harness(storage: PrefsStorage) {
  const seen: { current: CardStoreState | null } = { current: null };
  const Probe = () => {
    seen.current = useCardStore(storage);
    return null;
  };
  await mount(createElement(Probe));
  return () => seen.current!;
}

test("a review marked from a card is in the store at once and still there after a restart over the same storage", async () => {
  const storage = memoryStorage();
  const before = await harness(storage);
  assert.deepEqual(before().store.reviewed, []);
  act(() => before().markReviewed({ repo: "owner/repo", number: 574, headSha: SHA }));
  assert.deepEqual(before().store.reviewed.map((r) => `${r.repo}#${r.number} ${r.headSha === SHA}`), ["owner/repo#574 true"]);
  unmount();
  const after = await harness(storage);
  assert.deepEqual(after().store.reviewed.map((r) => `${r.repo}#${r.number}`), ["owner/repo#574"]);
});

test("a pruned store replaces the stored one", async () => {
  const storage = memoryStorage();
  const app = await harness(storage);
  act(() => app().markReviewed({ repo: "owner/repo", number: 574, headSha: SHA }));
  act(() => app().replace({ reviewed: [], dismissed: [], shown: [] }));
  assert.deepEqual(app().store.reviewed, []);
  unmount();
  assert.deepEqual((await harness(storage))().store.reviewed, []);
});

test("a dismissal is in the store at once and still there after a restart, and restoring it deletes the record for good", async () => {
  const storage = memoryStorage();
  const before = await harness(storage);
  act(() => before().dismiss({ type: "implement", repo: "owner/repo", number: 1097 }));
  act(() => before().dismiss({ type: "review", repo: "owner/repo", number: 574, headSha: SHA }));
  const keys = (state: CardStoreState) => state.store.dismissed.map((r) => `${r.type} ${r.repo}#${r.number}`);
  assert.deepEqual(keys(before()), ["implement owner/repo#1097", "review owner/repo#574"]);
  assert.deepEqual(before().store.reviewed, [], "a dismissed Review card is not marked reviewed");
  unmount();
  const after = await harness(storage);
  assert.deepEqual(keys(after()), ["implement owner/repo#1097", "review owner/repo#574"]);
  act(() => after().restore({ type: "implement", repo: "owner/repo", number: 1097 }));
  assert.deepEqual(keys(after()), ["review owner/repo#574"]);
  unmount();
  assert.deepEqual(keys((await harness(storage))()), ["review owner/repo#574"]);
});
