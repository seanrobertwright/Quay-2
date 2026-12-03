// The Group chat stage tab's roster and a seat's record, worked out from the room alone: a row per
// seat and the Synthesizer with its state, CLI, spend and verdict squares, and the record a picked
// seat shows in place of the rail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatClock } from "../../lib/dates.ts";
import { draftEntry, gateRoom, OPENING, rawRoom, replyEntry, reviewEntry, satOutEntries } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";
import { rosterView, seatRecord } from "./rosterView.ts";

const row = (room: ReturnType<typeof parseRoom>, seatId: string) => rosterView(room).rows.find((r) => r.seatId === seatId)!;

test("the roster lists every participant seat, then the Synthesizer, each with its name and CLI", () => {
  const view = rosterView(parseRoom(rawRoom(OPENING, [])));
  assert.deepEqual(
    view.rows.map((r) => [r.name, r.cli, r.synthesizer]),
    [
      ["Claude 1", "Claude", false],
      ["Claude 2", "Claude", false],
      ["Synthesizer", "Claude", true],
    ],
  );
  assert.equal(view.heading, "Seats · 2 and the Synthesizer");
});

test("a row's state follows the seat's turn: working, queued, held while paused, sat out, done, waiting", () => {
  const opening = parseRoom(rawRoom(OPENING, [["seat-1", "queued"], ["seat-2", "queued"]]));
  assert.deepEqual(
    rosterView(opening).rows.map((r) => [r.state, r.stateText]),
    [
      ["queued", "Queued"],
      ["queued", "Queued"],
      ["waiting", "Waiting"],
    ],
    "a seat with no turn yet waits; it is not done",
  );

  const running = parseRoom(
    rawRoom([...OPENING, ...satOutEntries("seat-2", "It timed out.")], [
      ["seat-1", "running"],
      ["seat-2", "satOut"],
    ]),
  );
  assert.deepEqual([row(running, "seat-1").state, row(running, "seat-1").stateText], ["working", "Working"]);
  assert.deepEqual([row(running, "seat-2").state, row(running, "seat-2").stateText], ["satOut", "Sat out"]);
  assert.deepEqual([row(running, "synthesizer").state, row(running, "synthesizer").stateText], ["waiting", "Waiting"]);

  const queued = parseRoom(rawRoom(OPENING, [["seat-1", "queued"], ["seat-2", "answered"]]));
  assert.deepEqual([row(queued, "seat-1").state, row(queued, "seat-1").stateText], ["queued", "Queued"]);
  assert.deepEqual([row(queued, "seat-2").state, row(queued, "seat-2").stateText], ["done", "Done"]);

  const paused = parseRoom({ ...rawRoom(OPENING, [["seat-1", "queued"], ["seat-2", "running"]]), status: "paused", pauseReason: "operator" });
  assert.deepEqual([row(paused, "seat-1").state, row(paused, "seat-1").stateText], ["held", "Held"]);
});

test("a seat whose turn Stop killed reads Stopped on the roster, not sat out", () => {
  const stopped = parseRoom({ ...rawRoom([...OPENING, replyEntry("seat-1", "One.")], [["seat-1", "answered"], ["seat-2", "stopped"]]), status: "stopped" });
  assert.deepEqual([row(stopped, "seat-2").state, row(stopped, "seat-2").stateText], ["stopped", "Stopped"]);
  assert.deepEqual([row(stopped, "seat-1").state, row(stopped, "seat-1").stateText], ["done", "Done"]);
});

test("a row's spend is dollars, or tokens marked unpriced when its CLI reports no dollars", () => {
  const raw = rawRoom(OPENING, []);
  raw.seats = [
    { ...raw.seats[0], spend: { inputTokens: 1000, outputTokens: 234, costUsd: 0.125 } },
    { ...raw.seats[1], cli: "codex", spend: { inputTokens: 1500, outputTokens: 500, costUsd: null } },
  ] as unknown as typeof raw.seats;
  const room = parseRoom(raw);
  assert.equal(row(room, "seat-1").spend, "$0.13");
  assert.equal(row(room, "seat-2").spend, "2,000 tokens · unpriced");
});

test("each Review round gives a participant one verdict square, in text as well: agreed, objected or sat out", () => {
  const raw = { ...gateRoom("noConsensus", "atTheGate", 1), round: 2 };
  const transcript = raw.transcript as unknown[];
  transcript.push(
    { kind: "prompt", atMs: 5, phase: "synthesis", round: 2, seatId: null, text: "You are the Synthesizer." },
    draftEntry(2, "Shard it."),
    { kind: "prompt", atMs: 5, phase: "review", round: 2, seatId: null, text: "Review the draft." },
    reviewEntry("seat-1", "Still fine.\nVERDICT: AGREE", 2, "agree"),
    ...satOutEntries("seat-2", "It timed out.", "review", 2),
  );
  const room = parseRoom(raw);
  assert.deepEqual(row(room, "seat-1").squares.map((s) => [s.verdict, s.text]), [
    ["agreed", "Round 1: agreed"],
    ["agreed", "Round 2: agreed"],
  ]);
  assert.deepEqual(row(room, "seat-2").squares.map((s) => [s.verdict, s.text]), [
    ["objected", "Round 1: objected"],
    ["satOut", "Round 2: sat out"],
  ]);
  assert.deepEqual(row(room, "synthesizer").squares, []);
  const keys = row(room, "seat-1").squares.map((s) => s.key);
  assert.equal(new Set(keys).size, keys.length);
});

