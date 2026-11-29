/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOrbClock, type OrbClockHost } from "./orbClock.ts";

function fakeHost(initialNow = 1000) {
  let now = initialNow;
  let hidden = false;
  let nextId = 1;
  const frames = new Map<number, (ms: number) => void>();
  const visibilityListeners = new Set<() => void>();

  const host: OrbClockHost = {
    now: () => now,
    requestFrame: (cb) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      frames.delete(id);
    },
    isHidden: () => hidden,
    onVisibilityChange: (cb) => {
      visibilityListeners.add(cb);
      return () => visibilityListeners.delete(cb);
    },
  };

  return {
    host,
    pendingFrames: () => frames.size,
    visibilityListenerCount: () => visibilityListeners.size,
    step(ms: number) {
      now = ms;
      const queued = [...frames.entries()];
      frames.clear();
      for (const [, cb] of queued) cb(ms);
    },
    setHidden(value: boolean) {
      hidden = value;
      for (const cb of [...visibilityListeners]) cb();
    },
  };
}

test("multiple subscribers share one animation frame loop and stay in phase", () => {
  const f = fakeHost(1000);
  const clock = createOrbClock(f.host);
  const a: number[] = [];
  const b: number[] = [];

  const unsubA = clock.subscribe((s) => a.push(s));
  const unsubB = clock.subscribe((s) => b.push(s));

  assert.equal(f.pendingFrames(), 1, "only one rAF is scheduled for two listeners");
  assert.equal(f.visibilityListenerCount(), 1, "only one visibility listener is registered");

  f.step(1000);
  f.step(1250);

  assert.deepEqual(a, [0, 0.25]);
  assert.deepEqual(b, [0, 0.25]);

  unsubA();
  assert.equal(f.pendingFrames(), 1, "loop continues while one subscriber remains");
  unsubB();
  assert.equal(f.pendingFrames(), 0, "loop cancels once the last subscriber leaves");
  assert.equal(f.visibilityListenerCount(), 0, "visibility listener cleans up on empty");
});

test("clock pauses when the document hides and resumes when visible again", () => {
  const f = fakeHost(2000);
  const clock = createOrbClock(f.host);
  const ticks: number[] = [];

  const unsub = clock.subscribe((s) => ticks.push(s));
  f.step(2000);
  assert.deepEqual(ticks, [0]);
  assert.equal(f.pendingFrames(), 1);

  f.setHidden(true);
  assert.equal(f.pendingFrames(), 0, "pending rAF is cancelled while hidden");

  f.setHidden(false);
  assert.equal(f.pendingFrames(), 1, "loop resumes when visible again");
  f.step(2500);
  assert.deepEqual(ticks, [0, 0.5]);

  unsub();
});

test("subscribing while the document is already hidden waits until visible", () => {
  const f = fakeHost(500);
  f.setHidden(true);
  const clock = createOrbClock(f.host);
  const ticks: number[] = [];

  const unsub = clock.subscribe((s) => ticks.push(s));
  assert.equal(f.pendingFrames(), 0);

  f.setHidden(false);
  assert.equal(f.pendingFrames(), 1);
  f.step(700);
  assert.deepEqual(ticks, [0]);

  unsub();
});
