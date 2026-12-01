// An extra round the operator granted at the gate, in the stage tab's stream: a notice says so, the
// Review before it keeps its own result, the operator's edited draft shows as that round's draft,
// and a deadlock summary after it says the extra round ended without consensus.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom } from "./roomTypes.ts";
import { streamCards, type PhaseCard, type StreamItem } from "./phaseCards.ts";
import { draftEntry, gateRoom, plan, reviewEntry, USAGE } from "./roomFixtures.ts";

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
