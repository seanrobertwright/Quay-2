/// <reference types="node" />
// The Usage data section of Settings: it shows the backend's tracking setting, turns it on and off,
// and reports what Export and Reveal did.
import { fakeInvoke, mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";

const { UsageDataSettings } = await import("./UsageDataSettings.tsx");

afterEach(unmount);

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const button = (name: RegExp) =>
  [...document.querySelectorAll("button")].find((b) => name.test(b.textContent ?? "")) as HTMLButtonElement;

test("shows the saved setting and turns it off", async () => {
  const calls: [string, unknown][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return cmd === "usage_data_enabled" ? true : null;
  });
  await mount(createElement(UsageDataSettings));
  await settle();
  const toggle = button(/Track feature usage/);
  assert.equal(toggle.getAttribute("aria-pressed"), "true");
  await act(async () => toggle.click());
  await settle();
  assert.deepEqual(calls.at(-1), ["usage_data_set_enabled", { on: false }]);
  assert.equal(toggle.getAttribute("aria-pressed"), "false");
  assert.match(document.querySelector('[role="status"]')?.textContent ?? "", /off/);
});

test("a setting that couldn't be saved still holds, and says why", async () => {
  fakeInvoke(async (cmd) => {
    if (cmd === "usage_data_enabled") return true;
    throw "disk full";
  });
  await mount(createElement(UsageDataSettings));
  await settle();
  const toggle = button(/Track feature usage/);
  await act(async () => toggle.click());
  await settle();
  assert.equal(toggle.getAttribute("aria-pressed"), "false");
  assert.equal(document.querySelector('[role="alert"]')?.textContent, "disk full");
});

test("export reports the path written, or that it was cancelled", async () => {
  let picked: string | null = "C:\\Users\\op\\usage-data-2026-12-20.zip";
  fakeInvoke(async (cmd) => (cmd === "usage_data_enabled" ? true : cmd === "usage_data_export" ? picked : null));
  await mount(createElement(UsageDataSettings));
  await settle();
  await act(async () => button(/Export usage data/).click());
  await settle();
  assert.match(document.querySelector('[role="status"]')?.textContent ?? "", /usage-data-2026-12-20\.zip/);
  picked = null;
  await act(async () => button(/Export usage data/).click());
  await settle();
  assert.equal(document.querySelector('[role="status"]')?.textContent, "Export cancelled.");
});
