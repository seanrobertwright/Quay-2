// The stage tab's stream as cards: one card per phase the room ran, a tile per seat in Proposals
// and Review, the draft in Synthesis, and notices between the cards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom } from "./roomTypes.ts";
import { latestReply, streamCards, type PhaseCard, type StreamItem } from "./phaseCards.ts";
import { deadlockGateRoom, draftEntry, gateRoom, OPENING, PROBLEM, PROMPT, rawRoom, replyEntry, satOutEntries, SUMMARY_TEXT } from "./roomFixtures.ts";

const cards = (items: StreamItem[]) => items.filter((item): item is PhaseCard => item.kind === "card");

test("there is one card per phase the room ran, in order", () => {
  const items = streamCards(parseRoom(gateRoom("noConsensus")));
  assert.deepEqual(
    cards(items).map((card) => card.title),
    ["Opening", "Proposals", "Round 1 · Synthesis", "Round 1 · Review"],
  );
  assert.equal(new Set(items.map((item) => item.key)).size, items.length);
});

test("the running phase is open, finished phases fold to a summary, and the latest finished draft stays open", () => {
  const raw = gateRoom("noConsensus");
  // Round 2's Synthesis is running: round 1's draft is still the latest finished one
  (raw.transcript as unknown[]).push({ kind: "prompt", atMs: 5, phase: "synthesis", round: 2, seatId: null, text: "Draft again." });
  const running = { ...raw, status: "running", phase: "synthesis", round: 2, gate: null, turns: [{ seatId: "synthesizer", state: "running", verdict: null }] };
  const shown = cards(streamCards(parseRoom(running))).map(({ title, running, open, summary }) => ({ title, running, open, summary }));
  assert.deepEqual(shown, [
    { title: "Opening", running: false, open: false, summary: PROBLEM },
    { title: "Proposals", running: false, open: false, summary: "2 proposals" },
    { title: "Round 1 · Synthesis", running: false, open: true, summary: "Draft: Cache the index." },
    { title: "Round 1 · Review", running: false, open: false, summary: "1 agree · 1 object · 0 sat out · No consensus" },
    { title: "Round 2 · Synthesis", running: true, open: true, summary: "Synthesizer writing the draft" },
  ]);
});

test("the running phase has a card before Quay's prompt for it is in", () => {
  const room = parseRoom({ ...rawRoom([{ kind: "problem", atMs: 1, text: PROBLEM }], [["seat-1", "queued"]]) });
  const all = cards(streamCards(room));
  const last = all[all.length - 1];
  assert.deepEqual([last?.title, last?.running, last?.open], ["Proposals", true, true]);
});

const card = (items: StreamItem[], title: string) => cards(items).find((c) => c.title === title)!;

