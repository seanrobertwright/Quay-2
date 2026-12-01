// Failed turns in the stage tab's stream, worked out from the room alone: a run waiting for its
// retry, a re-prompt, a seat that sat out or was benched, and the pauses for too few answers and a
// failed Synthesizer. Each shows as a notice between the cards or as a tile state, never as a
// second list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatClock } from "../../lib/dates.ts";
import { controlsView } from "./controlsView.ts";
import { streamCards, type PhaseCard, type StreamItem } from "./phaseCards.ts";
import { draftEntry, gateRoom, OPENING, rawRoom, replyEntry, reviewEntry } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";

const RETRY_AT = 1_764_460_830_000;

const card = (items: StreamItem[], title: string) => items.find((item): item is PhaseCard => item.kind === "card" && item.title === title)!;
const notices = (items: StreamItem[]) => items.flatMap((item) => (item.kind === "notice" ? [item.text] : []));

test("a run waiting for its retry shows as Retrying on its tile, and its notice says when Quay tries again", () => {
  const failed = { kind: "failed", atMs: 3, phase: "proposals", round: 0, seatId: "seat-1", reason: "It timed out.", retryAtMs: RETRY_AT };
  const raw = rawRoom([...OPENING, failed, replyEntry("seat-2", "Proposal two.")], []);
  raw.turns = [
    { seatId: "seat-1", state: "retrying", verdict: null, retryAtMs: RETRY_AT } as (typeof raw.turns)[number],
    { seatId: "seat-2", state: "answered", verdict: null },
  ];
  const items = streamCards(parseRoom(raw));
  const tile = card(items, "Proposals").tiles.find((t) => t.seatId === "seat-1")!;
  assert.deepEqual([tile.state, tile.stateText], ["retrying", `Retrying at ${formatClock(RETRY_AT)}: It timed out.`]);
  assert.deepEqual(notices(items), [`Claude 1's run in Proposals failed: It timed out. Quay tries again at ${formatClock(RETRY_AT)}.`]);
});

test("a re-prompt shows on its card word for word with a notice, and the tile shows the seat's latest answer", () => {
  const raw = gateRoom("consensus");
  const transcript = raw.transcript as unknown[];
  const at = transcript.findIndex((e) => (e as { kind: string; phase?: string; seatId?: string }).kind === "reply" && (e as { phase?: string }).phase === "review" && (e as { seatId?: string }).seatId === "seat-1");
  transcript.splice(
    at,
    1,
    reviewEntry("seat-1", "I think so.", 1, null),
    { kind: "reprompt", atMs: 4, phase: "review", round: 1, seatId: "seat-1", text: "Quay couldn't read your last reply. End with a verdict line." },
    reviewEntry("seat-1", "Yes.\nVERDICT: AGREE", 1, "agree"),
  );
  const items = streamCards(parseRoom(raw));
  const review = card(items, "Round 1 · Review");
  assert.deepEqual(review.seatPrompts.map(({ to, text }) => ({ to, text })), [
    { to: "Claude 1", text: "Quay couldn't read your last reply. End with a verdict line." },
  ]);
  const tile = review.tiles.find((t) => t.seatId === "seat-1")!;
  assert.deepEqual([tile.state, tile.verdict, tile.preview], ["answered", "Agree", "Yes.\nVERDICT: AGREE"]);
  assert.deepEqual(review.tally, { agree: 2, object: 0, satOut: 0 });
  assert.deepEqual(notices(items), ["Quay couldn't read Claude 1's answer in Round 1 · Review, so it asked once more."]);
  assert.equal(new Set(items.map((item) => item.key)).size, items.length);
});

