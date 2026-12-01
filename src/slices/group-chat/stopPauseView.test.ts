// What the tab's view functions say of a room that was stopped or is paused, and how a tile shows a
// reply: the defects the live checks of pause, stop and the phase cards found.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRoom, type Room } from "./roomTypes.ts";
import { streamCards, type PhaseCard } from "./phaseCards.ts";
import { turnsLine } from "./turnsLine.ts";
import { OPENING, rawRoom, replyEntry, reviewEntry, draftEntry, USAGE } from "./roomFixtures.ts";

const cardTitled = (room: Room, title: string) =>
  streamCards(room).find((item): item is PhaseCard => item.kind === "card" && item.title === title)!;

/** A room stopped in round 1's Review, with seat-1's answer in and seat-2's turn killed. */
function stoppedInReview(turnState: string) {
  const transcript = [
    ...OPENING,
    replyEntry("seat-1", "Proposal one."),
    replyEntry("seat-2", "Proposal two."),
    { kind: "prompt", atMs: 2, phase: "synthesis", round: 1, seatId: null, text: "You are the Synthesizer." },
    draftEntry(1),
    { kind: "prompt", atMs: 3, phase: "review", round: 1, seatId: null, text: "Review the draft." },
    reviewEntry("seat-1", "Fine.\nVERDICT: AGREE", 1, "agree"),
  ];
  return parseRoom({
    ...rawRoom(transcript, [["seat-1", "answered"], ["seat-2", turnState]]),
    status: "stopped",
    phase: "review",
    round: 1,
  });
}

test("a stopped room shows no turns line, whatever its saved turns say", () => {
  assert.equal(turnsLine(stoppedInReview("stopped")), null);
  // A room saved by an older Quay keeps its killed turns as running
  assert.equal(turnsLine(stoppedInReview("running")), null);
});

test("a killed turn's tile and its card's folded summary say it was stopped, and the tally doesn't count it as sat out", () => {
  for (const state of ["stopped", "running"]) {
    const card = cardTitled(stoppedInReview(state), "Round 1 · Review");
    const tile = card.tiles.find((t) => t.seatId === "seat-2")!;
    assert.equal(tile.state, "stopped", state);
    assert.equal(tile.stateText.startsWith("Stopped"), true, tile.stateText);
    assert.deepEqual(card.tally, { agree: 1, object: 0, satOut: 0, stopped: 1 }, state);
    assert.equal(card.summary.startsWith("1 agree · 0 object · 0 sat out · 1 stopped"), true, card.summary);
  }
});

test("a stopped Proposals card and a stopped Synthesizer say they were stopped", () => {
  const proposals = parseRoom({ ...rawRoom([...OPENING, replyEntry("seat-1", "One.")], [["seat-1", "answered"], ["seat-2", "stopped"]]), status: "stopped" });
  const card = cardTitled(proposals, "Proposals");
  assert.equal(card.summary, "1 proposal · 1 stopped");
  assert.equal(card.tiles.find((t) => t.seatId === "seat-2")?.stateText.startsWith("Stopped"), true);

  const transcript = [...OPENING, replyEntry("seat-1", "One."), replyEntry("seat-2", "Two."), { kind: "prompt", atMs: 2, phase: "synthesis", round: 1, seatId: null, text: "Draft." }];
  const synthesis = parseRoom({ ...rawRoom(transcript, [["synthesizer", "stopped"]]), status: "stopped", phase: "synthesis", round: 1 });
  const draft = cardTitled(synthesis, "Round 1 · Synthesis");
  assert.equal(draft.synthesizer?.state, "stopped");
  assert.equal(draft.summary.startsWith("Synthesizer: Stopped"), true, draft.summary);
});

test("while the room is paused its current card says so, never Running", () => {
  const transcript = [...OPENING, replyEntry("seat-1", "One."), replyEntry("seat-2", "Two.")];
  const paused = parseRoom({ ...rawRoom(transcript, [["seat-1", "answered"], ["seat-2", "answered"]]), status: "paused", pauseReason: "operator" });
  const card = cardTitled(paused, "Proposals");
  assert.equal(card.statusText, "Paused");
  const running = parseRoom(rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "running"]]));
  assert.equal(cardTitled(running, "Proposals").statusText, "Running");
  const stopped = stoppedInReview("stopped");
  assert.equal(cardTitled(stopped, "Round 1 · Review").statusText, null);
});

test("a tile's preview is the reply's first three lines, checked on a ten-line reply", () => {
  const text = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}.`).join("\n");
  const room = parseRoom(rawRoom([...OPENING, replyEntry("seat-1", text)], [["seat-1", "answered"], ["seat-2", "running"]]));
  const tile = cardTitled(room, "Proposals").tiles.find((t) => t.seatId === "seat-1")!;
  assert.equal(tile.preview, "Line 1.\nLine 2.\nLine 3.");
});

test("an opened Review reply holds its verdict line once", () => {
  const transcript = [
    ...OPENING,
    replyEntry("seat-1", "One."),
    replyEntry("seat-2", "Two."),
    draftEntry(1),
    { kind: "prompt", atMs: 3, phase: "review", round: 1, seatId: null, text: "Review the draft." },
    reviewEntry("seat-1", "Fine, but watch the cache.\n\nVERDICT: AGREE\n", 1, "agree"),
    { ...reviewEntry("seat-2", "No tests.\nVERDICT: OBJECT", 1, "object"), usage: USAGE },
  ];
  const room = parseRoom({ ...rawRoom(transcript, [["seat-1", "answered"], ["seat-2", "answered"]]), phase: "review", round: 1 });
  for (const tile of cardTitled(room, "Round 1 · Review").tiles) {
    const reply = tile.reply!;
    const shown = [reply.shared, reply.pastCut ?? "", reply.verdictLine ?? ""].join("\n");
    assert.equal(shown.match(/VERDICT:/g)?.length, 1, shown);
    assert.equal(tile.preview.includes("VERDICT:"), false, tile.preview);
  }
});

test("a pause Quay records for a tree change or the budget is read like their own entries, never with the fallback wording", () => {
  for (const reason of ["treeChange", "budget"]) {
    const transcript = [...OPENING, replyEntry("seat-1", "One."), replyEntry("seat-2", "Two."), { kind: "paused", atMs: 3, phase: "proposals", round: 0, reason }];
    const room = parseRoom({ ...rawRoom(transcript, [["seat-1", "answered"], ["seat-2", "answered"]]), status: "paused", pauseReason: reason });
    const notices = streamCards(room).flatMap((item) => (item.kind === "notice" ? [item.text] : []));
    assert.equal(notices.length, 1, reason);
    assert.equal(notices[0].startsWith("The room paused after"), false, notices[0]);
  }
  const tree = parseRoom({ ...rawRoom([...OPENING, { kind: "paused", atMs: 3, phase: "proposals", round: 0, reason: "treeChange" }], []), status: "paused", pauseReason: "treeChange" });
  const notice = streamCards(tree).find((item) => item.kind === "notice");
  assert.equal(notice?.kind === "notice" && notice.text.includes("working tree changed during Proposals"), true);
});
