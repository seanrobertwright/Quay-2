/// <reference types="node" />
// A room's tab in the stage's tab strip: a record tab's accessible name starts with its visible label, and a
// room's tab selected when the operator left its folder is selected again on coming back, which the
// stage's front by folder does. The harness puts the tabs in the real tab strip with the stage's front,
// as App does. Only Tauri's `invoke` and its events
// are faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";

const { useGroupChatTabs } = await import("./useGroupChatTabs.tsx");
const { StageTabBar } = await import("../stage/StageTabBar.tsx");
const { useFrontByFolder, useStageFront } = await import("../stage/useFrontByFolder.ts");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom } = await import("./roomFixtures.ts");

const ALPHA = "E:/Projects/alpha";
const BETA = "E:/Projects/beta";
const ALPHA_ROOM = "0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e6f";
const BETA_ROOM = "0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e70";
const noop = () => {};

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

/** The tabs in the stage's tab strip, with a button that opens each of `rooms` as Start does. */
function Harness({ folder, rooms }: { folder: string; rooms: unknown[] }) {
  const [stageFront, setFront] = useStageFront();
  const front = stageFront.id;
  const tabs = useGroupChatTabs({ activeProject: folder, frontId: front, onFront: setFront });
  useFrontByFolder({ folder, front: stageFront, onFront: setFront, toolIds: tabs.tools.map((tool) => tool.id) });
  return createElement(
    Fragment,
    null,
    rooms.map((raw) => {
      const room = parseRoom(raw);
      return createElement("button", { key: room.id, type: "button", "data-open": room.id, onClick: () => tabs.open(room) }, "Open");
    }),
    createElement(StageTabBar, {
      terminals: [],
      currentTerminalId: "",
      layout: "single",
      zoomedFromLayout: null,
      onSelectTerminal: noop,
      onNewTerminal: noop,
      onUnsplit: noop,
      onSplitHorizontal: noop,
      onSplitVertical: noop,
      onSplitGrid: noop,
      onToggleZoom: noop,
      tools: tabs.tools,
      frontToolId: front,
      onSelectTool: (id: string) => {
        if (!tabs.select(id)) setFront(id);
      },
    }),
    createElement("button", { type: "button", "data-terminals": "", onClick: () => setFront(null) }, "Terminals"),
    createElement("p", { "data-front": "" }, front ?? "terminals"),
  );
}

async function render(folder: string, rooms: unknown[]) {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_rooms") return [];
    throw new Error(`unexpected ${cmd}`);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(Harness, { folder, rooms })));
  return { select: (to: string) => act(async () => root.render(createElement(Harness, { folder: to, rooms }))) };
}

const tabOf = (roomId: string) => document.querySelector<HTMLButtonElement>(`[data-stage-tool="group-chat:${roomId}"]`);
const front = () => document.querySelector("[data-front]")?.textContent;

async function open(roomId: string) {
  await act(async () => document.querySelector<HTMLButtonElement>(`[data-open="${roomId}"]`)?.click());
}

test("a record tab's accessible name starts with its visible label, status included, and names the room", async () => {
  await render(ALPHA, [{ ...rawRoom(OPENING, [], ALPHA, ALPHA_ROOM), status: "discarded" }]);
  await open(ALPHA_ROOM);
  const tab = tabOf(ALPHA_ROOM);
  assert.ok(tab, "the record's tab is in the strip");
  assert.equal(tab.textContent, "Group chat · Discarded");
  const name = tab.getAttribute("aria-label") ?? "";
  assert.ok(name.startsWith("Group chat · Discarded: "), name);
  assert.ok(name.length > "Group chat · Discarded: ".length, "the name carries the room's problem statement");
  assert.equal(tab.title, name);
});

test("a room's tab selected when its folder was left is selected again on coming back", async () => {
  const shell = await render(ALPHA, [rawRoom(OPENING, [["seat-1", "running"]], ALPHA, ALPHA_ROOM)]);
  await open(ALPHA_ROOM);
  assert.equal(tabOf(ALPHA_ROOM)?.getAttribute("aria-current"), "true");

  await shell.select(BETA);
  assert.equal(tabOf(ALPHA_ROOM), null, "the room's tab shows only in its folder");
  assert.equal(front(), "terminals");

  await shell.select(ALPHA);
  assert.equal(tabOf(ALPHA_ROOM)?.getAttribute("aria-current"), "true", "the room's tab comes back selected");
  assert.equal(front(), `group-chat:${ALPHA_ROOM}`);
});

test("a folder left with a terminal selected comes back to its terminal, and each folder keeps its own", async () => {
  const shell = await render(ALPHA, [rawRoom(OPENING, [["seat-1", "running"]], ALPHA, ALPHA_ROOM), rawRoom(OPENING, [["seat-1", "running"]], BETA, BETA_ROOM)]);
  await open(ALPHA_ROOM);
  await act(async () => document.querySelector<HTMLButtonElement>("[data-terminals]")?.click());
  assert.equal(front(), "terminals");

  await shell.select(BETA);
  await open(BETA_ROOM);
  assert.equal(front(), `group-chat:${BETA_ROOM}`);

  await shell.select(ALPHA);
  assert.equal(front(), "terminals", "alpha was left with its terminals in front");
  await shell.select(BETA);
  assert.equal(front(), `group-chat:${BETA_ROOM}`, "beta was left with its room's tab in front");
});