test("a Proposals tile shows the seat's colour, name, CLI and the reply's first lines", () => {
  const room = parseRoom(rawRoom([...OPENING, replyEntry("seat-1", "Cache the index.\n\nThen measure.\nThen ship.\nThen rest.")], [["seat-1", "answered"], ["seat-2", "running"]]));
  const [first, second] = card(streamCards(room), "Proposals").tiles;
  assert.deepEqual(
    { name: first.name, cli: first.cli, state: first.stateText, preview: first.preview, verdict: first.verdict },
    { name: "Claude 1", cli: "Claude", state: "Answered", preview: "Cache the index.\nThen measure.\nThen ship.", verdict: null },
  );
  assert.match(first.colour, /^#[0-9a-f]{6}$/);
  assert.notEqual(first.colour, second.colour, "each seat has its own colour");
});

test("a turn that hasn't answered shows its state in words: working, queued, held while paused, or sat out", () => {
  const turns: [string, string][] = [["seat-1", "running"], ["seat-2", "queued"]];
  const running = card(streamCards(parseRoom(rawRoom(OPENING, turns))), "Proposals").tiles;
  assert.deepEqual(running.map((t) => [t.state, t.stateText]), [["working", "Working"], ["queued", "Queued for a pool slot"]]);

  // A room that isn't running holds the turns still waiting for a slot
  const paused = parseRoom({ ...rawRoom(OPENING, turns), status: "running" });
  (paused as { status: string }).status = "paused";
  const held = card(streamCards(paused), "Proposals").tiles;
  assert.deepEqual(held.map((t) => t.stateText), ["Working", "Held while the room is paused"]);

  const failed = { kind: "failed", atMs: 3, phase: "proposals", round: 0, seatId: "seat-2", reason: "Claude returned an empty reply." };
  const satOut = card(streamCards(parseRoom(rawRoom([...OPENING, failed], [["seat-1", "running"], ["seat-2", "failed"]]))), "Proposals").tiles;
  assert.deepEqual([satOut[1].state, satOut[1].stateText], ["satOut", "Sat out: Claude returned an empty reply."]);
});

test("an opened tile has the whole reply, its verdict line, time, tokens, and dollars or unpriced", () => {
  const priced = card(streamCards(parseRoom(gateRoom("noConsensus"))), "Round 1 · Review").tiles.find((t) => t.name === "Claude 2")!;
  assert.deepEqual(
    { ...priced.reply, time: undefined },
    { shared: "No tests.", pastCut: null, verdictLine: "VERDICT: OBJECT", time: undefined, tokens: "12 tokens", cost: "$0.01", note: null },
  );
  assert.ok(priced.reply?.time.length, "the reply has its time");
  const unpriced = { ...replyEntry("seat-1", "Mine."), usage: { inputTokens: 1000, outputTokens: 500, costUsd: null } };
  const tile = card(streamCards(parseRoom(rawRoom([...OPENING, unpriced], []))), "Proposals").tiles[0];
  assert.deepEqual([tile.reply?.tokens, tile.reply?.cost, tile.reply?.verdictLine], ["1,500 tokens", "unpriced", null]);
});

test("an Antigravity seat's tile names its CLI and shows its tokens, unpriced", () => {
  const raw = rawRoom([...OPENING, { ...replyEntry("seat-1", "Mine."), usage: { inputTokens: 28718, outputTokens: 66, costUsd: null } }], []);
  raw.seats[0] = { id: "seat-1", name: "Antigravity", cli: "antigravity", sessionId: null };
  const tile = card(streamCards(parseRoom(raw)), "Proposals").tiles[0];
  assert.deepEqual([tile.cli, tile.reply?.tokens, tile.reply?.cost], ["Antigravity", "28,784 tokens", "unpriced"]);
});

test("the full reply marks where Quay cut the copy it shared: twice the phase's cap in words", () => {
  const long = Array.from({ length: 1003 }, (_, i) => `w${i + 1}`).join(" ");
  const tile = card(streamCards(parseRoom(rawRoom([...OPENING, replyEntry("seat-1", long)], []))), "Proposals").tiles[0];
  assert.ok(tile.reply?.shared.endsWith(" w1000"));
  assert.equal(tile.reply?.pastCut, " w1001 w1002 w1003");
});

test("a Review card tallies agree, object and sat out, says Consensus or No consensus, and lists objections first", () => {
  const raw = gateRoom("noConsensus");
  raw.seats = [...raw.seats, { id: "seat-3", name: "Claude 3", cli: "claude", sessionId: null }];
  const review = card(streamCards(parseRoom(raw)), "Round 1 · Review");
  assert.deepEqual(review.tally, { agree: 1, object: 1, satOut: 1, stopped: 0 });
  assert.equal(review.result, "No consensus");
  assert.deepEqual(review.tiles.map((t) => `${t.name} ${t.stateText}`), ["Claude 2 Object", "Claude 1 Agree", "Claude 3 Sat out"]);
  assert.equal(card(streamCards(parseRoom(gateRoom("consensus"))), "Round 1 · Review").result, "Consensus");
});

test("a Synthesis card shows Agreed approach and Work breakdown first, its open disagreements, and what changed since the last draft", () => {
  const raw = gateRoom("noConsensus", "atTheGate", 2);
  (raw.transcript as unknown[]).splice(2, 0, draftEntry(1, "Cache the lockfile."));
  const items = streamCards(parseRoom(raw));
  const first = card(items, "Round 1 · Synthesis").draft!;
  assert.deepEqual(first.sections.map((s) => [s.heading, s.lead]), [
    ["Problem", false],
    ["Agreed approach", true],
    ["Rationale", false],
    ["Work breakdown", true],
    ["Risks and open questions", false],
    ["Reservations", false],
  ]);
  assert.equal(first.changedSince, null);
  assert.equal(first.disagreements, "- Hash or normalise?");
  const second = card(items, "Round 2 · Synthesis").draft!;
  assert.equal(second.changedSince, "round 1");
  const changed = second.sections.flatMap((s) => s.runs.filter((r) => r.changed).map((r) => `${s.heading}: ${r.text}`));
  assert.deepEqual(changed, ["Agreed approach: Cache the index."]);
});

test("a seat that sat out and the round cap show as notices between the cards", () => {
  const raw = gateRoom("noConsensus");
  (raw.transcript as unknown[]).splice(3, 0, ...satOutEntries("seat-2", "It timed out."));
  const items = streamCards(parseRoom(raw));
  const shown = items.map((item) => (item.kind === "card" ? item.title : item.text));
  assert.deepEqual(shown, [
    "Opening",
    "Proposals",
    "Claude 2 sat out Proposals: It timed out.",
    "Round 1 · Synthesis",
    "Round 1 · Review",
    "The round cap was reached: 1 round without consensus.",
  ]);
});

test("a deadlock summary has its own card after the round cap notice, holding the Synthesizer's summary", () => {
  const room = parseRoom(deadlockGateRoom(3));
  const items = streamCards(room);
  const shown = items.map((item) => (item.kind === "card" ? item.title : item.text));
  assert.deepEqual(shown.slice(-2), ["The round cap was reached: 3 rounds without consensus.", "Round 3 · Deadlock summary"]);
  assert.equal(shown.filter((text) => text.startsWith("The round cap")).length, 1);
  const all = cards(items);
  const card = all[all.length - 1];
  assert.equal(card?.prompt, "Write the deadlock summary.");
  assert.equal(card?.summary, "The leading draft and 1 competing option");
  assert.equal(card?.tiles.length, 1);
  assert.equal(card?.tiles[0].name, "Synthesizer");
  assert.equal(card?.tiles[0].state, "answered");
  assert.equal(card?.tiles[0].reply?.shared, SUMMARY_TEXT);
  assert.equal(card?.tiles[0].reply?.pastCut, null);
  assert.equal(latestReply(room), "Synthesizer wrote Round 3 · Deadlock summary.");
});

test("while the deadlock summary is being written its card is the running one", () => {
  const raw = deadlockGateRoom(3);
  raw.transcript = raw.transcript.filter((entry) => (entry as { kind: string }).kind !== "deadlock");
  const writing = { ...raw, status: "running", gate: null, turns: [{ seatId: "synthesizer", state: "running", verdict: null }] };
  const all = cards(streamCards(parseRoom(writing)));
  const card = all[all.length - 1];
  assert.equal(card?.title, "Round 3 · Deadlock summary");
  assert.equal(card?.running, true);
  assert.equal(card?.open, true);
  assert.equal(card?.tiles[0].state, "working");
  assert.equal(card?.summary, "Synthesizer writing the deadlock summary");
});

const interjections = (items: StreamItem[]) => items.flatMap((item) => (item.kind === "interjection" ? [item] : []));

test("an interjection shows after the card of the phase it was sent in, labelled with the phase it joins", () => {
  const sent = { kind: "interjection", atMs: 3, phase: "synthesis", round: 1, text: "Mind the tests." };
  const raw = rawRoom([...OPENING, sent, { ...sent, text: "And the docs." }], [["seat-1", "running"], ["seat-2", "running"]]);
  const items = streamCards(parseRoom(raw));
  assert.deepEqual(
    items.map((item) => (item.kind === "card" ? item.title : item.kind === "interjection" ? `${item.heading}: ${item.text}` : item.text)),
    ["Opening", "Proposals", "Interjection · joins Round 1 · Synthesis: Mind the tests.", "Interjection · joins Round 1 · Synthesis: And the docs."],
  );
  assert.equal(new Set(items.map((item) => item.key)).size, items.length, "every item has its own key");
});

test("while the room is paused a queued turn shows as held, and its card is still the running one", () => {
  const paused = parseRoom({ ...rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "queued"]]), status: "paused", pauseReason: "operator" });
  const all = cards(streamCards(paused));
  const card = all[all.length - 1];
  assert.equal(card.running, true);
  assert.equal(card.tiles.find((tile) => tile.seatId === "seat-2")?.stateText, "Held while the room is paused");
});

