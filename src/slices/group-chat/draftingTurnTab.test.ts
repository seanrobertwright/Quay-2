/// <reference types="node" />
// The work order drafting turn in the control bar's pool line: while the Synthesizer drafts the
// work orders at the gate, the line counts that turn, working once the room manager reports its run
// got a pool slot and queued before. Only Tauri's `invoke` is faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { gateRoom } = await import("./roomFixtures.ts");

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

/** A room at its Consensus gate whose work orders are as `workOrders` says. */
function drafting(workOrders: Record<string, unknown>) {
  const room = gateRoom("consensus");
  return { ...room, workOrders: { state: "drafting", plan: room.gate.plan, tasks: ["Do it."], drafts: [], fellBack: null, ...workOrders } };
}

const barText = (container: HTMLElement) => container.querySelector("[data-control-bar]")?.textContent ?? "";

test("while the drafting turn runs, the pool line counts one turn working", async () => {
  fakeInvoke(async () => null);
  const tab = await render(drafting({ runningSinceMs: 1_764_460_900_000 }));
  const text = barText(tab);
  assert.ok(text.includes("1 turn working · 0 queued"), text);
  assert.equal(text.includes("No turns running"), false, text);
});

test("a drafting turn waiting for its pool slot counts as queued", async () => {
  fakeInvoke(async () => null);
  const tab = await render(drafting({ runningSinceMs: null }));
  assert.ok(barText(tab).includes("0 turns working · 1 queued"), barText(tab));
});

test("once the drafts are in, the pool line says no turns are running", async () => {
  fakeInvoke(async () => null);
  const tab = await render(drafting({ state: "ready", runningSinceMs: null }));
  assert.ok(barText(tab).includes("No turns running"), barText(tab));
});
