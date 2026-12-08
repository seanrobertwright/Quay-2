// A debate room as the tab draws it: the room parser, the Debate chip, the Debate card with each
// seat's "to" line, and the phase an interjection joins. Worked out from the room alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { progressChips } from "./controlBarView.ts";
import { controlsView } from "./controlsView.ts";
import { gateView } from "./gateView.ts";
import { pauseBand } from "./pauseBand.ts";
import { streamCards, type PhaseCard } from "./phaseCards.ts";
import { draftEntry, gateRoom, OPENING, plan, PROBLEM, rawRoom, replyEntry, USAGE } from "./roomFixtures.ts";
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

const debatePrompt = (seatId: string) => ({ kind: "prompt", atMs: 2, phase: "debate", round: 0, seatId, text: "This is the Debate." });

const threeSeats = [
  { id: "seat-1", name: "Alice", cli: "claude", sessionId: null },
  { id: "seat-2", name: "Bob", cli: "claude", sessionId: null },
  { id: "seat-3", name: "Carol", cli: "claude", sessionId: null },
];

test("old draft entries and gate facts without debateOutcome parse with it empty or null", () => {
  const raw = gateRoom("consensus");
  const room = parseRoom(raw);
  const draft = room.transcript.find((e) => e.kind === "draft");
  assert.equal(draft?.kind === "draft" ? draft.debateOutcome : null, "");
  assert.equal(room.gate?.facts.debateOutcome, null);
});

test("the Synthesis 1 card shows the Debate outcome, empty wording, and Quay's no-reply line, and round 2 does not", () => {
  const synthCard = (transcript: unknown[], round = 1, seats = threeSeats) => {
    const room = parseRoom({ ...debating({ seats, transcript }), phase: "review", round });
    return streamCards(room).find((item): item is PhaseCard => item.kind === "card" && item.phase === "synthesis" && item.round === round);
  };

  // All seats replied and the Synthesizer wrote an outcome
  const allReplied = [
    ...OPENING,
    debatePrompt("seat-1"),
    debateReply("seat-1", "## To Bob\n\n- Objection: slow.", ["Bob"]),
    debateReply("seat-2", "## To Alice\n\n- Concession: fair.", ["Alice"]),
    debateReply("seat-3", "## To Alice\n\n- Question: why?", ["Alice"]),
    { ...draftEntry(1, "Use a cache."), debateOutcome: "Changed the draft:\n- Added timeout (Alice)\nStill unresolved:\n- None" },
  ];
  assert.deepEqual(synthCard(allReplied)?.draft?.debateOutcome, {
    text: "Changed the draft:\n- Added timeout (Alice)\nStill unresolved:\n- None",
    noReply: null,
  });

  // Only Alice replied: Quay names Bob and Carol in seat order
  const someSilent = [
    ...OPENING,
    debatePrompt("seat-1"),
    debateReply("seat-1", "## To Bob\n\n- Objection: slow.", ["Bob"]),
    { ...draftEntry(1, "Use a cache."), debateOutcome: "Changed the draft:\n- None\nStill unresolved:\n- Slow (Alice)" },
  ];
  assert.deepEqual(synthCard(someSilent)?.draft?.debateOutcome, {
    text: "Changed the draft:\n- None\nStill unresolved:\n- Slow (Alice)",
    noReply: "No Debate reply from Bob, Carol.",
  });

  // Replies arrived, but the Synthesizer omitted Debate outcome
  const emptyOutcome = [
    ...OPENING,
    debatePrompt("seat-1"),
    debateReply("seat-1", "## To Bob\n\n- Objection: slow.", ["Bob"]),
    { ...draftEntry(1, "Use a cache."), debateOutcome: "" },
  ];
  assert.deepEqual(synthCard(emptyOutcome)?.draft?.debateOutcome, {
    text: "The Synthesizer gave no debate outcome.",
    noReply: "No Debate reply from Bob, Carol.",
  });

  // No seat sent a Debate reply: "No seat sent a Debate reply." takes the outcome's place
  const noneReplied = [...OPENING, debatePrompt("seat-1"), { ...draftEntry(1, "Use a cache."), debateOutcome: "" }];
  assert.deepEqual(synthCard(noneReplied)?.draft?.debateOutcome, {
    text: "No seat sent a Debate reply.",
    noReply: null,
  });

  // Round 2's Synthesis card carries no Debate outcome
  const round2 = [...allReplied, draftEntry(2, "Revised cache.")];
  assert.equal(synthCard(round2, 2)?.draft?.debateOutcome, null);

  // A debate room whose Debate never ran (sent to gate during Proposals) shows no Debate outcome
  const noDebateRan = [...OPENING, draftEntry(1, "Use a cache.")];
  assert.equal(synthCard(noDebateRan)?.draft?.debateOutcome, null);
});

test("the gate view holds round 1's Debate outcome and no-reply line while keeping them out of the gate plan", () => {
  const raw = gateRoom("consensus");
  raw.seats = threeSeats;
  raw.setup = { ...raw.setup, debate: true } as typeof raw.setup;
  Object.assign(raw.gate.facts, {
    debateOutcome: { text: "Changed the draft:\n- Added retry (Alice)", anyReplied: true, noReply: ["seat-2", "seat-3"] },
  });
  const view = gateView(parseRoom(raw));
  assert.deepEqual(view?.debateOutcome, {
    text: "Changed the draft:\n- Added retry (Alice)",
    noReply: "No Debate reply from Bob, Carol.",
  });
  assert.equal(view?.plan, plan());
  assert.ok(!view?.plan.includes("Debate outcome"));

  // Empty outcome and no-reply-at-all cases at the gate
  Object.assign(raw.gate.facts, { debateOutcome: { text: "", anyReplied: true, noReply: ["seat-3"] } });
  assert.deepEqual(gateView(parseRoom(raw))?.debateOutcome, {
    text: "The Synthesizer gave no debate outcome.",
    noReply: "No Debate reply from Carol.",
  });
  Object.assign(raw.gate.facts, { debateOutcome: { text: "", anyReplied: false, noReply: ["seat-1", "seat-2", "seat-3"] } });
  assert.deepEqual(gateView(parseRoom(raw))?.debateOutcome, {
    text: "No seat sent a Debate reply.",
    noReply: null,
  });
});
