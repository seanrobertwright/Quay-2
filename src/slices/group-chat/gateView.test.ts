// What a room's gate shows: the gate plan word for word and the facts Quay wrote, with Discard
// offered only while the room waits at the gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom } from "./roomTypes.ts";
import { gateView } from "./gateView.ts";
import { gateRoom, OPENING, plan, rawRoom } from "./roomFixtures.ts";

test("a room with no gate yet shows none", () => {
  assert.equal(gateView(parseRoom(rawRoom(OPENING, []))), null);
});

test("a Consensus gate shows the plan word for word and the facts, with Discard", () => {
  assert.deepEqual(gateView(parseRoom(gateRoom("consensus"))), {
    status: "At the gate",
    result: "Consensus",
    plan: plan(),
    facts: [
      { key: "result", label: "Result", value: "Consensus" },
      { key: "rounds", label: "Rounds run", value: "1" },
      { key: "verdict:seat-1", label: "Claude 1", value: "Agree" },
      { key: "verdict:seat-2", label: "Claude 2", value: "Agree" },
    ],
    canDiscard: true,
  });
});

test("a room that didn't agree is marked No consensus, and a seat with no answer says so", () => {
  const raw = gateRoom("noConsensus", "atTheGate", 3);
  raw.gate.facts.finalVerdicts[1].verdict = null as unknown as "object";
  const view = gateView(parseRoom(raw));
  assert.equal(view?.result, "No consensus");
  assert.deepEqual(
    view?.facts.map((f) => f.value),
    ["No consensus", "3", "Agree", "No answer"],
  );
});

test("a discarded room keeps its plan and facts and offers no action", () => {
  const view = gateView(parseRoom(gateRoom("consensus", "discarded")));
  assert.equal(view?.status, "Discarded");
  assert.equal(view?.plan, plan());
  assert.equal(view?.canDiscard, false);
});
