/// <reference types="node" />
// The project order's pure rules (#853): which gap a drag points at, what a drop or a one-place
// move does to the order, and how a project's place is read out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dropSlot, movedBy, movedToSlot, placeLabel } from "./projectOrder.ts";

// Three cards of uneven height, 8 px apart: a collapsed one, a tall expanded one, a collapsed one.
const CARDS = [
  { top: 0, bottom: 30 },
  { top: 38, bottom: 238 },
  { top: 246, bottom: 276 },
];

test("the drop slot is the gap before the first card whose midpoint is below the pointer", () => {
  assert.equal(dropSlot(CARDS, -20), 0, "above the list");
  assert.equal(dropSlot(CARDS, 14), 0, "upper half of the first card");
  assert.equal(dropSlot(CARDS, 16), 1, "lower half of the first card");
  assert.equal(dropSlot(CARDS, 137), 1, "upper half of the tall card");
  assert.equal(dropSlot(CARDS, 139), 2, "lower half of the tall card");
  assert.equal(dropSlot(CARDS, 262), 3, "lower half of the last card");
  assert.equal(dropSlot(CARDS, 900), 3, "below the list");
});

test("a list with no cards has one slot", () => {
  assert.equal(dropSlot([], 50), 0);
});

test("dropping a project in a slot moves it there and keeps the others in order", () => {
  const order = ["a", "b", "c", "d"];
  assert.deepEqual(movedToSlot(order, "a", 3), ["b", "c", "a", "d"]);
  assert.deepEqual(movedToSlot(order, "a", 4), ["b", "c", "d", "a"]);
  assert.deepEqual(movedToSlot(order, "d", 0), ["d", "a", "b", "c"]);
  assert.deepEqual(movedToSlot(order, "c", 1), ["a", "c", "b", "d"]);
});

test("dropping a project in either gap beside it, or a project that is not listed, changes nothing", () => {
  const order = ["a", "b", "c"];
  assert.equal(movedToSlot(order, "b", 1), null, "the gap above it");
  assert.equal(movedToSlot(order, "b", 2), null, "the gap below it");
  assert.equal(movedToSlot(order, "x", 0), null, "not a project");
});

test("moving a project by one place swaps it with its neighbour", () => {
  const order = ["a", "b", "c"];
  assert.deepEqual(movedBy(order, "b", -1), ["b", "a", "c"]);
  assert.deepEqual(movedBy(order, "b", 1), ["a", "c", "b"]);
});

test("the first project cannot move up, nor the last down", () => {
  const order = ["a", "b", "c"];
  assert.equal(movedBy(order, "a", -1), null);
  assert.equal(movedBy(order, "c", 1), null);
  assert.equal(movedBy(order, "x", 1), null);
});

test("a project's place reads as its name and its position in the list", () => {
  assert.equal(placeLabel("Quay-2", 1, 5), "Quay-2, 2 of 5");
});
