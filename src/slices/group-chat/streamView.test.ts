// What a Group chat stage tab lists: Quay's Opening and prompt word for word, each reply as it
// arrives, a failed turn as failed, and the seats still writing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom, type Room } from "./roomTypes.ts";
import { streamRows } from "./streamView.ts";

const PROMPT = "You are a participant in a Group chat.\n\nThe problem:\n\nWhy is it slow?";

function room(transcript: unknown[], turns: [string, string][]): Room {
  return parseRoom({
    id: "0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e6f",
    folder: "E:/repo",
    createdAtMs: 1_764_460_800_000,
    status: "running",
    statusSinceMs: 1_764_460_800_000,
    phase: "proposals",
    setup: { problem: "Why is it slow?" },
    seats: [
      { id: "seat-1", name: "Claude 1", cli: "claude", sessionId: null },
      { id: "seat-2", name: "Claude 2", cli: "claude", sessionId: null },
    ],
    turns: turns.map(([seatId, state]) => ({ seatId, state })),
    treeSnapshot: { changed: [] },
    transcript,
  });
}

const opening = [
  { kind: "problem", atMs: 1, text: "Why is it slow?" },
  { kind: "prompt", atMs: 1, phase: "proposals", text: PROMPT },
];
const usage = { inputTokens: 10, outputTokens: 2, costUsd: 0.01 };

test("the stream lists each entry in order, with who said it", () => {
  const rows = streamRows(
    room(
      [
        ...opening,
        { kind: "reply", atMs: 2, phase: "proposals", seatId: "seat-2", text: "Cache the index.", cut: false, usage },
        { kind: "failed", atMs: 3, phase: "proposals", seatId: "seat-1", reason: "Claude returned an empty reply." },
      ],
      [
        ["seat-1", "failed"],
        ["seat-2", "answered"],
      ],
    ),
  );
  assert.deepEqual(
    rows.map(({ speaker, kind, heading, text }) => ({ speaker, kind, heading, text })),
    [
      { speaker: "Quay", kind: "problem", heading: "Opening", text: "Why is it slow?" },
      { speaker: "Quay", kind: "prompt", heading: "Proposals", text: PROMPT },
      { speaker: "Claude 2", kind: "reply", heading: "Proposal", text: "Cache the index." },
      { speaker: "Claude 1", kind: "failed", heading: "Turn failed", text: "Claude returned an empty reply." },
    ],
  );
});

test("a seat whose turn is running shows as writing, after what has arrived", () => {
  const rows = streamRows(
    room(
      [...opening, { kind: "reply", atMs: 2, phase: "proposals", seatId: "seat-1", text: "Mine.", cut: false, usage }],
      [
        ["seat-1", "answered"],
        ["seat-2", "running"],
      ],
    ),
  );
  assert.deepEqual(
    rows.slice(2).map(({ speaker, kind, text }) => ({ speaker, kind, text })),
    [
      { speaker: "Claude 1", kind: "reply", text: "Mine." },
      { speaker: "Claude 2", kind: "writing", text: "Writing a proposal…" },
    ],
  );
});

test("a cut reply says so", () => {
  const [, , cut] = streamRows(
    room([...opening, { kind: "reply", atMs: 2, phase: "proposals", seatId: "seat-1", text: "Long…", cut: true, usage }], []),
  );
  assert.equal(cut.note, "Quay kept the first 1 MB of this reply.");
});

test("every row has a key of its own", () => {
  const rows = streamRows(
    room(
      [
        ...opening,
        { kind: "reply", atMs: 2, phase: "proposals", seatId: "seat-1", text: "A.", cut: false, usage },
        { kind: "reply", atMs: 2, phase: "proposals", seatId: "seat-2", text: "B.", cut: false, usage },
      ],
      [],
    ),
  );
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

test("a room that doesn't parse is refused with what was wrong", () => {
  assert.throws(() => parseRoom({ id: "../x" }), /Group chat room/);
});
