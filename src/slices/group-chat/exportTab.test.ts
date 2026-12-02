/// <reference types="node" />
// The tab's Export menu: Export plan and Export transcript, each sent to the room manager, which
// opens the save dialog. Only Tauri's `invoke` is faked, and in the tests that send a day, the
// time zone and the moment, an evening in New York whose UTC day is already the next one.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom, gateRoom, ROOM_ID } = await import("./roomFixtures.ts");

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

// 20:11 on 1 December in New York is 01:11 on 2 December in UTC.
const NEW_YORK_EVENING = Date.UTC(2026, 11, 2, 1, 11);

/** Puts the test in New York at `NEW_YORK_EVENING`, until it ends. */
function eveningInNewYork(t: TestContext) {
  const zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  t.mock.method(Date, "now", () => NEW_YORK_EVENING);
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);

async function click(target: HTMLElement | undefined) {
  assert.ok(target, "the button is there");
  await act(async () => target.click());
}

function recordCommands(reply: unknown) {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return reply;
  });
  return calls;
}

test("the Export menu opens and closes, and says so", async () => {
  recordCommands(null);
  const tab = await render(gateRoom("consensus"));
  const menu = button(tab, "Export");
  assert.equal(menu?.getAttribute("aria-expanded"), "false");
  assert.equal(button(tab, "Export plan"), undefined);
  await click(menu);
  assert.equal(menu?.getAttribute("aria-expanded"), "true");
  const controls = menu?.getAttribute("aria-controls");
  assert.ok(controls && tab.querySelector(`[id="${controls}"]`)?.textContent?.includes("Export transcript"));
  await click(menu);
  assert.equal(button(tab, "Export transcript"), undefined);
});

test("Export transcript sends the room's export with the operator's local day, and a saved file is named", async (t) => {
  eveningInNewYork(t);
  const calls = recordCommands({ path: "E:/Projects/alpha/notes.md", room: gateRoom("consensus") });
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Export"));
  await click(button(tab, "Export transcript"));
  assert.deepEqual(calls, [["group_chat_export", { roomId: ROOM_ID, kind: "transcript", localDay: "2026-12-01" }]]);
  assert.ok(tab.textContent?.includes("Saved E:/Projects/alpha/notes.md."), tab.textContent ?? "");
});

test("Export plan sends the plan's export with the operator's local day, and a cancelled dialog says nothing", async (t) => {
  eveningInNewYork(t);
  const calls = recordCommands(null);
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Export"));
  await click(button(tab, "Export plan"));
  assert.deepEqual(calls, [["group_chat_export", { roomId: ROOM_ID, kind: "plan", localDay: "2026-12-01" }]]);
  assert.equal(tab.textContent?.includes("Saved"), false);
  assert.equal(tab.querySelector("[role=alert]"), null);
});

test("with no draft yet, Export plan is off and says why", async () => {
  const calls = recordCommands(null);
  const tab = await render(rawRoom(OPENING, [["seat-1", "running"]]));
  await click(button(tab, "Export"));
  assert.equal(button(tab, "Export plan")?.disabled, true);
  assert.ok(tab.textContent?.includes("once the Synthesizer has written a draft"));
  assert.deepEqual(calls, []);
});

test("a refused export shows why", async () => {
  fakeInvoke(async () => {
    throw new Error("The file couldn't be written.");
  });
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Export"));
  await click(button(tab, "Export transcript"));
  assert.ok(tab.querySelector("[role=alert]")?.textContent?.includes("The file couldn't be written."));
});
