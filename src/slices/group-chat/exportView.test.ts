// What the tab's Export menu offers: Export transcript always, and Export plan once a draft exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom } from "./roomTypes.ts";
import { exportView } from "./exportView.ts";
import { draftEntry, gateRoom, OPENING, rawRoom, replyEntry } from "./roomFixtures.ts";

test("a room with no draft yet offers only its transcript", () => {
  const view = exportView(parseRoom(rawRoom([...OPENING, replyEntry("seat-1", "Proposal one.")], [["seat-2", "running"]])));
  assert.equal(view.canExportPlan, false);
  assert.equal(view.planNote, "There is a plan to export once the Synthesizer has written a draft.");
});

test("a room with a draft offers its plan too, before the gate and at it", () => {
  const drafted = rawRoom([...OPENING, replyEntry("seat-1", "p"), replyEntry("seat-2", "q"), draftEntry(1)], [["seat-1", "running"]]);
  assert.equal(exportView(parseRoom(drafted)).canExportPlan, true);
  assert.equal(exportView(parseRoom(drafted)).planNote, null);
  assert.equal(exportView(parseRoom(gateRoom("consensus"))).canExportPlan, true);
  assert.equal(exportView(parseRoom(gateRoom("noConsensus", "discarded"))).canExportPlan, true);
});