test("a seat that sits out two phases in a row is benched: both notices show, and its later tiles say Benched", () => {
  const satOut = (phase: string, round: number) => [
    { kind: "failed", atMs: 3, phase, round, seatId: "seat-2", reason: "It timed out.", retryAtMs: null },
    { kind: "satOut", atMs: 3, phase, round, seatId: "seat-2", reason: "It timed out." },
  ];
  const transcript = [
    ...OPENING,
    replyEntry("seat-1", "Proposal one."),
    ...satOut("proposals", 0),
    { kind: "prompt", atMs: 3, phase: "synthesis", round: 1, seatId: null, text: "You are the Synthesizer." },
    draftEntry(1),
    { kind: "prompt", atMs: 3, phase: "review", round: 1, seatId: null, text: "Review the draft." },
    reviewEntry("seat-1", "Fine.\nVERDICT: AGREE", 1, "agree"),
    ...satOut("review", 1),
    { kind: "benched", atMs: 3, phase: "review", round: 1, seatId: "seat-2" },
    { kind: "prompt", atMs: 5, phase: "synthesis", round: 2, seatId: null, text: "You are the Synthesizer." },
    draftEntry(2),
    { kind: "prompt", atMs: 6, phase: "review", round: 2, seatId: null, text: "Review the draft." },
  ];
  const raw = { ...rawRoom(transcript, []), phase: "review", round: 2 };
  raw.seats = [raw.seats[0], { ...raw.seats[1], benched: true } as (typeof raw.seats)[number]];
  raw.turns = [
    { seatId: "seat-1", state: "running", verdict: null },
    { seatId: "seat-2", state: "benched", verdict: null },
  ];
  const items = streamCards(parseRoom(raw));
  assert.deepEqual(notices(items), [
    "Claude 2 sat out Proposals: It timed out.",
    "Claude 2 sat out Round 1 · Review: It timed out.",
    "Claude 2 sat out two phases in a row and is benched: it gets no further turn, and still counts in the quorum.",
  ]);
  const benched = card(items, "Round 2 · Review").tiles.find((t) => t.seatId === "seat-2")!;
  assert.deepEqual([benched.state, benched.stateText], ["benched", "Benched: it sat out two phases in a row"]);
  assert.equal(card(items, "Round 1 · Review").tiles.find((t) => t.seatId === "seat-2")!.stateText, "Sat out: It timed out.");
});

test("a pause for too few answers or a failed Synthesizer shows as a notice, and the status says why", () => {
  const tooFew = { kind: "paused", atMs: 4, phase: "proposals", round: 0, reason: "tooFewAnswers" };
  const room = parseRoom({ ...rawRoom([...OPENING, replyEntry("seat-1", "Proposal one."), tooFew], []), status: "paused", pauseReason: "tooFewAnswers" });
  assert.deepEqual(notices(streamCards(room)), ["The room paused: fewer than 2 participants answered Proposals. Resume runs their failed turns again."]);
  assert.deepEqual([controlsView(room).status, controlsView(room).pause, controlsView(room).canStop], ["Paused: too few answers", "resume", true]);

  const synthesis = [
    { kind: "prompt", atMs: 3, phase: "synthesis", round: 1, seatId: null, text: "You are the Synthesizer." },
    { kind: "failed", atMs: 3, phase: "synthesis", round: 1, seatId: "synthesizer", reason: "Claude returned an empty reply.", retryAtMs: null },
    { kind: "paused", atMs: 4, phase: "synthesis", round: 1, reason: "synthesizerFailed" },
  ];
  const failed = parseRoom({
    ...rawRoom([...OPENING, replyEntry("seat-1", "One."), replyEntry("seat-2", "Two."), ...synthesis], []),
    status: "paused",
    pauseReason: "synthesizerFailed",
    phase: "synthesis",
    round: 1,
    turns: [{ seatId: "synthesizer", state: "failed", verdict: null }],
  });
  const items = streamCards(failed);
  assert.deepEqual(notices(items), ["The room paused: Synthesizer's turn in Round 1 · Synthesis failed twice. Resume runs it again."]);
  assert.equal(card(items, "Round 1 · Synthesis").synthesizer?.stateText, "Failed: Claude returned an empty reply.");
  assert.equal(controlsView(failed).status, "Paused: the Synthesizer failed");
});
