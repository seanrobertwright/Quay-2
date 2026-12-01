/// <reference types="node" />
// The gate's actions on the stage tab, as plain buttons until the gate's approved layout lands:
// the pick at a No-consensus gate, Edit with Send to Review, Another round, Save plan and Discard.
// Each is sent to the room manager, which alone changes the room. Only Tauri's `invoke` and the
// timer that saves the plan edit are faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { deadlockGateRoom, gateRoom, plan, ROOM_ID } = await import("./roomFixtures.ts");
const { BUDGET_REACHED, HANDOFF_LATER, PICK_FIRST } = await import("./gateView.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
  mock.timers.reset();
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
  assert.ok(mounted);
  const { root } = mounted;
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw) })));
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);

async function click(target: HTMLElement | undefined | null) {
  assert.ok(target, "the control is there");
  await act(async () => target.click());
}

function recordCommands(reply: (cmd: string) => unknown = () => gateRoom("consensus")) {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return reply(cmd);
  });
  return calls;
}

function field(container: HTMLElement, label: string): HTMLTextAreaElement {
  const found = [...container.querySelectorAll("textarea")].find((area) => area.labels?.[0]?.textContent === label);
  assert.ok(found, `the ${label} box has a programmatic label`);
  return found;
}

async function typeInto(area: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(area), "value")!.set!;
  await act(async () => {
    setter.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const picked = (raw: ReturnType<typeof deadlockGateRoom>, number: number) => ({
  ...raw,
  gate: { ...raw.gate, facts: { ...raw.gate.facts, plan: { kind: "option", number } } },
  chosenPlan: plan(`Option ${number}.`),
});

test("at a No-consensus gate the actions are off until the operator picks, and the pick is sent", async () => {
  const calls = recordCommands(() => picked(deadlockGateRoom(), 1));
  const tab = await render(deadlockGateRoom());
  for (const name of ["Edit", "Another round", "Save plan", "Discard"]) {
    assert.equal(button(tab, name)?.disabled, true, name);
  }
  assert.ok(tab.textContent?.includes(PICK_FIRST));
  const option = [...tab.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((r) => r.labels?.[0]?.textContent === "Option 1: Rebuild nightly");
  await click(option);
  assert.deepEqual(calls, [["group_chat_choose_plan", { roomId: ROOM_ID, choice: { kind: "option", number: 1 } }]]);

  await rerender(picked(deadlockGateRoom(), 1));
  assert.equal(button(tab, "Edit")?.disabled, false);
  assert.ok(tab.querySelector("[aria-label='Option 1, written into the leading draft']")?.textContent?.includes("Option 1."), "the plan shown is the pick");
});

test("Approve and start work is off with the reason, beside the other actions", async () => {
  recordCommands();
  const tab = await render(gateRoom("consensus"));
  assert.equal(button(tab, "Approve and start work")?.disabled, true);
  assert.ok(tab.textContent?.includes(HANDOFF_LATER));
  for (const name of ["Edit", "Another round", "Save plan", "Discard"]) assert.equal(button(tab, name)?.disabled, false, name);
});

test("Edit turns the plan into a Markdown editor whose edit is saved about a second after typing stops, and Send to Review sends it", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const calls = recordCommands();
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Edit"));
  const editor = field(tab, "Edit the plan in Markdown");
  assert.equal(editor.value, plan(), "the editor starts from the plan");
  await typeInto(editor, "## Problem\n\nMine");
  await act(async () => mock.timers.tick(500));
  await typeInto(editor, "## Problem\n\nMine, edited");
  await act(async () => mock.timers.tick(999));
  assert.deepEqual(calls, [], "nothing is saved while the operator types");
  await act(async () => mock.timers.tick(1));
  assert.deepEqual(calls, [["group_chat_save_plan_edit", { roomId: ROOM_ID, text: "## Problem\n\nMine, edited" }]]);

  assert.equal(button(tab, "Approve as edited")?.disabled, true);
  await typeInto(editor, "## Problem\n\nMine, last");
  await click(button(tab, "Send to Review"));
  assert.deepEqual(calls.slice(1), [
    ["group_chat_save_plan_edit", { roomId: ROOM_ID, text: "## Problem\n\nMine, last" }],
    ["group_chat_send_to_review", { roomId: ROOM_ID }],
  ], "the latest text is saved before it is sent");
  await act(async () => mock.timers.tick(2_000));
  assert.equal(calls.length, 3, "the pending save was not sent again");
});

test("an edit typed just before the tab closes is still saved", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const calls = recordCommands();
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Edit"));
  await typeInto(field(tab, "Edit the plan in Markdown"), "Half");
  act(() => mounted?.root.unmount());
  mounted?.container.remove();
  mounted = null;
  assert.deepEqual(calls, [["group_chat_save_plan_edit", { roomId: ROOM_ID, text: "Half" }]]);
});

test("reopening the gate with an unfinished edit offers Continue editing or Throw it away", async () => {
  const calls = recordCommands();
  const tab = await render({ ...gateRoom("consensus"), planEdit: "Half an edit" });
  assert.ok(tab.textContent?.includes("unfinished edit"));
  assert.equal(button(tab, "Edit"), undefined, "Continue editing takes the place of Edit");
  assert.ok(tab.querySelector("[aria-label='Gate plan']")?.textContent?.includes("Cache the index."), "the agreed plan is untouched");
  await click(button(tab, "Continue editing"));
  assert.equal(field(tab, "Edit the plan in Markdown").value, "Half an edit");

  await rerender({ ...gateRoom("consensus"), planEdit: "Half an edit" });
  await click(button(tab, "Stop editing"));
  await click(button(tab, "Throw it away"));
  assert.deepEqual(calls, [["group_chat_throw_away_plan_edit", { roomId: ROOM_ID }]]);
});

test("Another round asks what should change and sends the answer", async () => {
  const calls = recordCommands();
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Another round"));
  const box = field(tab, "What should change?");
  assert.equal(button(tab, "Start another round")?.disabled, true, "an empty answer can't be sent");
  await typeInto(box, "Mind the tests.");
  await click(button(tab, "Start another round"));
  assert.deepEqual(calls, [["group_chat_another_round", { roomId: ROOM_ID, text: "Mind the tests." }]]);
});

test("while the budget is reached, Another round and Send to Review are off with the reason", async () => {
  recordCommands();
  const raw = { ...gateRoom("consensus"), budgetUsd: 0.01 };
  raw.seats = raw.seats.map((seat) => ({ ...seat, spend: { inputTokens: 1, outputTokens: 1, costUsd: 0.01 } }));
  const tab = await render(raw);
  assert.equal(button(tab, "Another round")?.disabled, true);
  assert.ok(tab.textContent?.includes(BUDGET_REACHED));
  await click(button(tab, "Edit"));
  assert.equal(button(tab, "Send to Review")?.disabled, true);
});

test("Save plan asks first, then sends Save plan; cancelling asks nothing of the room manager", async () => {
  const calls = recordCommands((cmd) => (cmd === "group_chat_save_plan" ? { path: "E:/Projects/alpha/plan.md", room: { ...gateRoom("consensus"), status: "planSaved" } } : null));
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Save plan"));
  assert.ok(tab.querySelector("[aria-label='Confirm save plan']")?.textContent?.includes("ends as Plan saved"));
  await click(button(tab, "Cancel"));
  assert.deepEqual(calls, []);
  await click(button(tab, "Save plan"));
  await click(button(tab, "Save plan…"));
  assert.deepEqual(calls, [["group_chat_save_plan", { roomId: ROOM_ID }]]);
  assert.ok(tab.textContent?.includes("Saved E:/Projects/alpha/plan.md."), tab.textContent ?? "");
});

test("a refused action shows why", async () => {
  fakeInvoke(async () => {
    throw new Error("The room has reached its budget: raise or clear the budget first.");
  });
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Another round"));
  await typeInto(field(tab, "What should change?"), "More.");
  await click(button(tab, "Start another round"));
  assert.ok(tab.querySelector("[role=alert]")?.textContent?.includes("raise or clear the budget"));
});

test("a room whose plan was saved shows its plan and offers no action", async () => {
  recordCommands();
  const tab = await render({ ...gateRoom("consensus"), status: "planSaved" });
  assert.equal(button(tab, "Edit"), undefined);
  assert.equal(button(tab, "Discard"), undefined);
  assert.ok(tab.textContent?.includes("Plan saved"));
});
