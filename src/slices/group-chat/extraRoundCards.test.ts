// An extra round the operator granted at the gate, in the stage tab's stream: a notice says so, the
// Review before it keeps its own result, the operator's edited draft shows as that round's draft,
// and a deadlock summary after it says the extra round ended without consensus. A room that went to
// its gate with only a first draft runs round 1 again, and each of its drafts has a card of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom } from "./roomTypes.ts";
import { streamCards, type PhaseCard, type StreamItem } from "./phaseCards.ts";
import { draftEntry, gateRoom, OPENING, plan, rawRoom, replyEntry, reviewEntry, USAGE } from "./roomFixtures.ts";
import { rosterView, seatRecord } from "./rosterView.ts";

const cards = (items: StreamItem[]) => items.filter((item): item is PhaseCard => item.kind === "card");
const texts = (items: StreamItem[]) => items.flatMap((item) => (item.kind === "notice" ? [item.text] : []));

/**
 * A room whose round-1 Review agreed, then ran round 2 from the gate it reached with `fromGate`, which
 * `edited` sent straight to Review, and ended at a No-consensus gate.
 */
function extraRoundRoom(edited: boolean, fromGate: "consensus" | "noConsensus" = "consensus") {
  const raw = gateRoom("consensus");
  const transcript = raw.transcript as unknown[];
  transcript.push({ kind: "extraRound", atMs: 10, round: 2, action: edited ? "sendToReview" : "anotherRound", fromGate });
  if (edited) {
    transcript.push({ kind: "draft", atMs: 10, round: 2, seatId: "operator", plan: plan("Mine."), disagreements: "", usage: { ...USAGE, inputTokens: 0, outputTokens: 0, costUsd: 0 } });
  } else {
    transcript.push({ kind: "interjection", atMs: 10, phase: "synthesis", round: 2, text: "Mind the tests." });
    transcript.push({ kind: "prompt", atMs: 11, phase: "synthesis", round: 2, seatId: null, text: "Revise." });
    transcript.push(draftEntry(2, "Revised."));
  }
  transcript.push(
    { kind: "prompt", atMs: 12, phase: "review", round: 2, seatId: null, text: "Review it." },
    reviewEntry("seat-1", "No.\nVERDICT: OBJECT", 2, "object"),
    reviewEntry("seat-2", "Yes.\nVERDICT: AGREE", 2, "agree"),
    { kind: "prompt", atMs: 13, phase: "deadlock", round: 2, seatId: null, text: "Summarise." },
    { kind: "deadlock", atMs: 14, round: 2, seatId: "synthesizer", text: "## Competing options\n\nNone.", truncated: false, usage: USAGE, options: [] },
  );
  return {
    ...raw,
    phase: "deadlock",
    round: 2,
    extraRounds: 1,
    roundLimit: 2,
    gate: { ...raw.gate, facts: { ...raw.gate.facts, result: "noConsensus", roundsRun: 2 }, deadlock: { leadingDraft: plan(), options: [], objections: [] } },
  };
}

test("an extra round shows as a notice, and the Review that agreed before it keeps its Consensus", () => {
  const items = streamCards(parseRoom(extraRoundRoom(false)));
  assert.ok(texts(items).includes("At the gate, the operator asked for another round: Round 2."), texts(items).join("\n"));
  const reviews = cards(items).filter((card) => card.phase === "review");
  assert.deepEqual(reviews.map((card) => card.result), ["Consensus", "No consensus"]);
  assert.equal(new Set(items.map((item) => item.key)).size, items.length, "every item has a key of its own");
});

test("a Review before an extra round shows the result of the gate the room reached, as the room manager recorded it", () => {
  // The seats agreed, but the operator chose Go to the gate now, so the room reached a No-consensus gate
  const reviews = cards(streamCards(parseRoom(extraRoundRoom(false, "noConsensus")))).filter((card) => card.phase === "review");
  assert.deepEqual(reviews.map((card) => card.result), ["No consensus", "No consensus"]);
});

test("the deadlock summary after an extra round says the extra round ended, not the round cap", () => {
  const notices = texts(streamCards(parseRoom(extraRoundRoom(false))));
  assert.ok(notices.includes("The extra round ended without consensus."), notices.join("\n"));
  assert.equal(notices.some((text) => text.startsWith("The round cap was reached")), false);
});

test("an edited plan sent to Review shows as that round's draft, written by the operator", () => {
  const items = streamCards(parseRoom(extraRoundRoom(true)));
  assert.ok(texts(items).includes("At the gate, the operator sent an edited plan to Review: Round 2."));
  const synthesis = cards(items).find((card) => card.phase === "synthesis" && card.round === 2);
  assert.equal(synthesis?.summary, "Draft by the operator: Mine.");
  assert.equal(synthesis?.synthesizer?.name, "The operator");
  assert.equal(synthesis?.synthesizer?.state, "answered");
});

const DEBATE_OUTCOME = "Changed the draft:\n- The cache (Claude 2)";

/**
 * A room that went to its gate from the Debate with no draft, so the Synthesizer wrote a first draft
 * and no Review ran, and that then left the gate for an extra round: round 1 again. `then` is what
 * followed the notice, and `over` the room as it stands.
 */
