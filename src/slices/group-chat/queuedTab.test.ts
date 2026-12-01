/// <reference types="node" />
// The Group chat stage tab while turns wait for a worker pool slot: a queued turn shows as queued,
// and a line says how many of the room's turns are working and how many are queued.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom } = await import("./roomFixtures.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

async function tabText(turns: [string, string][]): Promise<string> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(rawRoom(OPENING, turns)) })));
  return container.textContent ?? "";
}

test("a queued turn shows as queued, and the tab counts the turns working and queued", async () => {
  const text = await tabText([
    ["seat-1", "running"],
    ["seat-2", "queued"],
  ]);
  assert.ok(text.includes("1 turn working · 1 queued"), text);
  assert.ok(text.includes("Queued for a pool slot"), text);
});

test("with no turn working or queued the tab shows no count", async () => {
  const text = await tabText([
    ["seat-1", "answered"],
    ["seat-2", "failed"],
  ]);
  assert.ok(!text.includes("working ·"), text);
  assert.ok(!text.includes("Queued"), text);
});
