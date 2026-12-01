/// <reference types="node" />
// The operator's controls on a room's stage tab: Pause and Resume, Stop after a confirmation, and
// the interject box. The tab sends the room commands and draws what the room manager reports.
// Only Tauri's `invoke` is faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom, gateRoom, ROOM_ID } = await import("./roomFixtures.ts");

const RUNNING = () => rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "running"]]);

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

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);
const box = (container: HTMLElement) => container.querySelector("textarea");

/** Records each command the tab sends and answers it with `reply`. */
function recordCommands(reply: unknown = RUNNING()) {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return reply;
  });
  return calls;
}

async function click(target: HTMLElement | undefined) {
  assert.ok(target, "the button is there");
  await act(async () => target.click());
}

function typeInto(field: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!;
  setter.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

test("Pause sends the room's pause, and a paused room offers Resume", async () => {
  const calls = recordCommands();
  const running = await render(RUNNING());
  assert.equal(button(running, "Resume"), undefined);
  await click(button(running, "Pause"));
  assert.deepEqual(calls, [["group_chat_pause", { roomId: ROOM_ID }]]);

  act(() => mounted?.root.unmount());
  mounted = null;
  const paused = await render({ ...RUNNING(), status: "paused", pauseReason: "operator" });
  assert.ok(paused.textContent?.includes("Paused by you"));
  assert.equal(button(paused, "Pause"), undefined);
  await click(button(paused, "Resume"));
  assert.deepEqual(calls[calls.length - 1], ["group_chat_resume", { roomId: ROOM_ID }]);
});

test("Stop asks first, saying running turns are killed and their partial replies thrown away", async () => {
  const calls = recordCommands();
  const tab = await render(RUNNING());
  await click(button(tab, "Stop"));
  assert.deepEqual(calls, [], "nothing is sent before the operator confirms");
  assert.ok(tab.textContent?.includes("Running turns are killed and their partial replies thrown away."), tab.textContent ?? "");
  await click(button(tab, "Cancel"));
  assert.deepEqual(calls, []);

  await click(button(tab, "Stop"));
  await click(button(tab, "Stop room"));
  assert.deepEqual(calls, [["group_chat_stop", { roomId: ROOM_ID }]]);
});

test("at the gate there is no Pause or Stop, and the interject box is off", async () => {
  recordCommands();
  const tab = await render(gateRoom("consensus"));
  assert.equal(button(tab, "Pause"), undefined);
  assert.equal(button(tab, "Stop"), undefined);
  assert.equal(box(tab)?.disabled, true);
  assert.ok(tab.textContent?.includes("Off at the gate."));
});

test("a room that is over has its interject box off and names a process Stop left alive", async () => {
  recordCommands();
  const tab = await render({ ...RUNNING(), status: "stopped", strays: [{ seatId: "seat-1", pid: 4100 }] });
  assert.equal(box(tab)?.disabled, true);
  assert.equal(button(tab, "Stop"), undefined);
  assert.ok(tab.textContent?.includes("Claude 1's run, process id 4100, was still alive when the room stopped waiting for it after Stop."), tab.textContent ?? "");
});

test("an interjection is sent to the room, and the box empties once the room has it", async () => {
  const calls = recordCommands();
  const tab = await render(RUNNING());
  const field = box(tab)!;
  assert.equal(field.disabled, false);
  assert.ok(tab.textContent?.includes("Joins Round 1 · Synthesis, at the start of every prompt."));
  // The box has a programmatic label
  const label = field.labels?.[0]?.textContent ?? field.getAttribute("aria-label");
  assert.ok(label, "the box is labelled");
  assert.equal(button(tab, "Send")?.disabled, true, "nothing to send yet");

  await act(async () => typeInto(field, "Mind the tests."));
  await click(button(tab, "Send"));
  assert.deepEqual(calls, [["group_chat_interject", { roomId: ROOM_ID, text: "Mind the tests." }]]);
  assert.equal(box(tab)?.value, "");
});

test("a refused command shows why", async () => {
  fakeInvoke(async () => {
    throw new Error("Only a running room can be paused; this one is stopping.");
  });
  const tab = await render(RUNNING());
  await click(button(tab, "Pause"));
  assert.ok(tab.querySelector("[role=alert]")?.textContent?.includes("Only a running room can be paused"));
});
