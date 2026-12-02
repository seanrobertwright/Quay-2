/// <reference types="node" />
// A room paused because Quay couldn't save it, on its stage tab: the band and the stream's notice
// name the button the operator presses, Resume, and nothing names a "Try again" the tab doesn't
// have. Only Tauri's `invoke` is faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom, ROOM_ID } = await import("./roomFixtures.ts");

const SAVE_FAILED = () => ({
  ...rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "queued"]]),
  status: "paused",
  pauseReason: "saveFailed",
  saveError: "The disk is full.",
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

async function render(raw: unknown) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw) })));
  return container;
}

test("a room paused by a failed save names Resume, the button that saves it, and never Try again", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return SAVE_FAILED();
  });
  const tab = await render(SAVE_FAILED());
  const band = tab.querySelector("[data-pause-band]");
  assert.ok(band, "the band is there");
  const says = band.querySelector("p")?.textContent ?? "";
  assert.ok(says.includes("until Resume saves them"), says);
  assert.equal(tab.textContent?.includes("Try again"), false, "nothing on the tab says Try again");

  const resume = [...band.querySelectorAll("button")].find((b) => b.textContent === "Resume");
  assert.ok(resume, "the band's button is Resume");
  await act(async () => resume.click());
  assert.deepEqual(calls, [["group_chat_resume", { roomId: ROOM_ID }]]);
});
