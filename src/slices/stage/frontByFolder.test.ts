/// <reference types="node" />
// The stage keeps, for each folder, the tab that was in front there: a surface's tab, a room's tab or
// the terminals. Coming back to a folder brings it in front again while it is still open there. The
// harness puts the surfaces' and the rooms' tabs in the real tab strip with the stage's front, as App
// does. Only Tauri's `invoke` and its events are faked.
import { emitEvent } from "../../test-support/dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SurfaceRecord } from "../surface/surfaceTypes.ts";
import { loadSurfaces, settle, startRust, unloadSurfaces } from "../surface/fixtures/fakeRust.ts";

const { acceptedReview, REVIEW, TERMINAL } = await import("../surface/fixtures/reviewFixtures.ts");
const { useSurfaceTabs } = await import("../surface/useSurfaceTabs.tsx");
const { useGroupChatTabs } = await import("../group-chat/useGroupChatTabs.tsx");
const { parseRoom } = await import("../group-chat/roomTypes.ts");
const { OPENING, rawRoom } = await import("../group-chat/roomFixtures.ts");
const { StageTabBar } = await import("./StageTabBar.tsx");
const { useFrontByFolder, useStageFront } = await import("./useFrontByFolder.ts");

const ALPHA = "E:/alpha";
const BETA = "E:/beta";
const ALPHA_ROOM = "0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e6f";
const BETA_TERMINAL = { ...TERMINAL, id: "t2", name: "docs", project_path: BETA };
const BUILDER = "praxis-builder";
const noop = () => {};

let list: SurfaceRecord[];
let mounted: { root: Root; container: HTMLElement } | null = null;
/** Every front the harness was drawn with, in order. */
let fronts: (string | null)[] = [];

beforeEach(() => {
  list = [];
  fronts = [];
  startRust({
    surface_list: () => list,
    surface_checks: () => [],
    surface_dismiss: () => undefined,
    group_chat_rooms: () => [],
  });
});
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
  window_ = null;
  unloadSurfaces();
});

/** What the rest of Quay's window does to the stage: select a folder, or pick a terminal in one, which brings the terminals in front. */
let window_: { select: (folder: string) => void; pickTerminalIn: (folder: string) => void } | null = null;

/** The stage's tab strip in `initial`, then the folder selected, with the surfaces' and the rooms' tabs, and a button that opens each of `rooms` as Start does. */
function Harness({ initial, rooms }: { initial: string; rooms: unknown[] }) {
  const [folder, setFolder] = useState(initial);
  const [stageFront, setFront] = useStageFront();
  const front = stageFront.id;
  window_ = {
    select: setFolder,
    pickTerminalIn: (to) => {
      setFront(null);
      setFolder(to);
    },
  };
  fronts.push(front);
  const surfaces = useSurfaceTabs({ terminals: [TERMINAL, BETA_TERMINAL], activeProject: folder, frontId: front, onFront: setFront, onSelectTerminal: noop });
  const roomTabs = useGroupChatTabs({ activeProject: folder, frontId: front, onFront: setFront });
  // A tab open in every folder, as the Praxis builder's is
  const tools = [{ id: BUILDER, label: "Praxis Builder", icon: null, content: null }, ...surfaces.tools, ...roomTabs.tools];
  useFrontByFolder({ folder, front: stageFront, onFront: setFront, toolIds: tools.map((tool) => tool.id) });
  return createElement(
    Fragment,
    null,
    rooms.map((raw) => {
      const room = parseRoom(raw);
      return createElement("button", { key: room.id, type: "button", "data-open": room.id, onClick: () => roomTabs.open(room) }, "Open");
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
      tools,
      frontToolId: front,
      onSelectTool: (id: string) => {
        if (!surfaces.select(id) && !roomTabs.select(id)) setFront(id);
      },
    }),
    createElement("button", { type: "button", "data-terminals": "", onClick: () => setFront(null) }, "Terminals"),
    createElement("p", { "data-front": "" }, front ?? "terminals"),
  );
}

/** The stage in `folder`, with `records` in Rust's list. */
async function render(folder: string, records: SurfaceRecord[], rooms: unknown[] = []) {
  list = structuredClone(records);
  loadSurfaces();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(Harness, { initial: folder, rooms })));
  await settle();
  const run = async (does: () => void) => {
    await act(async () => does());
    await settle();
  };
  return {
    select: (to: string) => run(() => window_?.select(to)),
    pickTerminalIn: (to: string) => run(() => window_?.pickTerminalIn(to)),
  };
}

