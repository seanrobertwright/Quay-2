/// <reference types="node" />
// Component tests for the stage tab bar while its tabs overflow (P23): the arrows, the fades, the
// hidden waiting dot, the wheel and the All tabs menu. The test DOM lays nothing out, so a fake
// layout stands in: every tab is 100 px wide, and the tabs have `room` px without the controls.
import "../../test-support/dom.ts";
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { TerminalInfo } from "../terminal/types.ts";

const { StageTabBar } = await import("./StageTabBar.tsx");
const { HOLD_DELAY_MS, HOLD_REPEAT_MS } = await import("./TabScrollControls.tsx");
const { TAB_FADE } = await import("./tabScroll.ts");

const TAB = 100;
/** The two arrows and the All tabs button together. */
const CONTROLS = 76;

let room = 1000;
let scrollLeft = 0;
/** What was brought into view, in order. */
let revealed: Element[] = [];

const isStrip = (el: Element) => el.getAttribute("aria-label") === "Stage tabs";
const strip = () => document.querySelector<HTMLElement>('[aria-label="Stage tabs"]')!;
const contentWidth = () => strip().children.length * TAB;
const controlsShown = () => document.querySelector('[aria-label="All tabs"]') !== null;
const stripWidth = () => Math.min(contentWidth(), room - (controlsShown() ? CONTROLS : 0));
const maxScroll = () => Math.max(0, contentWidth() - stripWidth());

const saved = new Map<string, PropertyDescriptor | undefined>();
const stub = (name: string, descriptor: PropertyDescriptor) => {
  saved.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...descriptor });
};
const scrollTo = (el: HTMLElement, left: number) => {
  const to = Math.max(0, Math.min(left, maxScroll()));
  if (to === scrollLeft) return;
  scrollLeft = to;
  el.dispatchEvent(new Event("scroll"));
  el.dispatchEvent(new Event("scrollend"));
};

beforeEach(() => {
  room = 1000;
  scrollLeft = 0;
  revealed = [];
  stub("scrollWidth", { get(this: HTMLElement) { return isStrip(this) ? contentWidth() : 0; } });
  stub("clientWidth", { get(this: HTMLElement) { return isStrip(this) ? stripWidth() : 0; } });
  stub("scrollLeft", { get(this: HTMLElement) { return isStrip(this) ? scrollLeft : 0; }, set() {} });
  stub("scrollTo", { value(this: HTMLElement, to: { left: number }) { scrollTo(this, to.left); } });
  stub("scrollBy", { value(this: HTMLElement, by: { left: number }) { scrollTo(this, scrollLeft + by.left); } });
  stub("scrollIntoView", {
    value(this: HTMLElement) {
      revealed.push(this);
      const index = [...strip().children].findIndex((tab) => tab.contains(this));
      const [start, end] = [index * TAB - TAB_FADE, (index + 1) * TAB + TAB_FADE];
      if (start < scrollLeft) scrollTo(strip(), start);
      else if (end > scrollLeft + stripWidth()) scrollTo(strip(), end - stripWidth());
    },
  });
  stub("getBoundingClientRect", {
    value(this: HTMLElement) {
      const rect = (left: number, width: number) => ({ left, width, right: left + width, top: 0, bottom: 34, height: 34, x: left, y: 0 });
      if (isStrip(this)) return rect(0, stripWidth());
      const index = [...strip().children].findIndex((tab) => tab.contains(this));
      if (index >= 0) return rect(index * TAB - scrollLeft, TAB);
      if (this.contains(strip())) return rect(0, stripWidth() + (controlsShown() ? CONTROLS : 0));
      if (this.className === "flex-1") return rect(0, Math.max(0, room - stripWidth() - (controlsShown() ? CONTROLS : 0)));
      return rect(0, 0);
    },
  });
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  }
  saved.clear();
  mock.timers.reset();
});

const terminals = (count: number): TerminalInfo[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `t${i}`,
    name: `term-${i}`,
    project_path: "C:/work/repo",
    run_kind: "claude",
    permission_mode: "normal",
    live_mode: "normal",
    claude_status: "idle",
    auto_approved_count: 0,
  }));

interface Shown {
  count?: number;
  currentId?: string;
  tools?: { id: string; label: string; from?: string; waits?: boolean }[];
  frontToolId?: string | null;
}

