// A debate room as the tab draws it: the room parser, the Debate chip, the Debate card with each
// seat's "to" line, and the phase an interjection joins. Worked out from the room alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { progressChips } from "./controlBarView.ts";
import { controlsView } from "./controlsView.ts";
import { pauseBand } from "./pauseBand.ts";
import { streamCards, type PhaseCard } from "./phaseCards.ts";
import { OPENING, PROBLEM, rawRoom, replyEntry, USAGE } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";

const debating = (over: Record<string, unknown> = {}) => ({ ...rawRoom(OPENING, []), setup: { problem: PROBLEM, roundCap: 3, debate: true }, ...over });

/** A Debate reply from `seatId`, addressed to `to`. */
const debateReply = (seatId: string, text: string, to: string[]) => ({
  kind: "reply",
  atMs: 3,
  phase: "debate",
  round: 0,
  seatId,
  text,
  truncated: false,
  usage: USAGE,
  verdict: null,
  to,
});

const chips = (raw: unknown) => progressChips(parseRoom(raw)).map((chip) => `${chip.label}:${chip.state}`);

test("a room saved before the Debate round reads back with it off, and its replies address no one", () => {
  const room = parseRoom(rawRoom([...OPENING, replyEntry("seat-1", "Proposal one.")], [["seat-1", "answered"]]));
  assert.equal(room.setup.debate, false);
  const reply = room.transcript.find((e) => e.kind === "reply");
  assert.deepEqual(reply?.kind === "reply" ? reply.to : null, []);
  assert.equal(parseRoom(debating()).setup.debate, true);
});

test("a Debate chip sits between Proposals and round 1 in a debate room only", () => {
  assert.deepEqual(chips({ ...debating(), phase: "proposals" }), [
    "Opening:done",
    "Proposals:now",
    "Debate:upcoming",
    "Round 1:upcoming",
    "Round 2:upcoming",
    "Round 3:upcoming",
    "Gate:upcoming",
  ]);
  assert.deepEqual(chips({ ...debating(), phase: "debate" }), [
    "Opening:done",
    "Proposals:done",
    "Debate:now",
    "Round 1:upcoming",
    "Round 2:upcoming",
    "Round 3:upcoming",
    "Gate:upcoming",
  ]);
  assert.deepEqual(chips({ ...debating(), phase: "synthesis", round: 1 }).slice(0, 4), ["Opening:done", "Proposals:done", "Debate:done", "Round 1:now"]);
  assert.ok(!chips({ ...rawRoom(OPENING, []), phase: "synthesis", round: 1 }).some((chip) => chip.startsWith("Debate")));
});

test("the Debate shows as a phase card whose tiles say whom each reply addressed", () => {
  const long = Array.from({ length: 605 }, (_, i) => `w${i}`).join(" ");
  const transcript = [
    ...OPENING,
    replyEntry("seat-1", "Proposal one."),
    replyEntry("seat-2", "Proposal two."),
    { kind: "prompt", atMs: 2, phase: "debate", round: 0, seatId: "seat-1", text: "This is the Debate: to Claude 1." },
    { kind: "prompt", atMs: 2, phase: "debate", round: 0, seatId: "seat-2", text: "This is the Debate: to Claude 2." },
    debateReply("seat-1", "## To Claude 2\n\n- Objection: too slow.", ["Claude 2"]),
    debateReply("seat-2", `## To Claude 1\n\n${long}`, ["Claude 1"]),
  ];
  const room = parseRoom({ ...debating({ transcript }), phase: "debate", turns: [{ seatId: "seat-1", state: "answered", verdict: null }, { seatId: "seat-2", state: "answered", verdict: null }] });
  const card = streamCards(room).find((item): item is PhaseCard => item.kind === "card" && item.phase === "debate");
  assert.ok(card, "the stream has a Debate card");
  assert.equal(card.title, "Debate");
  assert.equal(card.summary, "2 replies");
  assert.deepEqual(card.seatPrompts.map((p) => p.caption), ["Sent to Claude 1 only.", "Sent to Claude 2 only."]);
  assert.deepEqual(card.tiles.map((t) => [t.name, t.to]), [["Claude 1", "to Claude 2"], ["Claude 2", "to Claude 1"]]);
  // Opened, a reply shows as plain text, cut where Quay cut the copy it passed on: 600 words, its
  // heading's four included
  assert.equal(card.tiles[0].reply?.shared, "## To Claude 2\n\n- Objection: too slow.");
  assert.equal(card.tiles[0].reply?.pastCut, null);
  const cut = card.tiles[1].reply;
  assert.equal(cut?.shared.split(/\s+/).length, 600);
  assert.ok(cut?.shared.endsWith(" w595"), cut?.shared.slice(-20));
  assert.equal(cut?.pastCut?.trim(), "w596 w597 w598 w599 w600 w601 w602 w603 w604");
  // No other card's tile carries a "to" line
  for (const item of streamCards(room)) if (item.kind === "card" && item.phase !== "debate") for (const tile of item.tiles) assert.equal(tile.to, null);
});

test("a message sent during Proposals joins the Debate in a debate room, and Synthesis 1 otherwise", () => {
  const during = (raw: Record<string, unknown>) => controlsView(parseRoom({ ...raw, phase: "proposals", turns: [{ seatId: "seat-1", state: "running", verdict: null }] })).interject.hint;
  assert.match(during(debating()), /^Joins Debate, at the start of every prompt\./);
  assert.match(during(rawRoom(OPENING, [])), /^Joins Round 1 · Synthesis,/);
  const inDebate = controlsView(parseRoom({ ...debating(), phase: "debate" })).interject.hint;
  assert.match(inDebate, /^Joins Round 1 · Synthesis,/);
});

test("a room paused mid-Debate gets the usual bands: three actions at its budget, Resume for too few answers", () => {
  const paused = (pauseReason: string) =>
    pauseBand(parseRoom({ ...debating(), phase: "debate", status: "paused", pauseReason, budgetUsd: 10, turns: [{ seatId: "seat-1", state: "answered", verdict: null }, { seatId: "seat-2", state: "queued", verdict: null }] }));
  assert.deepEqual(paused("budget")?.actions.map((a) => a.kind), ["raiseBudget", "goToGate", "stop"]);
  const tooFew = paused("tooFewAnswers");
  assert.equal(tooFew?.title, "Paused: too few seats answered.");
  assert.match(tooFew?.says ?? "", /^Fewer than 2 participants answered Debate\./);
  assert.deepEqual(tooFew?.actions.map((a) => a.kind), ["resume", "stop"]);
});
