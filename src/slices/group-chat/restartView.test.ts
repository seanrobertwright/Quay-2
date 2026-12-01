// Restart and crash in the stage tab, worked out from the room alone: a room Quay stopping
// interrupted, a room whose folder wasn't found at startup and a room whose save failed each show a
// notice between the cards and say why in the status, and the facts count the cut-off turns. The
// bands for these pauses are the control bar's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { controlsView } from "./controlsView.ts";
import { gateView } from "./gateView.ts";
import { streamCards, type StreamItem } from "./phaseCards.ts";
import { gateRoom, OPENING, rawRoom, replyEntry } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";

const notices = (items: StreamItem[]) => items.flatMap((item) => (item.kind === "notice" ? [item.text] : []));

function pausedFor(reason: string) {
  const paused = { kind: "paused", atMs: 4, phase: "proposals", round: 0, reason };
  return parseRoom({
    ...rawRoom([...OPENING, replyEntry("seat-1", "Proposal one."), paused], [["seat-1", "answered"], ["seat-2", "queued"]]),
    status: "paused",
    pauseReason: reason,
  });
}

test("each pause Quay stopping or a failed save leaves shows a notice, and the status says why", () => {
  const table: [string, string, string][] = [
    [
      "interrupted",
      "Paused: interrupted when Quay stopped",
      "The room paused: it was running when Quay stopped. Resume checks the working tree, then runs again only the turns that were cut off.",
    ],
    [
      "folderNotFound",
      "Paused: folder not found",
      "The room paused: its folder wasn't there when Quay started. Resume works once the folder is back; Stop works now.",
    ],
    [
      "saveFailed",
      "Paused: a save failed",
      "The room paused: Quay couldn't save it. Replies that finish are held until Try again saves them; no new turn starts.",
    ],
  ];
  for (const [reason, status, notice] of table) {
    const room = pausedFor(reason);
    assert.deepEqual(notices(streamCards(room)), [notice], reason);
    const controls = controlsView(room);
    assert.deepEqual([controls.status, controls.pause, controls.canStop], [status, "resume", true], reason);
  }
});

test("the facts count the turns Quay stopping cut off, and say nothing when none were", () => {
  const raw = gateRoom("consensus");
  assert.equal(gateView(parseRoom(raw))?.facts.some((f) => f.key === "cutOff"), false);
  (raw.gate.facts as Record<string, unknown>).cutOffTurns = 2;
  const fact = gateView(parseRoom(raw))?.facts.find((f) => f.key === "cutOff");
  assert.deepEqual(fact && [fact.label, fact.value], ["Cut off when Quay stopped", "2 turns"]);
  (raw.gate.facts as Record<string, unknown>).cutOffTurns = 1;
  assert.equal(gateView(parseRoom(raw))?.facts.find((f) => f.key === "cutOff")?.value, "1 turn");
});

test("a paused room carries the seats Quay stopping cut off and why its save failed, and older rooms parse without them", () => {
  const older = pausedFor("interrupted");
  assert.deepEqual([older.cutOffSeatIds, older.saveError], [[], null]);
  const interrupted = parseRoom({ ...rawRoom(OPENING, [["seat-1", "queued"]]), status: "paused", pauseReason: "interrupted", cutOffSeatIds: ["seat-1"] });
  assert.deepEqual(interrupted.cutOffSeatIds, ["seat-1"]);
  const failed = parseRoom({ ...rawRoom(OPENING, [["seat-1", "queued"]]), status: "paused", pauseReason: "saveFailed", saveError: "The disk is full." });
  assert.equal(failed.saveError, "The disk is full.");
});
