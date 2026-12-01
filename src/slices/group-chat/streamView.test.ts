// What a Group chat stage tab lists: Quay's Opening and prompt word for word, each reply as it
// arrives, a failed turn as failed, and the seats still writing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom, type Room } from "./roomTypes.ts";
import { streamRows } from "./streamView.ts";
import { OPENING, PROBLEM, PROMPT, rawRoom, replyEntry } from "./roomFixtures.ts";

function room(transcript: unknown[], turns: [string, string][]): Room {
  return parseRoom(rawRoom(transcript, turns));
}

test("the stream lists each entry in order, with who said it", () => {
  const rows = streamRows(
    room(
      [
        ...OPENING,
        replyEntry("seat-2", "Cache the index."),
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
      { speaker: "Quay", kind: "problem", heading: "Opening", text: PROBLEM },
      { speaker: "Quay", kind: "prompt", heading: "Proposals", text: PROMPT },
      { speaker: "Claude 2", kind: "reply", heading: "Proposal", text: "Cache the index." },
      { speaker: "Claude 1", kind: "failed", heading: "Turn failed", text: "Claude returned an empty reply." },
    ],
  );
});

test("a seat whose turn is running shows as writing, after what has arrived", () => {
  const rows = streamRows(
    room(
      [...OPENING, replyEntry("seat-1", "Mine.")],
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

test("a truncated reply says so", () => {
  const [, , truncated] = streamRows(
    room([...OPENING, replyEntry("seat-1", "Long…", true)], []),
  );
  assert.equal(truncated.note, "Quay kept only the first part of this reply.");
});

test("every row has a key of its own", () => {
  const rows = streamRows(
    room(
      [
        ...OPENING,
        replyEntry("seat-1", "A."),
        replyEntry("seat-2", "B."),
      ],
      [],
    ),
  );
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

test("a room that doesn't parse is refused with what was wrong", () => {
  assert.throws(() => parseRoom({ id: "../x" }), /Group chat room/);
});

test("a PiG seat's reply shows under its name, with the tokens and dollars it reported", () => {
  const raw = rawRoom([...OPENING, replyEntry("seat-2", "Read the lockfile first.")], [["seat-2", "answered"]]);
  const pigSeat = { id: "seat-2", name: "PiG", cli: "pig", sessionId: "01a22f1b-003a-75ae-8461-484d8591f7f5" };
  const parsed = parseRoom({ ...raw, seats: [raw.seats[0], pigSeat] });
  assert.equal(parsed.seats[1].cli, "pig");
  const reply = parsed.transcript.find((entry) => entry.kind === "reply");
  assert.deepEqual(reply?.kind === "reply" ? reply.usage : null, { inputTokens: 10, outputTokens: 2, costUsd: 0.01 });
  const row = streamRows(parsed).find((r) => r.kind === "reply");
  assert.equal(row?.speaker, "PiG");
  assert.equal(row?.text, "Read the lockfile first.");
});
