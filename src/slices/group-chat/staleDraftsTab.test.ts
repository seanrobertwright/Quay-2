/// <reference types="node" />
// The handoff picker with work order drafts made for an earlier plan: beside Draft the work orders
// it says the drafts are out of date and that drafting replaces them. Only Tauri's `invoke` and the
// workspace's hooks are faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { gateRoom, plan } = await import("./roomFixtures.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

const DRAFT = { title: "Do it", objective: "o", allowedOutputPaths: ["a.txt"], dependsOn: [], author: "claude", budgetUsd: 5, maxCorrections: 3, submittedId: null };

/** A room at its gate on `plan()`, holding work order drafts made for `draftedFor`, or none. */
function atGate(draftedFor: string | null) {
  return {
    ...gateRoom("consensus"),
    chosenPlan: plan(),
    workOrders: draftedFor && { state: "ready", plan: draftedFor, tasks: ["Do it."], drafts: [DRAFT], fellBack: null },
  };
}

const handoff = {
  terminalNames: new Map<string, string>(),
  terminalSize: () => ({ cols: 120, rows: 30 }),
  onOpened: () => {},
  onShow: () => {},
  machina: {
    readiness: async () => ({ configExists: true, configApproved: true, configError: null }),
    onOpenFactoryConfig: () => {},
    onOpenWorkOrders: () => {},
  },
};

async function render(raw: unknown) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw), handoff })));
  return container;
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);
const machina = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((r) => r.labels?.[0]?.textContent?.startsWith("Submit as Machina work orders"));

async function click(target: HTMLElement | undefined | null) {
  assert.ok(target, "the control is there");
  await act(async () => target.click());
}

/** The tab with the picker open on the Machina target. */
async function pickMachina(raw: unknown) {
  fakeInvoke(async () => null);
  const tab = await render(raw);
  await click(button(tab, "Approve and start work"));
  await click(machina(tab));
  return tab;
}

const STALE = "The work order drafts in this room were made for an earlier plan, so they are out of date. Draft the work orders replaces them.";

test("drafts made for an earlier plan are named out of date beside Draft the work orders", async () => {
  const tab = await pickMachina(atGate(plan("An earlier approach.")));
  const draft = button(tab, "Draft the work orders");
  assert.ok(draft, "the picker offers to draft again");
  const describedBy = draft.getAttribute("aria-describedby");
  assert.ok(describedBy, "the button is described by the line");
  assert.equal(tab.querySelector(`[id="${describedBy}"]`)?.textContent, STALE);
});

test("a room with no drafts, or with drafts of this plan, has no such line", async () => {
  const none = await pickMachina(atGate(null));
  assert.equal(none.textContent?.includes("out of date"), false);
  act(() => mounted?.root.unmount());
  mounted?.container.remove();
  mounted = null;
  // Drafts of this plan open on their review list instead
  const current = await render(atGate(plan()));
  assert.equal(current.textContent?.includes("out of date"), false);
});