function render(first: Shown = {}) {
  const calls: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const show = ({ count = 8, currentId = "t0", tools = [], frontToolId = null }: Shown) =>
    act(() =>
      root.render(
        createElement(StageTabBar, {
          terminals: terminals(count),
          currentTerminalId: currentId,
          layout: "single",
          zoomedFromLayout: null,
          onSelectTerminal: (id: string) => void calls.push(`select ${id}`),
          onNewTerminal() {},
          onUnsplit() {},
          onSplitHorizontal() {},
          onSplitVertical() {},
          onSplitGrid() {},
          onToggleZoom() {},
          tools: tools.map((tool) => ({ ...tool, icon: null })),
          frontToolId,
          onSelectTool: (id: string) => void calls.push(`tool ${id}`),
        })
      )
    );
  show(first);
  const find = (name: string) =>
    ([...container.querySelectorAll("button")] as HTMLButtonElement[]).find((b) => b.getAttribute("aria-label") === name) ?? null;
  const named = (name: string) => {
    const found = find(name);
    assert.ok(found, `no button named ${name}`);
    return found;
  };
  const fades = () => [...container.querySelectorAll("[data-tab-fade]")].map((f) => f.getAttribute("data-tab-fade"));
  return { calls, show, find, named, fades };
}

const pointer = (el: Element, type: string) => act(() => void el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 })));
const isDisabled = (el: Element) => el.getAttribute("aria-disabled") === "true";

test("while every tab fits there are no arrows, fades or All tabs button", () => {
  room = 800;
  const { find, fades } = render();
  assert.deepEqual([find("Scroll tabs left"), find("Scroll tabs right"), find("All tabs")].map((b) => b === null), [true, true, true]);
  assert.deepEqual(fades(), []);
});

test("the controls show while tabs overflow and go when they fit again", () => {
  room = 500;
  const { find, show } = render();
  assert.equal(find("All tabs") !== null, true);
  // Five tabs just fit without the controls, though not beside them.
  show({ count: 5 });
  assert.equal(find("All tabs") === null, true);
  show({ count: 6 });
  assert.equal(find("All tabs") !== null, true);
});

test("each arrow is disabled at its own end, and the fades show only where tabs are hidden", () => {
  room = 500;
  const { named, fades } = render();
  assert.deepEqual([isDisabled(named("Scroll tabs left")), isDisabled(named("Scroll tabs right"))], [true, false]);
  assert.deepEqual(fades(), ["right"]);
  act(() => named("Scroll tabs right").click());
  assert.equal(scrollLeft, 5 * TAB - (500 - CONTROLS) + TAB_FADE, "the fifth tab is fully in view");
  assert.deepEqual([isDisabled(named("Scroll tabs left")), isDisabled(named("Scroll tabs right"))], [false, false]);
  assert.deepEqual(fades(), ["left", "right"]);
  for (let i = 0; i < 4; i++) act(() => named("Scroll tabs right").click());
  assert.equal(scrollLeft, maxScroll());
  assert.equal(isDisabled(named("Scroll tabs right")), true);
  assert.deepEqual(fades(), ["left"]);
});

test("holding an arrow repeats the step, and letting go stops it with no extra step", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  room = 400;
  const { named } = render({ count: 20 });
  const right = named("Scroll tabs right");
  pointer(right, "pointerdown");
  assert.equal(scrollLeft, 0);
  act(() => mock.timers.tick(HOLD_DELAY_MS));
  const once = scrollLeft;
  assert.ok(once > 0);
  act(() => mock.timers.tick(HOLD_REPEAT_MS));
  const twice = scrollLeft;
  assert.equal(twice, once + TAB);
  pointer(right, "pointerup");
  act(() => right.click());
  act(() => mock.timers.tick(HOLD_REPEAT_MS * 5));
  assert.equal(scrollLeft, twice);
  act(() => right.click());
  assert.equal(scrollLeft, twice + TAB, "the next click steps again");
});

test("leaving a held arrow, or the bar going away, stops the repeat", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  room = 400;
  const { named } = render({ count: 20 });
  const right = named("Scroll tabs right");
  pointer(right, "pointerdown");
  // React hears a pointer leaving as its `pointerout`.
  pointer(right, "pointerout");
  act(() => mock.timers.tick(HOLD_DELAY_MS * 3));
  assert.equal(scrollLeft, 0);
  pointer(right, "pointerdown");
  act(() => mounted!.root.unmount());
  mounted!.container.remove();
  mounted = null;
  mock.timers.tick(HOLD_DELAY_MS * 3);
  assert.equal(scrollLeft, 0);
});

test("the current tab is brought into view when it changes, and stays where the operator scrolled otherwise", () => {
  room = 500;
  const { show, named } = render();
  show({ currentId: "t7" });
  assert.equal(scrollLeft, maxScroll());
  for (let i = 0; i < 8; i++) act(() => named("Scroll tabs left").click());
  assert.equal(scrollLeft, 0);
  show({ currentId: "t7" });
  assert.equal(scrollLeft, 0, "another render doesn't pull the operator back");
  show({ currentId: "t6" });
  assert.ok(scrollLeft > 0);
});