test("a benched seat's row is marked Benched", () => {
  const raw = rawRoom([...OPENING, replyEntry("seat-1", "Proposal one.")], [["seat-1", "answered"], ["seat-2", "benched"]]);
  raw.seats = [raw.seats[0], { ...raw.seats[1], benched: true }] as unknown as typeof raw.seats;
  const benched = row(parseRoom(raw), "seat-2");
  assert.deepEqual([benched.benched, benched.state, benched.stateText], [true, "benched", "Benched"]);
  assert.equal(row(parseRoom(raw), "seat-1").benched, false);
});

test("a seat's record gives its perspective and CLI, one row per phase, its totals, and no benched note", () => {
  const raw = gateRoom("noConsensus");
  raw.seats = [{ ...raw.seats[0], perspective: "Security", spend: { inputTokens: 20, outputTokens: 4, costUsd: 0.02 } }, raw.seats[1]] as unknown as typeof raw.seats;
  const record = seatRecord(parseRoom(raw), "seat-1")!;
  assert.deepEqual([record.name, record.cli, record.about], ["Claude 1", "Claude", "Perspective: Security"]);
  assert.deepEqual(
    record.rows.map((r) => [r.phase, r.result, r.time, r.tokens, r.cost]),
    [
      ["Proposals", "Answered", formatClock(2), "12 tokens", "$0.01"],
      ["Round 1 · Review", "Agree", formatClock(4), "12 tokens", "$0.01"],
    ],
  );
  assert.equal(record.totals, "Total: 24 tokens · $0.02");
  assert.equal(record.benchedNote, null);
});

test("a seat's record says when it has no perspective, when its turn sat out, and when it is unpriced", () => {
  const raw = rawRoom([...OPENING, ...satOutEntries("seat-2", "It timed out.")], [["seat-1", "running"], ["seat-2", "satOut"]]);
  raw.seats = [raw.seats[0], { ...raw.seats[1], cli: "codex", spend: { inputTokens: 30, outputTokens: 5, costUsd: null } }] as unknown as typeof raw.seats;
  const room = parseRoom(raw);
  const record = seatRecord(room, "seat-2")!;
  assert.equal(record.about, "Perspective: none, a generalist");
  assert.deepEqual(record.rows.map((r) => [r.phase, r.result, r.time, r.tokens, r.cost]), [["Proposals", "Sat out: It timed out.", "—", "—", "—"]]);
  assert.equal(record.totals, "Total: 35 tokens · unpriced: its CLI reports no dollars, so it doesn't count against the room budget");
  assert.deepEqual(seatRecord(room, "seat-1")!.rows.map((r) => r.result), ["Working"]);
});

test("the Synthesizer's record has its drafts and says it never votes", () => {
  const record = seatRecord(parseRoom(gateRoom("consensus")), "synthesizer")!;
  assert.equal(record.about, "The Synthesizer: it drafts the plan and never votes.");
  assert.deepEqual(record.rows.map((r) => [r.phase, r.result]), [["Round 1 · Synthesis", "Answered"]]);
});

test("a benched seat's record carries a note, and an unknown seat has no record", () => {
  const raw = rawRoom([...OPENING, replyEntry("seat-1", "Proposal one.")], [["seat-1", "answered"], ["seat-2", "benched"]]);
  raw.seats = [raw.seats[0], { ...raw.seats[1], benched: true }] as unknown as typeof raw.seats;
  const room = parseRoom(raw);
  assert.equal(seatRecord(room, "seat-2")!.benchedNote, "Benched after sitting out two phases in a row. It gets no more turns, and it still counts in the quorum.");
  assert.equal(seatRecord(room, "seat-9"), null);
});

test("a priced seat whose runs used tokens but came to $0 shows its dollars and those runs' tokens as unpriced", () => {
  const raw = rawRoom(OPENING, []);
  const mixed = { inputTokens: 3000, outputTokens: 300, costUsd: 0.5, unpricedInputTokens: 2000, unpricedOutputTokens: 200 };
  raw.seats = [{ ...raw.seats[0], cli: "opencode", spend: mixed }, raw.seats[1]] as unknown as typeof raw.seats;
  const room = parseRoom(raw);
  assert.equal(row(room, "seat-1").spend, "$0.50 · 2,200 tokens unpriced");
  assert.equal(
    seatRecord(room, "seat-1")!.totals,
    "Total: 3,300 tokens · $0.50 · 2,200 tokens unpriced: runs that reported $0 for their tokens don't count against the room budget",
  );
});
