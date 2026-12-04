/// <reference types="node" />
// The gate's plan editor and where focus goes at the gate, on the stage tab: Reservations is shown
// as Quay's text outside the editor and put back, word for word, after every edit the tab saves;
// focus goes into the editor, back to the control that opened it, and to the room's status line
// once an action takes the room on. Only Tauri's `invoke` is faked.
import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { gateRoom, ROOM_ID } = await import("./roomFixtures.ts");

/** The gate plan of `gateRoom` up to its Reservations section, and the section Quay wrote. */
const EDITABLE = "## Problem\n\nWhy is the build slow?\n\n## Agreed approach\n\nCache the index.\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk";
const QUAYS = "## Reservations\n\nnone";
const WRITES_IT = "Quay writes this section from the seats' own reasons.";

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

function recordCommands() {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return gateRoom("consensus");
  });
  return calls;
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);
const editor = (container: HTMLElement) => [...container.querySelectorAll("textarea")].find((area) => area.labels?.[0]?.textContent === "Edit the plan in Markdown");
const reservations = (container: HTMLElement) => container.querySelector("[aria-label='Reservations, written by Quay']");
const statusLine = (container: HTMLElement) => container.querySelector("[data-bar-part=status]");

async function click(target: HTMLElement | undefined | null) {
  assert.ok(target, "the control is there");
  await act(async () => target.click());
}

test("the editor offers every section but Reservations, which shows under it as Quay's text", async () => {
  recordCommands();
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Edit"));
  assert.equal(editor(tab)?.value, EDITABLE, "Reservations is not in the editable plan");
  const section = reservations(tab);
  assert.ok(section, "Reservations shows outside the editor");
  assert.ok(section.textContent?.includes(WRITES_IT), section.textContent ?? "");
  assert.ok(section.textContent?.includes("none"));
  assert.equal(section.contains(editor(tab)!), false);
});

test("Send to Review and Approve as edited save the operator's sections word for word, with Quay's Reservations after them", async () => {
  for (const action of ["Send to Review", "Approve as edited"]) {
    const calls = recordCommands();
    const tab = await render(gateRoom("consensus"));
    await click(button(tab, "Edit"));
    const mine = EDITABLE.replace("Cache the index.", "Cache the index.\n\n  Mine, indented.");
    await act(async () => typeInto(editor(tab)!, mine));
    await click(button(tab, action));
    assert.deepEqual(calls[0], ["group_chat_save_plan_edit", { roomId: ROOM_ID, text: `${mine}\n\n${QUAYS}` }], action);
    assert.equal(calls[1]?.[0], action === "Send to Review" ? "group_chat_send_to_review" : "group_chat_approve_edit", action);
    act(() => mounted?.root.unmount());
    mounted?.container.remove();
    mounted = null;
  }
});

test("a saved edit whose Reservations differs from Quay's opens without an error, says the section will be written again, and saves Quay's", async () => {
  const calls = recordCommands();
  const tab = await render({ ...gateRoom("consensus"), planEdit: `${EDITABLE}\n\n## Reservations\n\nnone\n\nA line I typed.` });
  await click(button(tab, "Continue editing"));
  assert.equal(editor(tab)?.value, EDITABLE);
  assert.equal(tab.querySelector("[role=alert]") === null, true, "no error");
  const says = reservations(tab)?.textContent ?? "";
  assert.ok(says.includes("Your saved edit changed this section. It will be written again from the seats' reasons."), says);
  assert.equal(says.includes("A line I typed."), false, "the section shown is Quay's");

  await click(button(tab, "Send to Review"));
  assert.deepEqual(calls[0], ["group_chat_save_plan_edit", { roomId: ROOM_ID, text: `${EDITABLE}\n\n${QUAYS}` }]);
});

test("Edit and Continue editing put focus in the editor, and Cancel takes it back to the control that opened it", async () => {
  recordCommands();
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Edit"));
  assert.equal(document.activeElement === editor(tab), true, "after Edit, focus is in the editor");
  await click(button(tab, "Cancel"));
  assert.equal(document.activeElement === button(tab, "Edit"), true, "after Cancel, focus is on Edit");

  await act(async () => mounted!.root.render(createElement(GroupChatTab, { room: parseRoom({ ...gateRoom("consensus"), planEdit: "Half" }) })));
  await click(button(tab, "Continue editing"));
  assert.equal(document.activeElement === editor(tab), true, "after Continue editing, focus is in the editor");
  await click(button(tab, "Cancel"));
  assert.equal(document.activeElement === button(tab, "Continue editing"), true, "after Cancel, focus is on Continue editing");
});

test("an edit kept by Cancel moves focus from Edit to Continue editing when the room reports it", async () => {
  recordCommands();
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Edit"));
  await act(async () => typeInto(editor(tab)!, "Half"));
  await click(button(tab, "Cancel"));
  // The room manager reports the room with the edit kept, which swaps Edit for Continue editing
  await act(async () => mounted!.root.render(createElement(GroupChatTab, { room: parseRoom({ ...gateRoom("consensus"), planEdit: "Half" }) })));
  assert.equal(document.activeElement === button(tab, "Continue editing"), true, "focus follows the control that took Edit's place");
});

test("Send to Review and Start another round take focus to the room's status line", async () => {
  recordCommands();
  let tab = await render(gateRoom("consensus"));
  await click(button(tab, "Edit"));
  await click(button(tab, "Send to Review"));
  assert.equal(document.activeElement === statusLine(tab), true, "after Send to Review, focus is on the status line");
  act(() => mounted?.root.unmount());
  mounted?.container.remove();
  mounted = null;

  tab = await render(gateRoom("consensus"));
  await click(button(tab, "Another round"));
  const box = [...tab.querySelectorAll("textarea")].find((area) => area.labels?.[0]?.textContent === "What should change?")!;
  await act(async () => typeInto(box, "Mind the tests."));
  await click(button(tab, "Start another round"));
  assert.equal(document.activeElement === statusLine(tab), true, "after Start another round, focus is on the status line");
});
