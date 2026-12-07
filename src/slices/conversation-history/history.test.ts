import { test } from "node:test";
import assert from "node:assert/strict";
import { mergePage, parseLimits, type HistoryEntry } from "./history.ts";

test("older pages overlapping live entries keep one copy within the retained window", () => {
  const entry = (id: number): HistoryEntry => ({ id, key: String(id), at: 100, speaker: "Ada", participant: "ada", recipient: "bob", detail: "Reply", content: "hello", chars: 5 });
  const current = Array.from({ length: 80 }, (_, i) => entry(i + 21));
  const older = Array.from({ length: 40 }, (_, i) => entry(i + 1));
  const result = mergePage(current, older, "older");
  assert.equal(result.length, 80);
  assert.equal(result[0].id, 1);
  assert.equal(result[result.length - 1].id, 80);
  assert.equal(new Set(result.map(e => e.id)).size, 80);
});

test("history limits reject invalid and unrepresentable amounts", () => {
  assert.deepEqual(parseLimits("90", "1"), { days: 90, bytes: 1073741824 });
  for (const days of ["", "0", "-1", "1.5", "Infinity", "9007199254740992"]) {
    assert.throws(() => parseLimits(days, "1"));
  }
  for (const size of ["", "0", "-1", "NaN", "Infinity", "1e100", "0.0000000001"]) {
    assert.throws(() => parseLimits("90", size));
  }
});
