// What a Group chat stage tab lists: Quay's Opening and prompt word for word, each reply as it
// arrives, a failed turn as failed, and the seats still writing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom, type Room } from "./roomTypes.ts";
import { streamRows } from "./streamView.ts";
import { deadlockGateRoom, gateRoom, OPENING, plan, PROBLEM, PROMPT, rawRoom, replyEntry, reviewEntry, SUMMARY_TEXT } from "./roomFixtures.ts";

function room(transcript: unknown[], turns: [string, string][]): Room {
  return parseRoom(rawRoom(transcript, turns));
}

test("the stream lists each entry in order, with who said it", () => {
  const rows = streamRows(
    room(
      [
        ...OPENING,
        replyEntry("seat-2", "Cache the index."),
        { kind: "failed", atMs: 3, phase: "proposals", round: 0, seatId: "seat-1", reason: "Claude returned an empty reply." },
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

test("rounds show Quay's prompts, the Synthesizer's draft with its open disagreements, and each Review answer with its verdict", () => {
  const rows = streamRows(parseRoom(gateRoom("noConsensus")));
  assert.deepEqual(
    rows.slice(4).map(({ speaker, kind, heading, text, verdict, disagreements, note }) => ({ speaker, kind, heading, text, verdict, disagreements, note })),
    [
      { speaker: "Quay", kind: "prompt", heading: "Round 1 · Synthesis", text: "You are the Synthesizer.", verdict: undefined, disagreements: undefined, note: undefined },
      { speaker: "Synthesizer", kind: "draft", heading: "Round 1 · Draft", text: plan(), verdict: undefined, disagreements: "- Hash or normalise?", note: undefined },
      { speaker: "Quay", kind: "prompt", heading: "Round 1 · Review", text: "Review the draft.", verdict: undefined, disagreements: undefined, note: undefined },
      { speaker: "Claude 1", kind: "reply", heading: "Round 1 · Review answer", text: "Fine.\nVERDICT: AGREE", verdict: "Agree", disagreements: undefined, note: undefined },
      { speaker: "Claude 2", kind: "reply", heading: "Round 1 · Review answer", text: "No tests.\nVERDICT: OBJECT", verdict: "Object", disagreements: undefined, note: undefined },
    ],
  );
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

test("a Review answer without a verdict line shows as unreadable, and keys stay unique across rounds", () => {
  const raw = gateRoom("consensus", "atTheGate", 2);
  (raw.transcript as unknown[]).push(
    { kind: "prompt", atMs: 5, phase: "review", round: 1, seatId: null, text: "Round one's Review." },
    reviewEntry("seat-1", "I think so.", 1, null),
    { kind: "failed", atMs: 5, phase: "synthesis", round: 1, seatId: "synthesizer", reason: "The draft has no Rationale heading." },
  );
  const rows = streamRows(parseRoom(raw));
  const unreadable = rows.find((r) => r.text === "I think so.");
  assert.equal(unreadable?.note, "Unreadable: it doesn't end in a verdict line, so it counts as no answer.");
  const failed = rows.find((r) => r.kind === "failed");
  assert.deepEqual([failed?.speaker, failed?.heading], ["Synthesizer", "Turn failed"]);
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

test("a Review prompt sent to one seat only shows word for word and says which seat it went to", () => {
  const raw = gateRoom("consensus", "atTheGate", 2);
  // The fixture already holds round 2's Review prompt to the room, "Review the draft."
  (raw.transcript as unknown[]).push({ kind: "prompt", atMs: 5, phase: "review", round: 2, seatId: "seat-2", text: "Claude 2's Review." });
  const rows = streamRows(parseRoom(raw));
  const own = rows.find((r) => r.text === "Claude 2's Review.");
  assert.deepEqual([own?.speaker, own?.heading, own?.note], ["Quay", "Round 2 · Review", "Sent to Claude 2 only, without its own objection."]);
  const shared = rows.find((r) => r.text === "Review the draft.");
  assert.deepEqual([shared?.heading, shared?.note], ["Round 2 · Review", undefined]);
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

test("the Synthesizer and the Review seats show as writing in their phase", () => {
  const synthesis = { ...rawRoom(OPENING, [["synthesizer", "running"]]), phase: "synthesis", round: 1 };
  assert.deepEqual(
    streamRows(parseRoom(synthesis)).slice(-1).map(({ speaker, text }) => ({ speaker, text })),
    [{ speaker: "Synthesizer", text: "Writing the draft…" }],
  );
  const review = { ...rawRoom(OPENING, [["seat-1", "running"]]), phase: "review", round: 2 };
  assert.deepEqual(
    streamRows(parseRoom(review)).slice(-1).map(({ speaker, heading, text }) => ({ speaker, heading, text })),
    [{ speaker: "Claude 1", heading: "Round 2 · Review", text: "Writing a Review answer…" }],
  );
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

test("an interjection shows where it was sent, from the operator, labelled with the phase it joins", () => {
  const sent = { kind: "interjection", atMs: 3, phase: "synthesis", round: 1, text: "Mind the tests." };
  const rows = streamRows(room([...OPENING, sent, { ...sent, text: "And the docs." }], [["seat-1", "running"], ["seat-2", "running"]]));
  const shown = rows.filter((row) => row.kind === "interjection");
  assert.deepEqual(
    shown.map(({ speaker, heading, text }) => ({ speaker, heading, text })),
    [
      { speaker: "You", heading: "Interjection · joins Round 1 · Synthesis", text: "Mind the tests." },
      { speaker: "You", heading: "Interjection · joins Round 1 · Synthesis", text: "And the docs." },
    ],
  );
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length, "every row has its own key");
});

test("while the room is paused a queued turn shows as held", () => {
  const paused = parseRoom({ ...rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "queued"]]), status: "paused", pauseReason: "operator" });
  const queued = streamRows(paused).find((row) => row.kind === "queued");
  assert.equal(queued?.text, "Held while the room is paused");
});

test("an interjection sent during a Review that took the room to its gate says no seat got it", () => {
  const raw = gateRoom("consensus");
  const late = { kind: "interjection", atMs: 4, phase: "synthesis", round: 2, text: "Mind the tests." };
  const joined = { kind: "interjection", atMs: 2, phase: "review", round: 1, text: "And the docs." };
  const rows = streamRows(parseRoom({ ...raw, transcript: [...raw.transcript, joined, late] }));
  assert.deepEqual(
    rows.filter((row) => row.kind === "interjection").map((row) => row.heading),
    ["Interjection · joins Round 1 · Review", "Interjection · the room went to its gate instead of Round 2 · Synthesis, so no seat got it"],
  );
});

test("an interjection sent during the capped Review says it joins the deadlock summary, or that no seat got it at a Consensus gate", () => {
  const sent = { kind: "interjection", atMs: 4, phase: "deadlock", round: 3, text: "Mind the tests." };
  const heading = (raw: { transcript: unknown[] }) =>
    streamRows(parseRoom({ ...raw, transcript: [...raw.transcript, sent] })).find((row) => row.kind === "interjection")?.heading;
  assert.equal(heading(deadlockGateRoom(3)), "Interjection · joins Round 3 · Deadlock summary");
  assert.equal(heading(gateRoom("consensus", "atTheGate", 3)), "Interjection · the room went to its gate instead of Round 3 · Deadlock summary, so no seat got it");
});

test("the deadlock summary shows in full as the Synthesizer's, after Quay's prompt for it", () => {
  const rows = streamRows(parseRoom(deadlockGateRoom(3)));
  assert.deepEqual(
    rows.slice(-2).map(({ key, speaker, kind, heading, text }) => ({ key, speaker, kind, heading, text })),
    [
      { key: "prompt:deadlock:3:", speaker: "Quay", kind: "prompt", heading: "Round 3 · Deadlock summary", text: "Write the deadlock summary." },
      { key: "deadlock:3", speaker: "Synthesizer", kind: "deadlock", heading: "Round 3 · Deadlock summary", text: SUMMARY_TEXT },
    ],
  );
});

test("the Synthesizer writing the deadlock summary shows as writing it", () => {
  const raw = { ...deadlockGateRoom(2), status: "running", gate: null, turns: [{ seatId: "synthesizer", state: "running", verdict: null }] };
  raw.transcript = raw.transcript.filter((entry) => (entry as { kind: string }).kind !== "deadlock");
  const rows = streamRows(parseRoom(raw));
  const last = rows[rows.length - 1];
  assert.deepEqual(last && { speaker: last.speaker, kind: last.kind, heading: last.heading, text: last.text }, {
    speaker: "Synthesizer",
    kind: "writing",
    heading: "Round 2 · Deadlock summary",
    text: "Writing the deadlock summary…",
  });
});
