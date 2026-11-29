/// <reference types="node" />
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createOrbClock } from "./orbClock.ts";

const { ThinkingOrb } = await import("./ThinkingOrb.tsx");

let mounted: { root: Root; container: HTMLElement } | null = null;
const originalMatchMedia = window.matchMedia;
const originalIntersectionObserver = globalThis.IntersectionObserver;

afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
  window.matchMedia = originalMatchMedia;
  globalThis.IntersectionObserver = originalIntersectionObserver;
});

function render(node: ReactNode): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  act(() => root.render(node));
  return container;
}

function makeTestClock() {
  let now = 0;
  let nextId = 1;
  const frames = new Map<number, (ms: number) => void>();
  const clock = createOrbClock({
    now: () => now,
    requestFrame: (cb) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      frames.delete(id);
    },
    isHidden: () => false,
    onVisibilityChange: () => () => {},
  });
  return {
    clock,
    step(ms: number) {
      now = ms;
      const queued = [...frames.entries()];
      frames.clear();
      for (const [, cb] of queued) cb(ms);
    },
  };
}

function installFakeMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<() => void>();
  window.matchMedia = ((query: string) => ({
    media: query,
    get matches() {
      return matches;
    },
    onchange: null,
    addEventListener: (_type: string, cb: () => void) => void listeners.add(cb),
    removeEventListener: (_type: string, cb: () => void) => void listeners.delete(cb),
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => true,
  })) as unknown as typeof window.matchMedia;

  return {
    setMatches(next: boolean) {
      matches = next;
      act(() => {
        for (const cb of [...listeners]) cb();
      });
    },
  };
}

function installFakeIntersectionObserver() {
  let callback: IntersectionObserverCallback | null = null;
  class FakeIntersectionObserver {
    constructor(cb: IntersectionObserverCallback) {
      callback = cb;
    }
    observe() {}
    unobserve() {}
    disconnect() {
      callback = null;
    }
    takeRecords() {
      return [];
    }
    readonly root = null;
    readonly rootMargin = "";
    readonly thresholds = [0];
  }
  globalThis.IntersectionObserver = FakeIntersectionObserver as unknown as typeof IntersectionObserver;

  return {
    trigger(isIntersecting: boolean) {
      act(() => {
        callback?.([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
    },
  };
}

test("decorative orb is hidden from assistive tech and defaults to the 20 px small preset", () => {
  installFakeMatchMedia(false);
  const { clock } = makeTestClock();
  const container = render(createElement(ThinkingOrb, { design: "connecting", clock }));
  const canvas = container.querySelector("canvas")!;

  assert.equal(canvas.dataset.orb, "connecting");
  assert.equal(canvas.dataset.orbSize, "small");
  assert.equal(canvas.style.width, "20px");
  assert.equal(canvas.style.height, "20px");
  assert.equal(canvas.getAttribute("aria-hidden"), "true");
  assert.equal(canvas.getAttribute("role"), null);
  assert.equal(canvas.getAttribute("aria-label"), null);
  assert.equal(clock.size(), 1);
});

test("standalone orb exposes role=img and its accessible label, and regular uses 64 px", () => {
  installFakeMatchMedia(false);
  const { clock } = makeTestClock();
  const container = render(
    createElement(ThinkingOrb, { design: "searching", size: "regular", label: "Loading preview", clock }),
  );
  const canvas = container.querySelector("canvas")!;

  assert.equal(canvas.dataset.orb, "searching");
  assert.equal(canvas.dataset.orbSize, "regular");
  assert.equal(canvas.style.width, "64px");
  assert.equal(canvas.style.height, "64px");
  assert.equal(canvas.getAttribute("role"), "img");
  assert.equal(canvas.getAttribute("aria-label"), "Loading preview");
  assert.equal(canvas.getAttribute("aria-hidden"), null);
});

test("reduced motion skips the animation clock and reacts when toggled off", () => {
  const media = installFakeMatchMedia(true);
  const { clock } = makeTestClock();
  render(createElement(ThinkingOrb, { design: "working", clock }));

  assert.equal(clock.size(), 0, "still frame under reduced motion does not subscribe to the clock");

  media.setMatches(false);
  assert.equal(clock.size(), 1, "turning reduced motion off starts ticking");
});

test("offscreen orb unsubscribes from the clock and resumes when back in view", () => {
  installFakeMatchMedia(false);
  const io = installFakeIntersectionObserver();
  const { clock } = makeTestClock();
  render(createElement(ThinkingOrb, { design: "weaving", clock }));

  assert.equal(clock.size(), 1);

  io.trigger(false);
  assert.equal(clock.size(), 0, "scrolling offscreen pauses the orb");

  io.trigger(true);
  assert.equal(clock.size(), 1, "scrolling back on screen resumes the orb");
});

test("unmounting unsubscribes cleanly from the shared clock", () => {
  installFakeMatchMedia(false);
  const { clock } = makeTestClock();
  render(createElement(ThinkingOrb, { design: "solving", clock }));
  assert.equal(clock.size(), 1);

  act(() => mounted?.root.unmount());
  mounted?.container.remove();
  mounted = null;

  assert.equal(clock.size(), 0);
});
