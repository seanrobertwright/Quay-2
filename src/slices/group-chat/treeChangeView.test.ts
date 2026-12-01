/// <reference types="node" />
// A tree change, in words: the notice between the cards and what the pause says, worked out from
// the room alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { controlsView } from "./controlsView.ts";
import { streamCards } from "./phaseCards.ts";
import { OPENING, rawRoom, replyEntry, satOutEntries } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";

const change = (over: Record<string, unknown> = {}) => ({
  phase: "proposals",
  round: 0,
  seatIds: ["seat-1", "seat-2"],
  files: ["src/lib.rs"],
  moreFiles: 0,
  error: null,
  ...over,
});

/** A room paused for `treeChange` after Proposals, its stream recording it. */
function changedRoom(treeChange = change()) {
  return parseRoom({
    ...rawRoom(
      [...OPENING, replyEntry("seat-1", "A."), replyEntry("seat-2", "B."), { kind: "treeChange", atMs: 3, change: treeChange }],
      [["seat-1", "answered"], ["seat-2", "answered"]],
    ),
    status: "paused",
    pauseReason: "treeChange",
    treeChange,
  });
}

test("a tree change pauses the room with Resume and Stop, and the pause names the phase, its seats and the files", () => {
  const view = controlsView(changedRoom(change({ files: ["src/lib.rs", "notes/plan.md"] })));
  assert.equal(view.status, "Paused: the working tree changed");
  assert.equal(view.pause, "resume");
  assert.equal(view.canStop, true);
  assert.deepEqual(view.treeChange, {
    says: "The working tree changed during Proposals, in which Claude 1 and Claude 2 took turns. Deliberation is read-only, so the room paused.",
    files: ["src/lib.rs", "notes/plan.md"],
  });
});

test("the pause counts the files it doesn't list, and says when the tree couldn't be checked", () => {
  const more = controlsView(changedRoom(change({ moreFiles: 3 }))).treeChange;
  assert.deepEqual(more?.files, ["src/lib.rs", "and 3 more"]);
  const failed = controlsView(changedRoom(change({ files: [], error: "git is gone", seatIds: ["synthesizer"], phase: "synthesis", round: 2 }))).treeChange;
  assert.equal(failed?.says, "Quay couldn't check the working tree after Round 2 · Synthesis, in which Synthesizer took a turn: git is gone. The room paused.");
  assert.deepEqual(failed?.files, []);
});

test("a room that isn't paused for a tree change shows none", () => {
  assert.equal(controlsView(parseRoom(rawRoom(OPENING, [["seat-1", "running"]]))).treeChange, null);
  const byYou = parseRoom({ ...rawRoom(OPENING, [["seat-1", "running"]]), status: "paused", pauseReason: "operator" });
  assert.equal(controlsView(byYou).status, "Paused by you");
  assert.equal(controlsView(byYou).treeChange, null);
});

test("the stream shows a tree change as a notice after the card of its phase", () => {
  const shown = streamCards(changedRoom()).map((item) => (item.kind === "card" ? item.title : item.kind === "notice" ? item.text : item.heading));
  assert.deepEqual(shown, ["Opening", "Proposals", "The working tree changed during Proposals: src/lib.rs. Deliberation is read-only, so the room paused."]);
});

test("a phase that ends with a tree change and too few answers pauses for one reason at a time: the tree change, then too few answers", () => {
  const ended = [...OPENING, replyEntry("seat-1", "A."), ...satOutEntries("seat-2", "It timed out."), { kind: "treeChange", atMs: 4, change: change() }];
  const turns: [string, string][] = [["seat-1", "answered"], ["seat-2", "satOut"]];
  const treeChanged = parseRoom({ ...rawRoom(ended, turns), status: "paused", pauseReason: "treeChange", treeChange: change() });
  const notices = (room: ReturnType<typeof parseRoom>) => streamCards(room).flatMap((item) => (item.kind === "notice" ? [item.text] : []));
  const satOut = "Claude 2 sat out Proposals: It timed out.";
  const changed = "The working tree changed during Proposals: src/lib.rs. Deliberation is read-only, so the room paused.";
  assert.deepEqual(notices(treeChanged), [satOut, changed]);
  assert.equal(controlsView(treeChanged).status, "Paused: the working tree changed");
  assert.notEqual(controlsView(treeChanged).treeChange, null);

  // Resumed past the tree change, the room pauses again, now for too few answers
  const paused = { kind: "paused", atMs: 5, phase: "proposals", round: 0, reason: "tooFewAnswers" };
  const tooFew = parseRoom({ ...rawRoom([...ended, paused], turns), status: "paused", pauseReason: "tooFewAnswers", treeChange: null });
  const items = streamCards(tooFew);
  assert.deepEqual(notices(tooFew), [satOut, changed, "The room paused: fewer than 2 participants answered Proposals. Resume runs their failed turns again."]);
  assert.equal(new Set(items.map((item) => item.key)).size, items.length);
  assert.equal(controlsView(tooFew).status, "Paused: too few answers");
  assert.equal(controlsView(tooFew).treeChange, null);
});

test("the notice names the first five files and counts the rest, and says when the tree couldn't be checked", () => {
  const notice = (treeChange: ReturnType<typeof change>) =>
    streamCards(changedRoom(treeChange)).flatMap((item) => (item.kind === "notice" ? [item.text] : []));
  assert.deepEqual(notice(change({ files: ["a", "b", "c", "d", "e", "f"], moreFiles: 2 })), [
    "The working tree changed during Proposals: a, b, c, d, e and 3 more. Deliberation is read-only, so the room paused.",
  ]);
  assert.deepEqual(notice(change({ files: [], error: "git is gone" })), [
    "Quay couldn't check the working tree after Proposals: git is gone. The room paused.",
  ]);
});

test("a HEAD move is said in words, not listed as a file", () => {
  const moved = change({ files: [], headMoved: true });
  assert.deepEqual(controlsView(changedRoom(moved)).treeChange, {
    says: "The working tree changed during Proposals, in which Claude 1 and Claude 2 took turns. HEAD moved: a commit, a checkout or a reset. Deliberation is read-only, so the room paused.",
    files: [],
  });
  const notices = streamCards(changedRoom(change({ headMoved: true }))).flatMap((item) => (item.kind === "notice" ? [item.text] : []));
  assert.deepEqual(notices, [
    "The working tree changed during Proposals: src/lib.rs. HEAD moved: a commit, a checkout or a reset. Deliberation is read-only, so the room paused.",
  ]);
});
