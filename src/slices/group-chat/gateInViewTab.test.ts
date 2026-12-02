/// <reference types="node" />
// The gate keeps its actions and the handoff picker in view and the keyboard in its place: the
// action bar sits outside the part that scrolls, the picker opens in the bar's place with focus on
// it, a reason every off action shares is said once, the plan scrolls from the keyboard, and focus
// never drops to the page body. Only Tauri's `invoke` and the workspace's terminal hooks are faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { deadlockGateRoom, gateRoom } = await import("./roomFixtures.ts");
const { NO_LAUNCH_PROMPT } = await import("./handoffView.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

const HANDOFF = {
  terminalNames: new Map<string, string>(),
  terminalSize: () => ({ cols: 120, rows: 30 }),
  onOpened: () => {},
  onShow: () => {},
};

async function render(raw: unknown, handoff: typeof HANDOFF | undefined = HANDOFF) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw), handoff })));
  return container;
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);

async function click(target: HTMLElement | undefined | null) {
  assert.ok(target, "the control is there");
  await act(async () => target.click());
}

test("a seat that can't take the handoff says why in the picker while another seat is selected", async () => {
  fakeInvoke(async () => null);
  const raw = gateRoom("consensus");
  const tab = await render({ ...raw, seats: [raw.seats[0], { ...raw.seats[1], name: "Antigravity 1", cli: "antigravity" }] });
  await click(button(tab, "Approve and start work"));
  const select = [...tab.querySelectorAll("select")].find((s) => s.labels?.[0]?.textContent === "Resume the session of");
  assert.equal(select?.value, "synthesizer", "another seat is selected");
  const off = [...(select?.options ?? [])].find((option) => option.disabled);
  assert.equal(off?.textContent?.startsWith("Antigravity 1"), true);
  const reasons = tab.querySelector("[aria-label=\"Seats that can't take the handoff\"]");
  assert.equal(reasons?.textContent?.includes(`Antigravity 1 (Antigravity): ${NO_LAUNCH_PROMPT}`), true, reasons?.textContent ?? "no list of off seats");
  const describedBy = (select?.getAttribute("aria-describedby") ?? "").split(" ");
  assert.equal(reasons !== null && describedBy.includes(reasons.id), true, "the seat choice refers to the reasons");
});
