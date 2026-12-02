/// <reference types="node" />
// After any pause band's Resume, keyboard focus is on the room's status line, whether the room goes
// on to Running or stays paused, and whichever reaches the tab first: the room manager's report of
// the room running again, which takes the band away, or its answer to Resume. Only Tauri's `invoke`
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
const PAUSED = (reason: string, over: Record<string, unknown> = {}) => () => ({ ...RUNNING(), status: "paused", pauseReason: reason, ...over });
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

/** Every band that has a Resume, by the name of its pause, with its paused room and its Resume's label. */
const BANDS: [string, () => unknown, string][] = [
  ["Paused by you", PAUSED("operator"), "Resume"],
  ["Tree change", TREE_CHANGED, "Resume the room"],
  ["Too few seats answered", PAUSED("tooFewAnswers"), "Resume"],
  ["Synthesizer failed", PAUSED("synthesizerFailed"), "Resume"],
  ["Interrupted", PAUSED("interrupted"), "Resume"],
  ["Save failed", PAUSED("saveFailed", { saveError: "The disk is full." }), "Resume"],
  ["Folder not found", PAUSED("folderNotFound"), "Resume"],
];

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

const band = (container: HTMLElement) => container.querySelector("[data-pause-band]");
const statusLine = (container: HTMLElement) => container.querySelector("[data-control-bar] [role=status]");
const bandButton = (container: HTMLElement, name: string) => [...(band(container)?.querySelectorAll("button") ?? [])].find((b) => b.textContent === name);

/** Fakes the room manager with its answer to Resume held until `answer` is called. */
function holdResume() {
  let answer: (room: unknown) => void = () => {};
  fakeInvoke((cmd) => {
    if (cmd === "group_chat_folder_found") return Promise.resolve(true);
    if (cmd === "group_chat_resume") return new Promise((done) => (answer = done));
    return Promise.reject(new Error(`no fake for ${cmd}`));
  });
  return (room: unknown) => answer(room);
}

for (const [name, paused, label] of BANDS) {
  test(`${name}: after the band's ${label}, with the room running before the room manager answers, focus is on the status line`, async () => {
    const answer = holdResume();
    const tab = await render(paused());
    const resume = bandButton(tab, label);
    assert.equal(resume !== undefined && resume.getAttribute("aria-disabled") === "false", true, `the band offers ${label}, on`);
    resume?.focus();
    await act(async () => resume?.click());
    // The room manager's report of the room running again reaches the tab first, and the band goes
    await rerender(RUNNING());
    assert.equal(band(tab) === null, true, "the band is gone");
    await act(async () => answer(RUNNING()));
    assert.equal(document.activeElement === statusLine(tab), true, "focus is on the status line");
  });

  test(`${name}: after the band's ${label}, with the room still paused, focus is on the status line`, async () => {
    const answer = holdResume();
    const tab = await render(paused());
    const resume = bandButton(tab, label);
    resume?.focus();
    await act(async () => resume?.click());
    await act(async () => answer(paused()));
    assert.equal(band(tab) !== null, true, "the band stays");
    assert.equal(document.activeElement === statusLine(tab), true, "focus is on the status line");
  });
}
