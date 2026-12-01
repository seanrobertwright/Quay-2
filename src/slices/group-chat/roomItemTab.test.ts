/// <reference types="node" />
// Picking a room item, as App does it: the room's folder is selected and the room's tab opens, if it
// was closed, and comes in front, whichever folder was selected before. The tab's icon tells a
// waiting room. Only Tauri's `invoke` and its events are faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

const { useGroupChatTabs } = await import("./useGroupChatTabs.tsx");
const { OPENING, rawRoom } = await import("./roomFixtures.ts");
const { parseRoom } = await import("./roomTypes.ts");

const FOLDER = "E:/Projects/alpha";
const OTHER = "E:/Projects/beta";
const WAITING = parseRoom({ ...rawRoom(OPENING, [], FOLDER), status: "paused", waiting: { reason: "budgetReached", sinceMs: 5 } });

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

/** The tabs as App puts them together, with a button that picks the room item as App does. */
function Harness({ startIn }: { startIn: string }) {
  const [folder, setFolder] = useState(startIn);
  const [front, setFront] = useState<string | null>(null);
  const tabs = useGroupChatTabs({ activeProject: folder, frontId: front, onFront: setFront });
  const pick = () => {
    setFolder(WAITING.folder);
    tabs.reveal(WAITING);
  };
  return createElement(
    Fragment,
    null,
    createElement("button", { type: "button", onClick: pick }, "Pick the room item"),
    createElement("button", { type: "button", onClick: () => setFront(null) }, "Show the terminals"),
    createElement("button", { type: "button", onClick: () => front && tabs.close(front) }, "Close the tab"),
    createElement("p", { "data-folder": "" }, folder),
    createElement("p", { "data-front": "" }, front ?? ""),
    createElement(
      "ul",
      { "data-tabs": "" },
      tabs.tools.map((tool) => createElement("li", { key: tool.id, "data-waits": String(tool.waits === true) }, tool.label)),
    ),
  );
}

async function render(startIn: string) {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_rooms") return [];
    throw new Error(`unexpected ${cmd}`);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(Harness, { startIn })));
}

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const click = (name: string) =>
  act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === name)!.click());

test("picking a room item from another folder selects the room's folder and brings its tab in front", async () => {
  await render(OTHER);
  assert.equal(text("[data-tabs]"), "");

  await click("Pick the room item");

  assert.equal(text("[data-folder]"), FOLDER);
  assert.equal(text("[data-tabs]"), "Group chat");
  assert.equal(text("[data-front]"), `group-chat:${WAITING.id}`);
  assert.equal(document.querySelector("[data-waits]")?.getAttribute("data-waits"), "true", "the tab of a waiting room waits");
});

test("picking it again after the tab was closed, or left behind the terminals, brings it back in front", async () => {
  await render(FOLDER);
  await click("Pick the room item");
  await click("Close the tab");
  assert.equal(text("[data-tabs]"), "");

  await click("Pick the room item");
  assert.equal(text("[data-tabs]"), "Group chat");
  assert.equal(text("[data-front]"), `group-chat:${WAITING.id}`);

  await click("Show the terminals");
  await click("Pick the room item");
  assert.equal(text("[data-front]"), `group-chat:${WAITING.id}`);
  assert.equal(document.querySelectorAll("[data-tabs] li").length, 1, "one tab per room");
});
