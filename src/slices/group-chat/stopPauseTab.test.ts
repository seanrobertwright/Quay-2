/// <reference types="node" />
// The stage tab after the live checks of pause, stop and the phase cards: it tells the truth about
// a stopped or paused room, keeps focus on a control and its scroll position, and lays its tiles
// out cleanly. Only Tauri's `invoke` and the browser's ResizeObserver are faked; happy-dom lays
// nothing out, so a layout criterion is checked through the classes that make it.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom, gateRoom, replyEntry } = await import("./roomFixtures.ts");

type TabProps = Parameters<typeof GroupChatTab>[0];

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

async function render(props: TabProps) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, props)));
  return container;
}

const rerender = (props: TabProps) => act(async () => mounted!.root.render(createElement(GroupChatTab, props)));
const buttonNamed = (scope: ParentNode, name: string) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name);
const cardButton = (title: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("[data-card] > h3 > button")].find((b) => b.querySelector("[data-card-title]")?.textContent === title)!;
const occurrences = (text: string, part: string) => text.split(part).length - 1;

const RUNNING = () => rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "running"]]);
const PAUSED = () => ({ ...RUNNING(), status: "paused", pauseReason: "operator" });

test("a paused room's card whose turns have all answered says Paused, not Running", async () => {
  const raw = { ...rawRoom([...OPENING, replyEntry("seat-1", "One."), replyEntry("seat-2", "Two.")], [["seat-1", "answered"], ["seat-2", "answered"]]), status: "paused", pauseReason: "operator" };
  await render({ room: parseRoom(raw) });
  const header = cardButton("Proposals").textContent ?? "";
  assert.equal(header.includes("Running"), false, header);
  assert.equal(header.includes("Paused"), true, header);
});

test("a folded Review card's text holds its tally once and its result once", async () => {
  await render({ room: parseRoom(gateRoom("consensus")) });
  // At the gate, the Transcript switch brings the stream back in the gate's place
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Transcript")!.click());
  const header = cardButton("Round 1 · Review");
  assert.equal(header.getAttribute("aria-expanded"), "false");
  const text = header.textContent ?? "";
  assert.equal(occurrences(text, "2 agree · 0 object · 0 sat out"), 1, text);
  assert.equal(occurrences(text, "Consensus"), 1, text);
});

test("a stopped room's tab shows no turns line and its killed turns say Stopped", async () => {
  const container = await render({ room: parseRoom({ ...RUNNING(), status: "stopped", turns: [{ seatId: "seat-1", state: "stopped", verdict: null }, { seatId: "seat-2", state: "stopped", verdict: null }] }) });
  const text = container.textContent ?? "";
  assert.equal(text.includes("turns working"), false, text);
  await act(async () => cardButton("Proposals").click());
  assert.equal(occurrences(cardButton("Proposals").closest("[data-card]")?.textContent ?? "", "Stopped"), 2);
});

