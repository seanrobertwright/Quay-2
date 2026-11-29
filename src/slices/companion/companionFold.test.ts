// Unit tests for the companion's fold (#861): the operator folds and unfolds it, asking for
// something in it unfolds it, and the Praxis Builder unfolds it only while its tab is in front.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AttentionItem } from "../attention/attentionQueue.ts";
import {
  builderCameInFront,
  builderLeftFront,
  companionAsked,
  foldChoice,
  foldToggled,
  startingFold,
  waitsInCompanion,
} from "./companionFold.ts";

const permission = (terminalId: string) => ({ kind: "permission", terminalId, waitingSince: 1 }) as AttentionItem;

test("a terminal waits in the companion when a surface of its asks there, or a permission request of its is pending", () => {
  assert.equal(waitsInCompanion("t1", 1, []), true);
  assert.equal(waitsInCompanion("t1", 0, [permission("t1")]), true);
});

test("nothing waits in the companion for a quiet terminal, another terminal's request, a finished turn, or no terminal", () => {
  assert.equal(waitsInCompanion("t1", 0, []), false);
  assert.equal(waitsInCompanion("t1", 0, [permission("t2")]), false);
  assert.equal(waitsInCompanion("t1", 0, [{ kind: "finishedTurn", terminalId: "t1", project: null, waitingSince: 1 }]), false);
  assert.equal(waitsInCompanion(null, 0, [permission("t1")]), false);
});

test("the toggle folds an unfolded companion and unfolds a folded one", () => {
  assert.equal(foldToggled(startingFold(false)).folded, true);
  assert.equal(foldToggled(startingFold(true)).folded, false);
});

test("asking for something in the companion unfolds it, and leaves an unfolded one alone", () => {
  assert.equal(companionAsked(startingFold(true)).folded, false);
  assert.equal(companionAsked(startingFold(false)).folded, false);
});

test("the builder unfolds a folded companion while its tab is in front, then folds it back", () => {
  const inBuilder = builderCameInFront(startingFold(true));
  assert.equal(inBuilder.folded, false);
  assert.equal(builderLeftFront(inBuilder).folded, true);
});

test("the builder leaves an unfolded companion unfolded when its tab goes", () => {
  assert.equal(builderLeftFront(builderCameInFront(startingFold(false))).folded, false);
});

test("a fold the operator makes in the builder stands when its tab goes", () => {
  const foldedInBuilder = foldToggled(builderCameInFront(startingFold(false)));
  assert.equal(builderLeftFront(foldedInBuilder).folded, true);
  // unfolded by the builder, folded and unfolded again by hand: the operator's last word is unfolded
  const unfoldedByHand = foldToggled(foldToggled(builderCameInFront(startingFold(true))));
  assert.equal(builderLeftFront(unfoldedByHand).folded, false);
});

test("asking for a companion view in the builder keeps it unfolded when the tab goes", () => {
  assert.equal(builderLeftFront(companionAsked(builderCameInFront(startingFold(true)))).folded, false);
});

test("the fold to remember is the operator's, not the builder's unfold", () => {
  assert.equal(foldChoice(startingFold(true)), true);
  assert.equal(foldChoice(builderCameInFront(startingFold(true))), true);
  assert.equal(foldChoice(foldToggled(builderCameInFront(startingFold(true)))), true);
  assert.equal(foldChoice(companionAsked(builderCameInFront(startingFold(true)))), false);
  assert.equal(foldChoice(builderCameInFront(startingFold(false))), false);
});
