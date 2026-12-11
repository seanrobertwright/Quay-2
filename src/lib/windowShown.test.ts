/// <reference types="node" />
// Whether Quay's window is showing: minimizing tells the page nothing, so it is learned from Tauri.
import { emitEvent, fakeInvoke, mount, setMinimized, unmount } from "../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";

const { isWindowShown, onWindowShownChange, useWindowShown } = await import("./windowShown.ts");
const { useArchonHealth } = await import("../slices/shell/useArchonHealth.ts");

/** Lets the questions put to Tauri be answered. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

afterEach(async () => {
  await act(async () => setMinimized(false));
  unmount();
  Reflect.deleteProperty(document, "visibilityState");
});

test("minimizing and restoring each tell a subscriber once, though the page still counts as visible", async () => {
  const told: boolean[] = [];
  const stop = onWindowShownChange(() => told.push(isWindowShown()));
  await settle();
  assert.equal(isWindowShown(), true);
  setMinimized(true);
  await settle();
  assert.equal(document.visibilityState, "visible");
  assert.deepEqual(told, [false]);
  setMinimized(true);
  await settle();
  assert.deepEqual(told, [false], "a resize that changes nothing");
  setMinimized(false);
  await settle();
  assert.deepEqual(told, [false, true]);
  stop();
  setMinimized(true);
  await settle();
  assert.deepEqual(told, [false, true], "nothing after unsubscribing");
});

test("a window already minimized when something subscribes is found out", async () => {
  setMinimized(true);
  const told: boolean[] = [];
  const stop = onWindowShownChange(() => told.push(isWindowShown()));
  await settle();
  assert.deepEqual(told, [false]);
  stop();
});

test("restoring before the last question is answered still ends up shown", async () => {
  const stop = onWindowShownChange(() => {});
  await settle();
  setMinimized(true);
  setMinimized(false);
  emitEvent("tauri://resize", { width: 1280, height: 800 });
  await settle();
  assert.equal(isWindowShown(), true);
  stop();
});

test("a page the browser hides counts as not showing", async () => {
  const told: boolean[] = [];
  const stop = onWindowShownChange(() => told.push(isWindowShown()));
  await settle();
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  assert.deepEqual(told, [false]);
  stop();
});

test("useWindowShown follows the window being minimized and restored", async () => {
  const seen: boolean[] = [];
  const Probe = () => {
    seen.push(useWindowShown());
    return null;
  };
  await mount(createElement(Probe));
  await act(settle);
  await act(async () => setMinimized(true));
  await act(settle);
  assert.equal(seen[seen.length - 1], false);
  await act(async () => setMinimized(false));
  await act(settle);
  assert.equal(seen[seen.length - 1], true);
});

test("a minimized Quay does not ask after Archon's health, and asks at once when restored", async () => {
  let asked = 0;
  fakeInvoke(async (cmd) => {
    assert.equal(cmd, "archon_check_health");
    asked++;
    return { online: true };
  });
  const Probe = () => {
    useArchonHealth({ enabled: true, workflowsOnline: null });
    return null;
  };
  await mount(createElement(Probe));
  await act(settle);
  assert.equal(asked, 1);
  await act(async () => setMinimized(true));
  await act(settle);
  await act(async () => void window.dispatchEvent(new window.Event("focus")));
  assert.equal(asked, 1);
  await act(async () => setMinimized(false));
  await act(settle);
  assert.equal(asked, 2);
});