test("a stopped room has no running card", () => {
  const stopped = parseRoom({ ...rawRoom(OPENING, []), status: "stopped" });
  assert.equal(cards(streamCards(stopped)).some((card) => card.running), false);
});

test("an interjection sent during a Review that took the room to its gate says no seat got it", () => {
  const raw = gateRoom("consensus");
  const late = { kind: "interjection", atMs: 4, phase: "synthesis", round: 2, text: "Mind the tests." };
  const joined = { kind: "interjection", atMs: 2, phase: "review", round: 1, text: "And the docs." };
  const items = streamCards(parseRoom({ ...raw, transcript: [...raw.transcript, joined, late] }));
  assert.deepEqual(
    interjections(items).map((item) => item.heading),
    ["Interjection · joins Round 1 · Review", "Interjection · the room went to its gate instead of Round 2 · Synthesis, so no seat got it"],
  );
  assert.equal(cards(items).some((card) => card.title === "Round 2 · Synthesis"), false, "no card for a phase that never ran");
});

test("an interjection sent during the capped Review says it joins the deadlock summary, or that no seat got it at a Consensus gate", () => {
  const sent = { kind: "interjection", atMs: 4, phase: "deadlock", round: 3, text: "Mind the tests." };
  const heading = (raw: { transcript: unknown[] }) => interjections(streamCards(parseRoom({ ...raw, transcript: [...raw.transcript, sent] })))[0]?.heading;
  assert.equal(heading(deadlockGateRoom(3)), "Interjection · joins Round 3 · Deadlock summary");
  assert.equal(heading(gateRoom("consensus", "atTheGate", 3)), "Interjection · the room went to its gate instead of Round 3 · Deadlock summary, so no seat got it");
});

