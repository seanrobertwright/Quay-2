// The control bar's progress chips and its round against the cap, worked out from the room alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { progressChips, roundLine } from "./controlBarView.ts";
import { gateRoom, OPENING, rawRoom } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";

/** The chips as "Label:state" words, left to right. */
const chips = (raw: unknown) => progressChips(parseRoom(raw)).map((chip) => `${chip.label}:${chip.state}`);

const at = (phase: string, round: number, over: Record<string, unknown> = {}) => ({ ...rawRoom(OPENING, []), phase, round, ...over });

test("the chips run Opening, Proposals, each round up to the cap and Gate, marking where the room is", () => {
  const cases: [string, unknown, string[]][] = [
    ["opening", at("opening", 0), ["Opening:now", "Proposals:upcoming", "Round 1:upcoming", "Round 2:upcoming", "Round 3:upcoming", "Gate:upcoming"]],
    ["proposals", at("proposals", 0), ["Opening:done", "Proposals:now", "Round 1:upcoming", "Round 2:upcoming", "Round 3:upcoming", "Gate:upcoming"]],
    ["round 2 synthesis", at("synthesis", 2), ["Opening:done", "Proposals:done", "Round 1:done", "Round 2:now", "Round 3:upcoming", "Gate:upcoming"]],
    ["round 3 review", at("review", 3), ["Opening:done", "Proposals:done", "Round 1:done", "Round 2:done", "Round 3:now", "Gate:upcoming"]],
    ["deadlock summary", at("deadlock", 3), ["Opening:done", "Proposals:done", "Round 1:done", "Round 2:done", "Round 3:now", "Gate:upcoming"]],
    ["a cap of 1", at("review", 1, { setup: { problem: "p", roundCap: 1 } }), ["Opening:done", "Proposals:done", "Round 1:now", "Gate:upcoming"]],
    ["paused in round 1", at("review", 1, { status: "paused", pauseReason: "operator" }), ["Opening:done", "Proposals:done", "Round 1:now", "Round 2:upcoming", "Round 3:upcoming", "Gate:upcoming"]],
  ];
  for (const [name, room, expected] of cases) assert.deepEqual(chips(room), expected, name);
});

test("once a room reaches its gate the rounds it never ran are struck through", () => {
  assert.deepEqual(chips(gateRoom("consensus")), ["Opening:done", "Proposals:done", "Round 1:done", "Round 2:unused", "Round 3:unused", "Gate:now"]);
  assert.deepEqual(chips(gateRoom("consensus", "discarded", 2)), ["Opening:done", "Proposals:done", "Round 1:done", "Round 2:done", "Round 3:unused", "Gate:done"]);
});

test("a stopped room strikes through what it never reached, and a room going to its gate early its rounds left", () => {
  assert.deepEqual(chips(at("synthesis", 1, { status: "stopped" })), ["Opening:done", "Proposals:done", "Round 1:stopped", "Round 2:unused", "Round 3:unused", "Gate:unused"]);
  assert.deepEqual(chips(at("proposals", 0, { goingToGate: "closingTurn" })), ["Opening:done", "Proposals:now", "Round 1:unused", "Round 2:unused", "Round 3:unused", "Gate:upcoming"]);
});

test("an extra round the operator granted at the gate gets its own chip", () => {
  assert.deepEqual(chips(at("review", 4, { roundLimit: 4, extraRounds: 1 })), [
    "Opening:done",
    "Proposals:done",
    "Round 1:done",
    "Round 2:done",
    "Round 3:done",
    "Round 4:now",
    "Gate:upcoming",
  ]);
});

test("each chip's state is given in words as well as in its look", () => {
  const words = progressChips(parseRoom(gateRoom("consensus"))).map((chip) => chip.stateText);
  assert.deepEqual(words, ["done", "done", "done", "not run", "not run", "now"]);
});

test("the round against the cap", () => {
  const cases: [unknown, string][] = [
    [at("proposals", 0), "Round cap 3"],
    [at("synthesis", 2), "Round 2 of 3"],
    [at("review", 4, { roundLimit: 4, extraRounds: 1 }), "Round 4 of 4, 1 extra"],
  ];
  for (const [room, line] of cases) assert.equal(roundLine(parseRoom(room)), line);
});
