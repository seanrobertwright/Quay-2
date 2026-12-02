/// <reference types="node" />
// The room's spend against its budget, worked out from the room alone: the plain readout, the
// unpriced seats' tokens, and which budget actions the tab offers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gateRoom, OPENING, rawRoom } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";
import { parseBudgetText, spendView } from "./spendView.ts";

interface Spend {
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  unpricedInputTokens?: number;
  unpricedOutputTokens?: number;
}
const priced = (costUsd: number, inputTokens = 1000, outputTokens = 200): Spend => ({ inputTokens, outputTokens, costUsd });
const unpriced = (inputTokens: number, outputTokens: number): Spend => ({ inputTokens, outputTokens, costUsd: null });

function room(over: Record<string, unknown> = {}, spends = [priced(1.25), priced(2), priced(0.5)]) {
  const raw = rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "running"]]);
  return parseRoom({
    ...raw,
    seats: raw.seats.map((seat, at) => ({ ...seat, spend: spends[at] })),
    synthesizer: { ...raw.synthesizer, spend: spends[2] },
    budgetUsd: 10,
    ...over,
  });
}

test("the readout gives the priced seats' dollars against the budget, and its share in words", () => {
  const table: [string, ReturnType<typeof parseRoom>, string][] = [
    ["under", room(), "Spend: $3.75 of the $10.00 budget (37%) · 3,600 tokens"],
    ["at 80%", room({ budgetUsd: 4.5 }), "Spend: $3.75 of the $4.50 budget (83%) · 3,600 tokens"],
    ["over", room({ budgetUsd: 3 }), "Spend: $3.75 of the $3.00 budget (125%) · 3,600 tokens"],
    ["No budget", room({ budgetUsd: null }), "Spend: $3.75 · No budget · 3,600 tokens"],
  ];
  for (const [name, r, readout] of table) assert.equal(spendView(r).readout, readout, name);
});

test("unpriced seats show their tokens, are named, and count nothing against the budget", () => {
  const view = spendView(room({}, [priced(1.25), unpriced(40_000, 5_000), unpriced(1_000, 0)]));
  assert.equal(view.readout, "Spend: $1.25 of the $10.00 budget (12%) · 47,200 tokens");
  assert.equal(view.unpriced, "Unpriced, not counted against the budget: Claude 2, Synthesizer · 46,000 tokens");
  assert.equal(spendView(room()).unpriced, null);
});

test("a priced seat's runs that used tokens but came to $0 are named with their tokens, and its priced dollars still count", () => {
  const mixed: Spend = { inputTokens: 3_000, outputTokens: 300, costUsd: 0.5, unpricedInputTokens: 2_000, unpricedOutputTokens: 200 };
  const view = spendView(room({}, [priced(1.25), mixed, priced(0.25)]));
  assert.equal(view.readout, "Spend: $2.00 of the $10.00 budget (20%) · 5,700 tokens");
  assert.equal(view.unpriced, "Unpriced, not counted against the budget: Claude 2 · 2,200 tokens");
});

test("unpriced seats that have spent no tokens yet put no unpriced line in the budget popover", () => {
  assert.equal(spendView(room({}, [priced(1.25), unpriced(0, 0), unpriced(0, 0)])).unpriced, null);
  assert.equal(spendView(room({}, [priced(1.25), unpriced(0, 0), unpriced(0, 7)])).unpriced, "Unpriced, not counted against the budget: Claude 2, Synthesizer · 7 tokens");
});

test("a room paused at its budget offers the raise and Go to the gate now; any live room can change its budget", () => {
  const atBudget = spendView(room({ status: "paused", pauseReason: "budget", budgetUsd: 3 }));
  assert.deepEqual([atBudget.budgetPaused, atBudget.canEdit], [true, true]);
  const byOperator = spendView(room({ status: "paused", pauseReason: "operator" }));
  assert.deepEqual([byOperator.budgetPaused, byOperator.canEdit], [false, true]);
  assert.equal(spendView(parseRoom(gateRoom("consensus"))).canEdit, true, "at the gate too");
  assert.equal(spendView(parseRoom(gateRoom("consensus", "discarded"))).canEdit, false);
  assert.equal(spendView(room({ stopping: true })).canEdit, false);
});

test("a budget typed in the editor is read as dollars to the cent, or refused with a reason", () => {
  assert.deepEqual(parseBudgetText(" 15 "), { ok: true, usd: 15 });
  assert.deepEqual(parseBudgetText("12.50"), { ok: true, usd: 12.5 });
  for (const bad of ["", "abc", "1e3", "-4", "12.345", "Infinity", "0x10", "1,000"]) {
    assert.equal(parseBudgetText(bad).ok, false, bad);
  }
});
