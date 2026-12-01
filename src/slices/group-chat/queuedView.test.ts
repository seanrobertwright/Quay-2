// A turn waiting for a worker pool slot shows as queued in the tab, and the tab says how many of the
// room's turns are working and how many are queued.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom, type Room } from "./roomTypes.ts";
import { streamRows } from "./streamView.ts";
import { turnsLine } from "./turnsLine.ts";
import { OPENING, rawRoom } from "./roomFixtures.ts";

function room(turns: [string, string][]): Room {
  return parseRoom(rawRoom(OPENING, turns));
}

test("a queued turn shows as queued, after the seats writing", () => {
  const rows = streamRows(
    room([
      ["seat-1", "queued"],
      ["seat-2", "running"],
    ]),
  );
  assert.deepEqual(
    rows.slice(2).map(({ speaker, kind, text }) => ({ speaker, kind, text })),
    [
      { speaker: "Claude 2", kind: "writing", text: "Writing a proposal…" },
      { speaker: "Claude 1", kind: "queued", text: "Queued for a pool slot" },
    ],
  );
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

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
