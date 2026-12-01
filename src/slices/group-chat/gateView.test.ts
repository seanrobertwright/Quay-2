// What a room's gate shows: the gate plan word for word and the facts Quay wrote, with Discard
// offered only while the room waits at the gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom } from "./roomTypes.ts";
import { gateView } from "./gateView.ts";
import { deadlockGateRoom, gateRoom, OBJECTION, OPENING, plan, rawRoom } from "./roomFixtures.ts";

test("a room with no gate yet shows none", () => {
  assert.equal(gateView(parseRoom(rawRoom(OPENING, []))), null);
});

test("a Consensus gate shows the plan word for word and the facts, with Discard", () => {
  assert.deepEqual(gateView(parseRoom(gateRoom("consensus"))), {
    status: "At the gate",
    result: "Consensus",
    planLabel: "Gate plan",
    plan: plan(),
    facts: [
      { key: "result", label: "Result", value: "Consensus" },
      { key: "rounds", label: "Rounds run", value: "1" },
      { key: "verdict:seat-1", label: "Claude 1", value: "Agree" },
      { key: "verdict:seat-2", label: "Claude 2", value: "Agree" },
    ],
    deadlock: null,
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

test("a No-consensus gate shows the leading draft, each competing option with the seats that back it by name, and the open objections word for word", () => {
  const view = gateView(parseRoom(deadlockGateRoom()));
  assert.equal(view?.status, "At the gate");
  assert.equal(view?.result, "No consensus");
  assert.equal(view?.planLabel, "Leading draft");
  assert.equal(view?.plan, plan());
  assert.deepEqual(view?.deadlock, {
    options: [
      { key: "option:1", title: "Option 1: Rebuild nightly", text: "Rebuild once a day.", backers: "Backed by Claude 2" },
      { key: "option:2", title: "Option 2: Shard the cache", text: "Split it.", backers: "Backed by Claude 1, Claude 2" },
    ],
    objections: [{ key: "objection:seat-2", seat: "Claude 2", text: OBJECTION }],
  });
});

test("a No-consensus gate with no competing option or open objection says so", () => {
  const raw = deadlockGateRoom();
  raw.gate.deadlock.options = [];
  raw.gate.deadlock.objections = [];
  const view = gateView(parseRoom(raw));
  assert.deepEqual(view?.deadlock, { options: [], objections: [] });
});

test("a Consensus gate is headed Gate plan and has no deadlock summary", () => {
  const view = gateView(parseRoom(gateRoom("consensus")));
  assert.equal(view?.planLabel, "Gate plan");
  assert.equal(view?.deadlock, null);
});

test("the facts list the benched seats by name, and say nothing of benching when no seat was benched", () => {
  const raw = gateRoom("consensus");
  const none = gateView(parseRoom(raw));
  assert.equal(none?.facts.some((f) => f.key === "benched"), false);
  (raw.gate.facts as { benched?: string[] }).benched = ["seat-1", "seat-2"];
  const view = gateView(parseRoom(raw));
  assert.deepEqual(
    view?.facts.find((f) => f.key === "benched"),
    { key: "benched", label: "Benched", value: "Claude 1, Claude 2" },
  );
});