const front = () => document.querySelector("[data-front]")?.textContent;
const tabNamed = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button[data-stage-tool]")].find((button) => button.textContent?.includes(label)) ?? null;
const click = async (button: HTMLButtonElement | null) => {
  assert.ok(button, "the control is there");
  await act(async () => button.click());
  await settle();
};
async function open(roomId: string) {
  await act(async () => document.querySelector<HTMLButtonElement>(`[data-open="${roomId}"]`)?.click());
  await settle();
}
const isFront = (button: HTMLButtonElement | null) => button?.getAttribute("aria-current") === "true";

test("a surface's tab in front when its folder was left is in front again on coming back", async () => {
  const shell = await render(ALPHA, [await acceptedReview("review_1")]);
  await click(tabNamed(REVIEW.title));
  assert.ok(isFront(tabNamed(REVIEW.title)));

  await shell.select(BETA);
  assert.equal(tabNamed(REVIEW.title), null, "the surface's tab shows only in its folder");
  assert.equal(front(), "terminals");

  await shell.select(ALPHA);
  assert.ok(isFront(tabNamed(REVIEW.title)), "the surface's tab comes back in front");
});

test("a surface's tab closed while its folder was not showing leaves the terminals in front on coming back", async () => {
  const record = await acceptedReview("review_1");
  const shell = await render(ALPHA, [record]);
  await click(tabNamed(REVIEW.title));

  await shell.select(BETA);
  await act(async () => emitEvent("surface-removed", { terminal_id: record.terminal_id, id: record.id }));
  await settle();

  const drawnBefore = fronts.length;
  await shell.select(ALPHA);
  assert.equal(tabNamed(REVIEW.title), null, "the surface's tab has gone");
  assert.equal(front(), "terminals");
  assert.ok(fronts.slice(drawnBefore).every((id) => id === null), "the gone tab is never brought in front");
});

test("a folder left with its terminals in front comes back to them, and each folder keeps its own front", async () => {
  const alphaRoom = rawRoom(OPENING, [["seat-1", "running"]], ALPHA, ALPHA_ROOM);
  const shell = await render(ALPHA, [await acceptedReview("review_1", { ...REVIEW, title: "Findings" }, "t2")], [alphaRoom]);
  await open(ALPHA_ROOM);
  await click(document.querySelector<HTMLButtonElement>("[data-terminals]"));
  assert.equal(front(), "terminals");

  await shell.select(BETA);
  await click(tabNamed("Findings"));
  assert.ok(isFront(tabNamed("Findings")));

  await shell.select(ALPHA);
  assert.equal(front(), "terminals", "alpha was left with its terminals in front");
  await shell.select(BETA);
  assert.ok(isFront(tabNamed("Findings")), "beta was left with its surface's tab in front");
  await shell.select(ALPHA);
  assert.equal(front(), "terminals");
});

test("a room's tab and a surface's tab in front in two folders each come back in their own", async () => {
  const alphaRoom = rawRoom(OPENING, [["seat-1", "running"]], ALPHA, ALPHA_ROOM);
  const shell = await render(ALPHA, [await acceptedReview("review_1"), await acceptedReview("review_1", { ...REVIEW, title: "Findings" }, "t2", 2)], [alphaRoom]);
  await open(ALPHA_ROOM);
  assert.equal(front(), `group-chat:${ALPHA_ROOM}`);

  await shell.select(BETA);
  await click(tabNamed("Findings"));

  await shell.select(ALPHA);
  assert.equal(front(), `group-chat:${ALPHA_ROOM}`, "alpha's room tab comes back in front");
  await shell.select(BETA);
  assert.ok(isFront(tabNamed("Findings")), "beta's surface tab comes back in front");
});

test("picking a terminal in another folder brings the terminals in front there, over the tab left in front there", async () => {
  const shell = await render(ALPHA, [await acceptedReview("review_1", { ...REVIEW, title: "Findings" }, "t2")]);
  await shell.select(BETA);
  await click(tabNamed("Findings"));
  await shell.select(ALPHA);
  assert.equal(front(), "terminals");

  await shell.pickTerminalIn(BETA);
  assert.equal(front(), "terminals", "the picked terminal shows");
  assert.equal(isFront(tabNamed("Findings")), false);
});

test("a tab open in every folder stays in front across a change of folder, as the Praxis builder's does", async () => {
  const shell = await render(ALPHA, [await acceptedReview("review_1", { ...REVIEW, title: "Findings" }, "t2")]);
  await shell.select(BETA);
  await click(tabNamed("Findings"));
  await shell.select(ALPHA);
  await click(tabNamed("Praxis Builder"));

  await shell.select(BETA);
  assert.equal(front(), BUILDER, "the builder stays in front");
  await shell.select(ALPHA);
  assert.equal(front(), BUILDER);
});
