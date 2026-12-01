// The tab says how many of the room's turns are working and how many are queued for a worker pool
// slot. A queued turn's tile is covered with the other tile states in phaseCards.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom, type Room } from "./roomTypes.ts";
import { turnsLine } from "./turnsLine.ts";
import { OPENING, rawRoom } from "./roomFixtures.ts";

function room(turns: [string, string][]): Room {
  return parseRoom(rawRoom(OPENING, turns));
}

test("the turns line says how many turns are working and how many are queued", () => {
  const cases: { turns: [string, string][]; line: string | null }[] = [
    { turns: [["seat-1", "running"], ["seat-2", "queued"]], line: "1 turn working · 1 queued" },
    { turns: [["seat-1", "running"], ["seat-2", "running"]], line: "2 turns working · 0 queued" },
    { turns: [["seat-1", "queued"], ["seat-2", "queued"]], line: "0 turns working · 2 queued" },
    { turns: [["seat-1", "answered"], ["seat-2", "failed"]], line: null },
  ];
  for (const { turns, line } of cases) {
    assert.equal(turnsLine(room(turns)), line, JSON.stringify(turns));
  }
});

test("while the room is paused the pool line counts the turns finishing and the turns held", () => {
  const paused = (turns: [string, string][]) => parseRoom({ ...rawRoom(OPENING, turns), status: "paused", pauseReason: "operator" });
  assert.equal(turnsLine(paused([["seat-1", "running"], ["seat-2", "queued"]])), "1 turn finishing · 1 held");
  assert.equal(turnsLine(paused([["seat-1", "queued"], ["seat-2", "queued"]])), "0 turns finishing · 2 held");
  assert.equal(turnsLine(paused([["seat-1", "answered"], ["seat-2", "answered"]])), null);
});