function roundOneAgain(action: "sendToReview" | "anotherRound", then: unknown[], over: Record<string, unknown>) {
  const transcript = [
    ...OPENING,
    replyEntry("seat-1", "Proposal one."),
    replyEntry("seat-2", "Proposal two."),
    { ...replyEntry("seat-1", "## To Claude 2"), phase: "debate", to: ["Claude 2"] },
    { ...replyEntry("seat-2", "## To Claude 1"), phase: "debate", to: ["Claude 1"] },
    { kind: "goingToGate", atMs: 3 },
    { kind: "prompt", atMs: 3, phase: "synthesis", round: 1, seatId: null, text: "Write the first draft." },
    { ...draftEntry(1, "First."), debateOutcome: DEBATE_OUTCOME },
    { kind: "extraRound", atMs: 10, round: 1, action, fromGate: "noConsensus" },
    ...then,
  ];
  return parseRoom({ ...rawRoom(transcript, []), setup: { problem: "x", roundCap: 3, debate: true }, round: 1, extraRounds: 1, roundLimit: 1, ...over });
}

const OPERATORS_DRAFT = { kind: "draft", atMs: 10, round: 1, seatId: "operator", plan: plan("Mine."), disagreements: "", usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 } };
const REVIEW_PROMPT = { kind: "prompt", atMs: 11, phase: "review", round: 1, seatId: null, text: "Review it." };
const SECOND_PROMPT = { kind: "prompt", atMs: 11, phase: "synthesis", round: 1, seatId: null, text: "Revise." };
const reviewing = { phase: "review", turns: [{ seatId: "seat-1", state: "running", verdict: null }, { seatId: "seat-2", state: "running", verdict: null }] };
const order = (items: StreamItem[]) => items.slice(-4).map((item) => (item.kind === "card" ? `${item.title}: ${item.summary}` : item.kind === "notice" ? item.text : item.heading));
const uniqueKeys = (items: StreamItem[]) => assert.equal(new Set(items.map((item) => item.key)).size, items.length, "every item has a key of its own");

test("after a first draft written for the gate, an edited plan sent to Review has a card of its own", () => {
  const items = streamCards(roundOneAgain("sendToReview", [OPERATORS_DRAFT, REVIEW_PROMPT], reviewing));

  assert.deepEqual(order(items), [
    "Round 1 · Synthesis: Draft: First.",
    "At the gate, the operator sent an edited plan to Review: Round 1.",
    "Round 1 · Synthesis: Draft by the operator: Mine.",
    "Round 1 · Review: 0 agree · 0 object · 0 sat out",
  ]);
  uniqueKeys(items);
  const [first, second] = cards(items).filter((card) => card.phase === "synthesis");
  assert.deepEqual([first.open, second.open], [false, true], "only the latest draft is open");
  assert.equal(second.draft?.changedSince, "the first draft");
  assert.deepEqual(second.draft?.sections.flatMap((s) => s.runs.filter((run) => run.changed).map((run) => run.text.trim())), ["Mine."]);
});

test("the operator's round 1 draft shows no Debate outcome but one the operator wrote", () => {
  const outcomes = (draft: unknown) =>
    cards(streamCards(roundOneAgain("sendToReview", [draft, REVIEW_PROMPT], reviewing)))
      .filter((card) => card.phase === "synthesis")
      .map((card) => card.draft?.debateOutcome);

  assert.deepEqual(outcomes(OPERATORS_DRAFT), [{ text: DEBATE_OUTCOME, noReply: null }, null]);
  assert.deepEqual(outcomes({ ...OPERATORS_DRAFT, debateOutcome: "My own words." })[1], { text: "My own words.", noReply: null });
});

test("another round after a first draft written for the gate shows the Synthesizer at work, then its second draft", () => {
  const interjection = { kind: "interjection", atMs: 10, phase: "synthesis", round: 1, text: "Mind the tests." };
  const drafting = roundOneAgain("anotherRound", [interjection, SECOND_PROMPT], { phase: "synthesis", turns: [{ seatId: "synthesizer", state: "running", verdict: null }] });
  const working = streamCards(drafting);
  assert.deepEqual(order(working), [
    "Round 1 · Synthesis: Draft: First.",
    "At the gate, the operator asked for another round: Round 1.",
    "Interjection · joins Round 1 · Synthesis",
    "Round 1 · Synthesis: Synthesizer writing the draft",
  ]);
  uniqueKeys(working);
  assert.deepEqual(cards(working).filter((card) => card.running).map((card) => card.key), cards(working).slice(-1).map((card) => card.key), "one card runs, the last");
  assert.equal(rosterView(drafting).rows.find((row) => row.synthesizer)?.stateText, "Working");

  const drafted = roundOneAgain("anotherRound", [interjection, SECOND_PROMPT, draftEntry(1, "Second."), REVIEW_PROMPT], reviewing);
  const drafts = cards(streamCards(drafted)).filter((card) => card.phase === "synthesis");
  assert.deepEqual(drafts.map((card) => [card.summary, card.prompt]), [["Draft: First.", "Write the first draft."], ["Draft: Second.", "Revise."]]);
  const rows = seatRecord(drafted, "synthesizer")?.rows ?? [];
  assert.deepEqual(rows.map((row) => `${row.phase}: ${row.result}`), ["Round 1 · Synthesis: Answered", "Round 1 · Synthesis: Answered"]);
  assert.equal(new Set(rows.map((row) => row.key)).size, 2);
});

test("stopping the room while it writes the second draft leaves the first draft's card as it was", () => {
  const stopped = roundOneAgain("anotherRound", [SECOND_PROMPT], { status: "stopped", phase: "synthesis", turns: [{ seatId: "synthesizer", state: "stopped", verdict: null }] });
  const drafts = cards(streamCards(stopped)).filter((card) => card.phase === "synthesis");
  assert.deepEqual(drafts.map((card) => card.synthesizer?.state), ["answered", "stopped"]);
});
