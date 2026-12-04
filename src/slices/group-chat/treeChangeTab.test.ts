/// <reference types="node" />
// A room paused for a tree change, on its stage tab: what changed, and View the change, Resume the
// room and Stop. View the change opens Quay's existing view of the room folder's changes, through
// the opener the tab is handed. Only Tauri's `invoke` is faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom, replyEntry, ROOM_ID } = await import("./roomFixtures.ts");

const CHANGE = { phase: "proposals", round: 0, seatIds: ["seat-1", "seat-2"], files: ["src/lib.rs", "notes/plan.md"], moreFiles: 0, error: null };

const CHANGED = () => ({
  ...rawRoom(
    [...OPENING, replyEntry("seat-1", "A."), replyEntry("seat-2", "B."), { kind: "treeChange", atMs: 3, change: CHANGE }],
    [["seat-1", "answered"], ["seat-2", "answered"]],
  ),
  status: "paused",
  pauseReason: "treeChange",
  treeChange: CHANGE,
});

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

async function render(raw: unknown, onViewChange?: (folder: string) => void) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw), onViewChange })));
  return container;
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);

async function click(target: HTMLElement | undefined) {
  assert.ok(target, "the button is there");
  await act(async () => target.click());
}

test("the pause names the phase, its seats and the changed files, and offers View the change, Resume the room and Stop", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return CHANGED();
  });
  const viewed: string[] = [];
  const tab = await render(CHANGED(), (folder) => viewed.push(folder));
  const text = tab.textContent ?? "";
  assert.ok(text.includes("The working tree changed during Proposals, in which Claude 1 and Claude 2 took turns."), text);
  assert.ok(text.includes("src/lib.rs") && text.includes("notes/plan.md"), text);
  assert.ok(button(tab, "Stop"), "Stop is offered");
  assert.equal(button(tab, "Resume") === undefined, true, "Resume is named for the room");

  await click(button(tab, "View the change"));
  assert.equal(viewed.map(String).join(" | "), "E:/Projects/alpha", "View the change opens the room's folder");
  assert.deepEqual(calls, [], "viewing the change sends no room command");

  await click(button(tab, "Resume the room"));
  assert.deepEqual(calls, [["group_chat_resume", { roomId: ROOM_ID }]]);
});

test("a tree change also shows in the stream, between the cards", async () => {
  fakeInvoke(async () => CHANGED());
  const tab = await render(CHANGED());
  const notices = [...tab.querySelectorAll("[data-notice]")].map((n) => n.textContent);
  assert.deepEqual(notices, ["The working tree changed during Proposals: src/lib.rs, notes/plan.md. Deliberation is read-only, so the room paused."]);
});
