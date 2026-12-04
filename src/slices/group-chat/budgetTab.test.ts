/// <reference types="node" />
// The spend readout and the budget control on a room's stage tab: the spend meter's editor shows the
// spend against the budget and sends the budget the operator sets or clears, and the budget pause's
// band offers the ways on.
// Only Tauri's `invoke` is faked.
import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom, gateRoom, ROOM_ID } = await import("./roomFixtures.ts");

const spend = (costUsd: number | null) => ({ inputTokens: 100, outputTokens: 20, costUsd });

function room(over: Record<string, unknown> = {}) {
  const raw = rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "running"]]);
  return {
    ...raw,
    seats: [
      { ...raw.seats[0], spend: spend(2.5) },
      { ...raw.seats[1], cli: "codex", name: "Codex", spend: spend(null) },
    ],
    synthesizer: { ...raw.synthesizer, spend: spend(0) },
    budgetUsd: 10,
    ...over,
  };
}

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

function recordCommands() {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return room();
  });
  return calls;
}

async function click(target: HTMLElement | undefined) {
  assert.ok(target, "the button is there");
  await act(async () => target.click());
}

/** Opens the spend meter's budget editor. */
async function openMeter(container: HTMLElement) {
  await click(container.querySelector<HTMLButtonElement>("button[data-bar-part=meter]") ?? undefined);
}

function budgetField(container: HTMLElement): HTMLInputElement {
  const field = [...container.querySelectorAll("input")].find((input) => input.labels?.[0]?.textContent === "Room budget in dollars");
  assert.ok(field, "the budget field has a programmatic label");
  return field;
}

test("the tab reads out the spend against the budget and the unpriced seats' tokens", async () => {
  recordCommands();
  const tab = await render(room());
  await openMeter(tab);
  const text = tab.textContent ?? "";
  assert.ok(text.includes("Spend: $2.50 of the $10.00 budget (25%) · 360 tokens"), text);
  assert.ok(text.includes("Unpriced, not counted against the budget: Codex · 120 tokens"), text);
});

test("the operator sets the budget, or clears it to No budget", async () => {
  const calls = recordCommands();
  const tab = await render(room());
  await openMeter(tab);
  await act(async () => typeInto(budgetField(tab), "15.50"));
  await click(button(tab, "Set budget"));
  await openMeter(tab);
  await click(button(tab, "Clear budget"));
  assert.deepEqual(calls, [
    ["group_chat_set_budget", { roomId: ROOM_ID, budget: 15.5 }],
    ["group_chat_set_budget", { roomId: ROOM_ID, budget: null }],
  ]);
});

test("a budget that isn't dollars is refused in the tab and not sent", async () => {
  const calls = recordCommands();
  const tab = await render(room());
  await openMeter(tab);
  await act(async () => typeInto(budgetField(tab), "lots"));
  await click(button(tab, "Set budget"));
  assert.deepEqual(calls, []);
  assert.ok(tab.querySelector("[role=alert]")?.textContent?.includes("Write the budget in dollars"));
});

test("the budget pause's band offers Raise the budget by 50%, naming the new amount, and Go to the gate now, and no plain Resume", async () => {
  const calls = recordCommands();
  const tab = await render(room({ status: "paused", pauseReason: "budget" }));
  assert.ok(tab.textContent?.includes("Paused: budget reached"));
  assert.equal(button(tab, "Resume") === undefined, true);
  await click(button(tab, "Raise the budget by 50%, to $15.00"));
  await click(button(tab, "Go to the gate now"));
  assert.deepEqual(calls, [
    ["group_chat_raise_budget", { roomId: ROOM_ID }],
    ["group_chat_go_to_gate_now", { roomId: ROOM_ID }],
  ]);
});

test("a room that is over keeps its meter and offers no budget control", async () => {
  recordCommands();
  const tab = await render(gateRoom("consensus", "discarded"));
  assert.ok(tab.querySelector("[data-bar-part=meter]")?.textContent?.includes("$0.00 of $10.00"));
  assert.equal(tab.querySelector("button[data-bar-part=meter]") === null, true);
  assert.equal(button(tab, "Set budget") === undefined, true);
  assert.equal(button(tab, "Raise the budget by 50%, to $15.00") === undefined, true);
});
