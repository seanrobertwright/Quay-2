/// <reference types="node" />
// A stage tab keeps room for its stream and keeps keyboard focus in place: a pause band's Resume
// hands focus to the room's status line, the control bar has two rows with every control still
// reachable, and a long band scrolls inside itself. Only Tauri's `invoke`
// is faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom, replyEntry } = await import("./roomFixtures.ts");

const RUNNING = () => rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "queued"]]);
const PAUSED = (reason: string, over: Record<string, unknown> = {}) => ({ ...RUNNING(), status: "paused", pauseReason: reason, ...over });
const CHANGE = { phase: "proposals", round: 0, seatIds: ["seat-1", "seat-2"], files: ["src/lib.rs"], moreFiles: 0, error: null };
const TREE_CHANGED = () => ({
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

async function render(raw: unknown) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw) })));
  return container;
}

async function rerender(raw: unknown) {
  await act(async () => mounted?.root.render(createElement(GroupChatTab, { room: parseRoom(raw) })));
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);
const band = (container: HTMLElement) => container.querySelector("[data-pause-band]");
const statusLine = (container: HTMLElement) => container.querySelector("[data-control-bar] [role=status]");

for (const [name, paused, action] of [
  ["Too few seats answered", () => PAUSED("tooFewAnswers"), "Resume"],
  ["Tree change", TREE_CHANGED, "Resume the room"],
] as const) {
  test(`after a ${name} band's ${action}, focus is on the room's status line`, async () => {
    fakeInvoke(async () => RUNNING());
    const tab = await render(paused());
    const resume = band(tab)?.querySelector<HTMLButtonElement>("button") ?? null;
    assert.equal(resume?.textContent === action, true, `the band offers ${action}`);
    resume?.focus();
    await act(async () => resume?.click());
    // The room manager reports the room running again, and the band goes
    await rerender(RUNNING());
    assert.equal(band(tab) === null, true, "the band is gone");
    assert.equal(document.activeElement === statusLine(tab), true, "focus is on the status line");
  });
}

test("the control bar is built as two rows, the room's state on one that never wraps and its controls on the other (tabLayout.test.ts measures that it stays two rows tall)", async () => {
  fakeInvoke(async () => RUNNING());
  const tab = await render(RUNNING());
  const rows = [...(tab.querySelector("[data-control-bar]")?.children ?? [])];
  assert.equal(rows.length, 2, "the bar has two rows");
  // The controls' row wraps only to give Stop's confirmation a row of its own; tabLayout.test.ts
  // measures in a real browser that the bar stays two rows tall at every tab width
  assert.equal((rows[0]?.getAttribute("class") ?? "").includes("flex-nowrap"), true, "the room's state never wraps into another row");
  assert.equal(button(tab, "Pause") !== undefined && button(tab, "Stop") !== undefined, true, "every control is still there");
});

test("a band longer than a few lines scrolls inside itself, past a stated height, and the keyboard can scroll it", async () => {
  fakeInvoke(async () => RUNNING());
  const tab = await render(PAUSED("saveFailed", { saveError: "The disk is full. ".repeat(200) }));
  const says = band(tab)?.querySelector<HTMLElement>("[data-band-says]");
  const classes = says?.getAttribute("class") ?? "";
  assert.equal(/(^|\s)max-h-/.test(classes) && /(^|\s)overflow-y-auto(\s|$)/.test(classes), true, "the band's text has a stated height and scrolls past it");
  assert.equal(says?.tabIndex === 0 && (says?.getAttribute("aria-label") ?? "") !== "", true, "it takes focus and has a name");
});
