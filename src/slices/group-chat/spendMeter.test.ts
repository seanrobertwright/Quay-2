// The control bar's spend meter, worked out from the room alone: dollars against the budget, a bar
// whose level is green, amber from 80% and red at 100%, said in words too, and the unpriced seats'
// tokens beside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spendMeter } from "./spendMeter.ts";
import { OPENING, rawRoom } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";

const spend = (costUsd: number | null, tokens = 100) => ({ inputTokens: tokens, outputTokens: 0, costUsd });

function room(dollars: number, budgetUsd: number | null, unpricedTokens: number | null = null) {
  const raw = rawRoom(OPENING, []);
  return parseRoom({
    ...raw,
    budgetUsd,
    seats: [
      { ...raw.seats[0], spend: spend(dollars) },
      unpricedTokens === null ? { ...raw.seats[1], spend: spend(0) } : { ...raw.seats[1], cli: "codex", name: "Codex", spend: spend(null, unpricedTokens) },
    ],
    synthesizer: { ...raw.synthesizer, spend: spend(0) },
  });
}

test("the level is under 80%, from 80%, and at 100%, in words as well as the bar's colour", () => {
  const cases: [number, number | null, string, number | null, string][] = [
    [3.75, 10, "under", 37, "37% of the budget"],
    [7.99, 10, "under", 79, "79% of the budget"],
    [8, 10, "near", 80, "80% of the budget: nearing it"],
    [10, 10, "reached", 100, "100% of the budget: reached"],
    [12.5, 10, "reached", 100, "125% of the budget: reached"],
    [3.75, null, "none", null, "No budget"],
  ];
  for (const [dollars, budget, level, fill, levelText] of cases) {
    const meter = spendMeter(room(dollars, budget));
    assert.deepEqual([meter.level, meter.fillPercent, meter.levelText], [level, fill, levelText], `${dollars} of ${budget}`);
  }
});

test("the meter reads dollars against the budget", () => {
  assert.deepEqual([spendMeter(room(3.75, 10)).spent, spendMeter(room(3.75, 10)).budget], ["$3.75", "of $10.00"]);
  assert.equal(spendMeter(room(3.75, null)).budget, "of no budget");
});

test("the unpriced seats' tokens sit beside the dollars, and nothing when every seat is priced", () => {
  assert.equal(spendMeter(room(1, 10, 3600)).unpriced, "+3,600 tokens unpriced");
  assert.equal(spendMeter(room(1, 10)).unpriced, null);
});

test("the meter's accessible name says the whole reading", () => {
  assert.equal(spendMeter(room(8, 10, 3600)).label, "Spend $8.00 of $10.00, 80% of the budget: nearing it, +3,600 tokens unpriced. Change the room budget");
  assert.equal(spendMeter(room(1, null)).label, "Spend $1.00, No budget. Change the room budget");
});

test("an unpriced seat that has spent no tokens yet puts no unpriced text on the meter", () => {
  const meter = spendMeter(room(1, 10, 0));
  assert.equal(meter.unpriced, null);
  assert.equal(meter.label, "Spend $1.00 of $10.00, 10% of the budget. Change the room budget");
  assert.equal(spendMeter(room(1, 10, 1)).unpriced, "+1 tokens unpriced");
});
