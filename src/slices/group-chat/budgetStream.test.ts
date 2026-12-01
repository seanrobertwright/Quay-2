/// <reference types="node" />
// The budget in the stream: the 80% notice, the budget reached, a changed budget and Go to the gate
// now each sit between the phase cards as a notice, never as a second list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deadlockGateRoom, OPENING, rawRoom, replyEntry } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";
import { streamCards } from "./phaseCards.ts";

/** What the stream shows, each card by its title and each notice by its text. */
function shown(raw: unknown): string[] {
  return streamCards(parseRoom(raw)).map((item) => (item.kind === "card" ? `[${item.title}]` : item.kind === "notice" ? item.text : item.heading));
}

test("budget notices sit after the card of the phase they happened in, in order", () => {
  const transcript = [
    ...OPENING,
    replyEntry("seat-1", "One."),
    { kind: "budgetNotice", atMs: 2, spentUsd: 8.2, budgetUsd: 10 },
    replyEntry("seat-2", "Two."),
    { kind: "budgetReached", atMs: 3, spentUsd: 10.4, budgetUsd: 10 },
    { kind: "budgetSet", atMs: 4, budgetUsd: 15 },
    { kind: "budgetSet", atMs: 5, budgetUsd: null },
  ];
  assert.deepEqual(shown({ ...rawRoom(transcript, [["seat-1", "answered"], ["seat-2", "answered"]]), status: "paused", pauseReason: "budget" }), [
    "[Opening]",
    "[Proposals]",
    "Spend reached 80% of the room budget: $8.20 of $10.00. Nothing stops.",
    "The budget was reached: $10.40 of $10.00. The room paused: running turns finish and no new turn starts.",
    "The budget was set to $15.00.",
    "The budget was cleared: No budget.",
  ]);
});

test("a room sent to the gate from its budget pause says so before its deadlock summary, not that it reached the round cap", () => {
  const raw = deadlockGateRoom(1);
  const at = raw.transcript.findIndex((entry) => (entry as { phase?: string }).phase === "deadlock");
  raw.transcript.splice(at, 0, { kind: "goingToGate", atMs: 5 });
  const items = shown(raw);
  const summary = items.indexOf("[Round 1 · Deadlock summary]");
  assert.equal(items[summary - 1], "You chose Go to the gate now: the Synthesizer writes one closing turn, then the room goes to its gate.");
  assert.ok(!items.some((item) => item.startsWith("The round cap was reached")), items.join("\n"));
});
