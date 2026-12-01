/// <reference types="node" />
// The room item's words and its chime, worked out from the rooms the room manager reports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chimes, roomItemTitle, roomTabLook, waitingWords } from "./roomAttention.ts";
import { OPENING, rawRoom } from "./roomFixtures.ts";
import { parseRoom, type RoomWaitingReason } from "./roomTypes.ts";

test("each waiting state's row says the spec's words, word for word", () => {
  const table: [RoomWaitingReason, string][] = [
    ["consensusGate", "Consensus reached: approve the plan"],
    ["noConsensusGate", "No consensus: choose an option"],
    ["treeChange", "Paused: files changed in the project"],
    ["budgetReached", "Paused: budget reached"],
    ["tooFewAnswered", "Paused: too few seats answered"],
    ["synthesizerFailed", "Paused: the Synthesizer failed"],
    ["interrupted", "Paused: Quay stopped while it ran"],
    ["saveFailed", "Paused: Quay couldn't save the room"],
    ["folderNotFound", "Paused: folder not found"],
  ];
  for (const [reason, words] of table) assert.equal(waitingWords(reason), words, reason);
});

test("the row's first line is Group chat and the folder's name", () => {
  assert.equal(roomItemTitle("E:\\Projects\\Quay2"), "Group chat · Quay2");
  assert.equal(roomItemTitle("/home/me/work/api/"), "Group chat · api");
});

test("the room manager's waiting field reads as the room's reason and when it entered that state", () => {
  const room = parseRoom({ ...rawRoom(OPENING, []), status: "paused", waiting: { reason: "budgetReached", sinceMs: 1234 } });
  assert.deepEqual(room.waiting, { reason: "budgetReached", sinceMs: 1234 });
  assert.equal(parseRoom(rawRoom(OPENING, [])).waiting, null, "a room reported without one doesn't wait");
  assert.throws(() => parseRoom({ ...rawRoom(OPENING, []), waiting: { reason: "napping", sinceMs: 1 } }), /waiting/);
});

const gate = { reason: "consensusGate", sinceMs: 100 } as const;
const budget = { reason: "budgetReached", sinceMs: 500 } as const;

test("the chime plays once when a room starts to wait and once more when its reason changes", () => {
  const table: [string, Parameters<typeof chimes>[0], Parameters<typeof chimes>[1], boolean][] = [
    ["a room starts to wait", null, gate, true],
    ["a room first heard of already waiting", undefined, gate, true],
    ["the same wait heard again", gate, gate, false],
    ["the same wait, the room changed otherwise", gate, { ...gate }, false],
    ["the reason changes", gate, budget, true],
    ["the room stops waiting", gate, null, false],
    ["a room that never waits, its seats taking turns", null, null, false],
    ["a new room that doesn't wait", undefined, null, false],
  ];
  for (const [what, before, after, chime] of table) assert.equal(chimes(before, after), chime, what);
});

test("a room that reaches the gate again after another round chimes again", () => {
  // At the gate, then Running for the round, then at the gate once more
  assert.equal(chimes(gate, null), false);
  assert.equal(chimes(null, { reason: "consensusGate", sinceMs: 900 }), true);
});

test("the tab's icon is a thinking orb while the room is Running, waits (and so pulses out of front) while the room waits, and is still otherwise", () => {
  const room = (over: Record<string, unknown>) => parseRoom({ ...rawRoom(OPENING, []), ...over });
  const table: [string, ReturnType<typeof room>, { orb: boolean; waits: boolean }][] = [
    ["running", room({ status: "running" }), { orb: true, waits: false }],
    ["at the gate", room({ status: "atTheGate", waiting: { reason: "consensusGate", sinceMs: 1 } }), { orb: false, waits: true }],
    ["paused, waiting", room({ status: "paused", waiting: { reason: "budgetReached", sinceMs: 1 } }), { orb: false, waits: true }],
    ["paused by the operator", room({ status: "paused", pauseReason: "operator" }), { orb: false, waits: false }],
    ["stopped", room({ status: "stopped" }), { orb: false, waits: false }],
    ["discarded", room({ status: "discarded" }), { orb: false, waits: false }],
  ];
  for (const [what, r, look] of table) assert.deepEqual(roomTabLook(r), look, what);
});