test("the current tab stays in view when the controls appear beside it", () => {
  room = 800;
  const { show } = render({ currentId: "t7" });
  assert.equal(scrollLeft, 0);
  room = 790;
  show({ currentId: "t7" });
  assert.equal(scrollLeft, maxScroll());
});

test("a tool tab waiting out of view puts the waiting dot on the arrow that leads to it", () => {
  room = 500;
  const tools = [{ id: "ask", label: "Ask", waits: true }];
  const { named, find } = render({ tools });
  const right = named("Scroll tabs right, a tab is waiting");
  assert.ok(right.querySelector("[data-hidden-waiting-dot]"));
  assert.equal(named("Scroll tabs left").querySelector("[data-hidden-waiting-dot]") === null, true);
  for (let i = 0; i < 9; i++) act(() => right.click());
  assert.equal(find("Scroll tabs right, a tab is waiting") === null, true, "the tab is in view, with its own dot");
});

test("turning the wheel over the strip scrolls it sideways, and Ctrl with the wheel is left alone", () => {
  room = 500;
  render();
  const wheel = (init: Record<string, unknown>) => {
    const event = new Event("wheel", { bubbles: true, cancelable: true });
    Object.assign(event, { deltaX: 0, deltaY: 0, ctrlKey: false }, init);
    act(() => void strip().dispatchEvent(event));
    return event.defaultPrevented;
  };
  assert.equal(wheel({ deltaY: 120 }), true);
  assert.equal(scrollLeft, 120);
  assert.equal(wheel({ deltaY: 120, ctrlKey: true }), false);
  assert.equal(wheel({ deltaX: 80, deltaY: 10 }), false, "a sideways turn is the browser's own");
  assert.equal(scrollLeft, 120);
});

test("All tabs lists the terminals and then the tools, with the current one checked, and choosing one brings it to the front", () => {
  room = 300;
  const { named, calls } = render({
    count: 3,
    currentId: "t1",
    tools: [
      { id: "swarm", label: "Swarm builder" },
      { id: "ask", label: "Ask", from: "term-0", waits: true },
    ],
  });
  const open = () => act(() => named("All tabs").click());
  open();
  assert.equal(named("All tabs").getAttribute("aria-expanded"), "true");
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menu"][aria-label="All tabs"] [role="menuitemcheckbox"]')];
  assert.deepEqual(
    items().map((item) => item.getAttribute("aria-checked")),
    ["false", "true", "false", "false", "false"]
  );
  assert.match(items()[0].textContent ?? "", /term-0.*claude/);
  assert.match(items()[4].textContent ?? "", /Ask.*term-0, waiting on you/);
  act(() => items()[2].click());
  open();
  act(() => items()[4].click());
  assert.deepEqual(calls, ["select t2", "tool ask"]);
});

test("when the controls go while one has focus, the current tab takes it", () => {
  room = 500;
  const { named, show } = render();
  act(() => named("All tabs").focus());
  show({ count: 3 });
  assert.equal((document.activeElement as HTMLElement).getAttribute("data-terminal-id"), "t0");
  // Nor is it lost from the open menu, which is drawn outside the bar.
  show({ count: 8 });
  act(() => named("All tabs").click());
  assert.equal(document.activeElement?.getAttribute("role"), "menuitemcheckbox");
  show({ count: 3 });
  assert.equal((document.activeElement as HTMLElement).getAttribute("data-terminal-id"), "t0");
});

test("choosing the current tab in All tabs brings it back into view", () => {
  room = 500;
  const { named } = render();
  for (let i = 0; i < 6; i++) act(() => named("Scroll tabs right").click());
  assert.equal(scrollLeft, maxScroll());
  act(() => named("All tabs").click());
  act(() => document.querySelector<HTMLElement>('[role="menuitemcheckbox"][aria-checked="true"]')!.click());
  assert.equal(scrollLeft, 0);
});

test("All tabs stays open while the strip scrolls", () => {
  room = 500;
  const { named } = render();
  act(() => named("All tabs").click());
  act(() => scrollTo(strip(), 150));
  assert.equal(named("All tabs").getAttribute("aria-expanded"), "true");
});

test("after a held arrow is let go off the button, a key press on it steps", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  room = 400;
  const { named } = render({ count: 20 });
  const right = named("Scroll tabs right");
  pointer(right, "pointerdown");
  act(() => mock.timers.tick(HOLD_DELAY_MS));
  pointer(right, "pointerout");
  const at = scrollLeft;
  act(() => right.click());
  assert.equal(scrollLeft, at + TAB);
});

test("a tool tab is brought into view whole, with its Close button", () => {
  room = 500;
  render({ tools: [{ id: "ask", label: "Ask" }], frontToolId: "ask" });
  assert.equal(revealed[0].parentElement === strip(), true);
  assert.ok(revealed[0].querySelector('[aria-label="Close Ask"]'));
});