test("a tile's preview is clamped to three lines, and an opened tile's reply packs the grid so the next tile keeps its row", async () => {
  const text = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}.`).join("\n");
  await render({ room: parseRoom(rawRoom([...OPENING, replyEntry("seat-1", text), replyEntry("seat-2", "Two.")], [["seat-1", "answered"], ["seat-2", "answered"]])) });
  const tiles = [...document.querySelectorAll<HTMLButtonElement>("[data-tile]")];
  const preview = tiles[0].querySelector("[data-preview]")!;
  assert.equal(preview.textContent, "Line 1.\nLine 2.\nLine 3.");
  // A display utility beside line-clamp-3 would undo the clamp
  assert.deepEqual([...preview.classList].filter((c) => /^(block|inline|flex|grid|line-clamp-\d)$/.test(c)), ["line-clamp-3"]);
  await act(async () => tiles[0].click());
  const list = tiles[0].closest("ul")!;
  assert.equal(list.classList.contains("grid-flow-row-dense"), true, "the second tile fills the first row beside the first");
  const reply = document.getElementById(tiles[0].getAttribute("aria-controls")!)!;
  assert.equal(reply.classList.contains("col-span-full"), true, "the reply takes the card's full width");
});

test("the Stop confirmation keeps its two buttons together on one line", async () => {
  fakeInvoke(async () => RUNNING());
  const container = await render({ room: parseRoom(RUNNING()) });
  await act(async () => buttonNamed(container, "Stop")!.click());
  const stopRoom = buttonNamed(container, "Stop room")!;
  const cancel = buttonNamed(container, "Cancel")!;
  const pair = stopRoom.parentElement!;
  assert.equal(pair === cancel.parentElement, true);
  assert.equal(pair.classList.contains("whitespace-nowrap") && pair.classList.contains("shrink-0"), true, pair.className);
});

test("focus stays on a control after Pause, Resume, Stop and Stop room, and on the box after Send", async () => {
  let reply: unknown = PAUSED();
  fakeInvoke(async () => reply);
  const container = await render({ room: parseRoom(RUNNING()) });
  const notBody = (step: string) => assert.equal(document.activeElement !== document.body && document.activeElement !== null, true, `focus dropped to the body after ${step}`);

  buttonNamed(container, "Pause")!.focus();
  await act(async () => buttonNamed(container, "Pause")!.click());
  await rerender({ room: parseRoom(PAUSED()) });
  notBody("Pause");
  assert.equal(document.activeElement?.textContent, "Resume");

  reply = RUNNING();
  await act(async () => (document.activeElement as HTMLButtonElement).click());
  await rerender({ room: parseRoom(RUNNING()) });
  notBody("Resume");
  assert.equal(document.activeElement?.textContent, "Pause");

  buttonNamed(container, "Stop")!.focus();
  await act(async () => buttonNamed(container, "Stop")!.click());
  notBody("Stop");
  assert.equal(document.activeElement?.textContent, "Stop room");

  reply = { ...RUNNING(), stopping: true };
  await act(async () => (document.activeElement as HTMLButtonElement).click());
  await rerender({ room: parseRoom({ ...RUNNING(), stopping: true }) });
  notBody("Stop room");
  assert.equal(document.activeElement?.getAttribute("role"), "status", "focus goes to the room's status, which says it is stopping");
});

test("after Send the interject box has focus", async () => {
  fakeInvoke(async () => RUNNING());
  const container = await render({ room: parseRoom(RUNNING()) });
  const box = container.querySelector("textarea")!;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!;
  box.focus();
  setter.call(box, "Look at the cache.");
  box.dispatchEvent(new Event("input", { bubbles: true }));
  const send = buttonNamed(container, "Send")!;
  send.focus();
  await act(async () => send.click());
  assert.equal(document.activeElement === box, true, `focus is on ${document.activeElement?.tagName}`);
});

test("switching to another folder and back restores the stream's scroll position", async () => {
  // happy-dom lays nothing out: a fake ResizeObserver and a stand-in height model a tab hidden and shown again
  const observers: (() => void)[] = [];
  const globals = globalThis as unknown as { ResizeObserver?: unknown; HTMLElement: typeof HTMLElement };
  const before = globals.ResizeObserver;
  globals.ResizeObserver = class {
    callback: () => void;
    constructor(callback: () => void) {
      this.callback = callback;
    }
    observe() {
      observers.push(this.callback);
    }
    disconnect() {
      observers.splice(observers.indexOf(this.callback), 1);
    }
  };
  let height = 400;
  const ownHeight = Object.getOwnPropertyDescriptor(globals.HTMLElement.prototype, "clientHeight");
  Object.defineProperty(globals.HTMLElement.prototype, "clientHeight", { configurable: true, get: () => height });
  try {
    const views = new Map();
    const container = await render({ room: parseRoom(RUNNING()), views });
    // The stream scrolls in the first column of the tab, beside the roster rail
    const scroller = container.firstElementChild?.firstElementChild as HTMLElement;
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event("scroll"));

    // Another folder is selected: the tab goes, and comes back hidden, which a browser can't scroll
    act(() => mounted?.root.unmount());
    mounted = null;
    height = 0;
    const again = await render({ room: parseRoom(RUNNING()), views });
    const shownAgain = again.firstElementChild?.firstElementChild as HTMLElement;
    shownAgain.scrollTop = 0;
    // Its tab is picked: the panel is shown
    height = 400;
    act(() => observers.forEach((observe) => observe()));
    assert.equal(shownAgain.scrollTop, 300);
  } finally {
    if (ownHeight) Object.defineProperty(globals.HTMLElement.prototype, "clientHeight", ownHeight);
    else delete (globals.HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
    globals.ResizeObserver = before;
  }
});