test("Quay's prompt for each phase is on its card, word for word", () => {
  const items = streamCards(parseRoom(gateRoom("consensus")));
  assert.deepEqual(cards(items).map((c) => c.prompt), [null, PROMPT, "You are the Synthesizer.", "Review the draft."]);
});

test("the newest reply is announced by who gave it and in which phase", () => {
  assert.equal(latestReply(parseRoom(rawRoom(OPENING, []))), null);
  assert.equal(latestReply(parseRoom(gateRoom("noConsensus"))), "Claude 2 answered Round 1 · Review: Object.");
  assert.equal(latestReply(parseRoom(rawRoom([...OPENING, replyEntry("seat-1", "A.")], []))), "Claude 1 answered Proposals.");
  const drafted = parseRoom({ ...gateRoom("noConsensus"), transcript: [...OPENING, draftEntry(1)] });
  assert.equal(latestReply(drafted), "Synthesizer drafted Round 1 · Synthesis.");
});

test("a turn the room reports answered or failed is never shown as waiting", () => {
  const tiles = card(streamCards(parseRoom(rawRoom(OPENING, [["seat-1", "answered"], ["seat-2", "failed"]]))), "Proposals").tiles;
  assert.deepEqual(tiles.map((t) => t.stateText), ["Answered", "Sat out"]);
});

test("a Review prompt sent to one seat only is on its card with the seat it went to, and an unreadable answer says so", () => {
  const raw = gateRoom("consensus", "atTheGate", 2);
  (raw.transcript as unknown[]).push({ kind: "prompt", atMs: 5, phase: "review", round: 2, seatId: "seat-2", text: "Claude 2's Review." });
  (raw.transcript as unknown[]).splice(2, 0, { kind: "reply", atMs: 4, phase: "review", round: 1, seatId: "seat-1", text: "I think so.", truncated: false, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, verdict: null });
  const items = streamCards(parseRoom(raw));
  assert.deepEqual(card(items, "Round 2 · Review").seatPrompts.map(({ to, text }) => ({ to, text })), [{ to: "Claude 2", text: "Claude 2's Review." }]);
  const unreadable = card(items, "Round 1 · Review").tiles.find((t) => t.name === "Claude 1")!;
  assert.deepEqual([unreadable.state, unreadable.reply?.verdictLine], ["unreadable", "No verdict line"]);
});

test("an unreadable Review answer that sat out counts as sat out in the tally and has its notice between the cards", () => {
  const raw = gateRoom("consensus");
  const transcript = raw.transcript as { kind: string; phase?: string; seatId?: string; verdict?: unknown }[];
  const reply = transcript.find((e) => e.kind === "reply" && e.phase === "review" && e.seatId === "seat-1")!;
  reply.verdict = null;
  transcript.splice(transcript.indexOf(reply) + 1, 0, {
    kind: "satOut",
    atMs: 4,
    phase: "review",
    round: 1,
    seatId: "seat-1",
    reason: "The reply didn't end with a verdict line.",
  } as (typeof transcript)[number]);
  const items = streamCards(parseRoom(raw));
  assert.equal(card(items, "Round 1 · Review").tally?.satOut, 1);
  const after = items.slice(items.findIndex((item) => item.key === card(items, "Round 1 · Review").key) + 1);
  assert.deepEqual(
    after.filter((item) => item.kind === "notice").map((item) => (item.kind === "notice" ? item.text : "")),
    ["Claude 1 sat out Round 1 · Review: The reply didn't end with a verdict line."],
  );
});
