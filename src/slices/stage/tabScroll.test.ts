/// <reference types="node" />
// The strip's scrolling rules (P23), on tabs of uneven width.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TAB_FADE, hiddenSide, isTabInView, moreOn, stepTarget, tabsOverflow, type ScrollSide, type TabSpan } from "./tabScroll.ts";

/** Tabs of these widths, side by side. */
const spans = (...widths: number[]): TabSpan[] => {
  let at = 0;
  return widths.map((width) => ({ start: at, end: (at += width) }));
};
const TABS = spans(100, 60, 190, 80, 120, 150);
const CONTENT = 700;
const WIDTH = 300;
const at = (left: number, width = WIDTH) => ({ left, width, content: CONTENT });

/** Every stop from `left` until a step has nowhere to go. */
function stops(side: ScrollSide, left: number, width = WIDTH): number[] {
  const found: number[] = [];
  for (let to = stepTarget(side, TABS, at(left, width)); to !== null; to = stepTarget(side, TABS, at(left, width))) {
    assert.ok(side === "right" ? to > left : to < left, "every step moves on");
    left = to;
    found.push(to);
  }
  return found;
}

test("the tabs overflow only when they are wider than the room they have without the controls", () => {
  assert.equal(tabsOverflow(300, 300), false);
  assert.equal(tabsOverflow(300.6, 300), false, "a rounding difference is no overflow");
  assert.equal(tabsOverflow(302, 300), true);
});

test("there is more to a side only while tabs are hidden past it", () => {
  assert.deepEqual([moreOn("left", at(0)), moreOn("right", at(0))], [false, true]);
  assert.deepEqual([moreOn("left", at(200)), moreOn("right", at(200))], [true, true]);
  assert.deepEqual([moreOn("left", at(400)), moreOn("right", at(400))], [true, false]);
  assert.equal(moreOn("right", at(399.7)), false, "a fraction short of the end is the end");
});

test("each step right brings the next cut-off tab fully into view, clear of the fade, up to the end", () => {
  assert.deepEqual(stops("right", 0), [350 - WIDTH + TAB_FADE, 430 - WIDTH + TAB_FADE, 550 - WIDTH + TAB_FADE, CONTENT - WIDTH]);
});

test("each step left brings the tab before into view, clear of the fade, down to the start", () => {
  assert.deepEqual(stops("left", CONTENT - WIDTH), [350 - TAB_FADE, 160 - TAB_FADE, 100 - TAB_FADE, 0]);
});

test("a strip narrower than a tab still reaches both ends", () => {
  assert.equal(stops("right", 0, 50).at(-1), CONTENT - 50);
  assert.equal(stops("left", CONTENT - 50, 50).at(-1), 0);
});

test("with no tabs there is nowhere to step", () => {
  assert.equal(stepTarget("right", [], { left: 0, width: 300, content: 0 }), null);
});

test("a tab is in view only when all of it is, clear of a fade", () => {
  assert.equal(isTabInView({ start: 200, end: 290 }, at(0)), false, "its end is under the fade");
  assert.equal(isTabInView({ start: 550, end: 700 }, at(400)), true, "there is no fade at the end");
  assert.equal(isTabInView({ start: 0, end: 100 }, at(0)), true);
  assert.equal(isTabInView({ start: 0, end: 100 }, at(40)), false);
  assert.equal(isTabInView({ start: 250, end: 330 }, at(0)), false);
});

test("a point is hidden past the side it lies beyond", () => {
  assert.equal(hiddenSide(50, at(100)), "left");
  assert.equal(hiddenSide(150, at(100)), null);
  assert.equal(hiddenSide(450, at(100)), "right");
});
