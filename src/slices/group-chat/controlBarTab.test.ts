/// <reference types="node" />
// The control bar, the spend meter and the pause bands on a room's stage tab: the bar's parts in
// order, the meter's editor, Stop's confirmation in the bar, each band's actions, and the live
// region that announces a change of status or a pause. Only Tauri's `invoke` is faked.
import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, rawRoom, gateRoom, ROOM_ID } = await import("./roomFixtures.ts");

const RUNNING = () => rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "queued"]]);
const PAUSED = (reason: string, over: Record<string, unknown> = {}) => ({ ...RUNNING(), status: "paused", pauseReason: reason, ...over });

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

type Props = Record<string, unknown>;

async function render(raw: unknown, props: Props = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw), ...props })));
  return container;
}

async function rerender(raw: unknown, props: Props = {}) {
  await act(async () => mounted?.root.render(createElement(GroupChatTab, { room: parseRoom(raw), ...props })));
}

const buttons = (within: Element) => [...within.querySelectorAll("button")];
const button = (within: Element, name: string) => buttons(within).find((b) => b.textContent === name);
const bar = (container: HTMLElement) => container.querySelector("[data-control-bar]")!;
const band = (container: HTMLElement) => container.querySelector("[data-pause-band]");
/** What a screen reader reads of `element`: its text without the parts hidden from it. */
function spoken(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll("[aria-hidden=true]").forEach((hidden) => hidden.remove());
  return copy.textContent ?? "";
}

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

test("the control bar holds, left to right, the status, the chips, the round, the pool line, the meter, Export, Pause and Stop", async () => {
  recordCommands();
  const tab = await render(RUNNING());
  const parts = [...bar(tab).querySelectorAll("[data-bar-part]")].map((part) => part.getAttribute("data-bar-part"));
  assert.deepEqual(parts, ["status", "progress", "round", "pool", "meter", "export", "pause", "stop"]);
  const text = bar(tab).textContent ?? "";
  assert.ok(text.includes("Running"), text);
  assert.ok(text.includes("Round cap 3"), text);
  assert.ok(text.includes("1 turn working · 1 queued"), text);
  const chips = [...bar(tab).querySelectorAll("[data-bar-part=progress] li")].map(spoken);
  assert.deepEqual(chips, ["Opening, done", "Proposals, now", "Round 1, to come", "Round 2, to come", "Round 3, to come", "Gate, to come"]);
});

test("unused rounds are struck through once the room is at its gate", async () => {
  recordCommands();
  const tab = await render(gateRoom("consensus"));
  const struck = [...bar(tab).querySelectorAll("[data-bar-part=progress] li")].filter((li) => li.classList.contains("line-through")).map(spoken);
  assert.deepEqual(struck, ["Round 2, not run", "Round 3, not run"]);
});

test("while paused the pool line counts the turns finishing and held", async () => {
  recordCommands();
  const tab = await render(PAUSED("operator"));
  assert.ok(bar(tab).textContent?.includes("1 turn finishing · 1 held"));
});

test("the spend meter says its level in words and opens a small editor to set or clear the budget", async () => {
  const calls = recordCommands();
  const raw = RUNNING();
  const tab = await render({ ...raw, seats: [{ ...raw.seats[0], spend: { inputTokens: 1, outputTokens: 1, costUsd: 8.5 } }, raw.seats[1]] });
  const meter = bar(tab).querySelector<HTMLButtonElement>("[data-bar-part=meter]")!;
  assert.equal(meter.tagName, "BUTTON");
  assert.ok(meter.textContent?.includes("85% of the budget: nearing it"), meter.textContent ?? "");
  assert.equal(meter.getAttribute("aria-expanded"), "false");
  assert.equal(tab.querySelector("input") === null, true, "the editor is closed");

  await click(meter);
  assert.equal(meter.getAttribute("aria-expanded"), "true");
  const editor = document.getElementById(meter.getAttribute("aria-controls")!)!;
  const field = editor.querySelector("input")!;
  assert.equal(field.labels?.[0]?.textContent, "Room budget in dollars");
  assert.equal(document.activeElement === field, true, "the editor's field takes focus");
  await act(async () => typeInto(field, "20"));
  await click(button(editor, "Set budget"));
  assert.deepEqual(calls, [["group_chat_set_budget", { roomId: ROOM_ID, budget: 20 }]]);
  assert.equal(meter.getAttribute("aria-expanded"), "false", "the editor closes once the room has the budget");

  await click(meter);
  await click(button(document.getElementById(meter.getAttribute("aria-controls")!)!, "Clear budget"));
  assert.deepEqual(calls[1], ["group_chat_set_budget", { roomId: ROOM_ID, budget: null }]);
});

test("Escape closes the meter's editor and gives focus back to the meter", async () => {
  recordCommands();
  const tab = await render(RUNNING());
  const meter = bar(tab).querySelector<HTMLButtonElement>("[data-bar-part=meter]")!;
  await click(meter);
  const field = tab.querySelector("input")!;
  await act(async () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  assert.equal(meter.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement === meter, true);
});

test("a record's meter is a reading, not a control", async () => {
  recordCommands();
  const tab = await render(gateRoom("consensus", "discarded"));
  const meter = bar(tab).querySelector("[data-bar-part=meter]")!;
  assert.notEqual(meter.tagName, "BUTTON");
  assert.ok(meter.textContent?.includes("$0.00"));
});

test("Stop on a band asks in the bar itself, with focus on Stop room", async () => {
  const calls = recordCommands();
  const tab = await render(PAUSED("tooFewAnswers"));
  await click(button(band(tab)!, "Stop"));
  assert.deepEqual(calls, []);
  assert.ok(bar(tab).textContent?.includes("Running turns are killed and their partial replies thrown away."));
  assert.equal(document.activeElement?.textContent, "Stop room");
  await click(button(bar(tab), "Stop room"));
  assert.deepEqual(calls, [["group_chat_stop", { roomId: ROOM_ID }]]);
});

test("each band's actions send the room's commands", async () => {
  const cases: [unknown, string, string][] = [
    [PAUSED("operator"), "Resume", "group_chat_resume"],
    [PAUSED("tooFewAnswers"), "Resume", "group_chat_resume"],
    [PAUSED("synthesizerFailed"), "Resume", "group_chat_resume"],
    [PAUSED("interrupted"), "Resume", "group_chat_resume"],
    [PAUSED("saveFailed", { saveError: "The disk is full." }), "Resume", "group_chat_resume"],
    [PAUSED("budget"), "Raise the budget by 50%, to $15.00", "group_chat_raise_budget"],
    [PAUSED("budget"), "Go to the gate now", "group_chat_go_to_gate_now"],
  ];
  for (const [raw, name, command] of cases) {
    const calls = recordCommands();
    const tab = await render(raw);
    await click(button(band(tab)!, name));
    assert.deepEqual(calls, [[command, { roomId: ROOM_ID }]], name);
    act(() => mounted?.root.unmount());
    mounted?.container.remove();
    mounted = null;
  }
});

test("Folder not found: the band's Resume is off until the room manager finds the folder again", async () => {
  let found = false;
  const calls: string[] = [];
  fakeInvoke(async (cmd) => {
    calls.push(cmd);
    return cmd === "group_chat_folder_found" ? found : RUNNING();
  });
  const tab = await render(PAUSED("folderNotFound"));
  const resume = () => button(band(tab)!, "Resume");
  assert.equal(resume()?.getAttribute("aria-disabled"), "true");
  await click(resume());
  assert.ok(!calls.includes("group_chat_resume"), "an off Resume sends nothing");
  found = true;
  // The folder is looked for again when the operator comes back to Quay's window
  await act(async () => window.dispatchEvent(new Event("focus")));
  assert.equal(resume()?.getAttribute("aria-disabled"), "false");
  await click(resume());
  assert.ok(calls.includes("group_chat_resume"));
});

test("only a room paused by the operator has Resume in the bar; other pauses go on from their band", async () => {
  recordCommands();
  const operator = await render(PAUSED("operator"));
  assert.ok(button(bar(operator), "Resume"));
  await rerender(PAUSED("interrupted"));
  assert.equal(button(bar(operator), "Resume") === undefined, true);
  assert.equal(button(bar(operator), "Pause") === undefined, true);
  assert.ok(button(bar(operator), "Stop"));
});

test("an ended room's band has no pause actions, and a record's carries New Group chat from this record and Delete record", async () => {
  recordCommands();
  const opened: string[] = [];
  const tab = await render({ ...RUNNING(), status: "stopped" }, { onNewFrom: () => opened.push("new"), onDeleted: () => {} });
  const names = buttons(band(tab)!).map((b) => b.textContent);
  assert.deepEqual(names, ["New Group chat from this record", "Delete record"]);
  await click(button(band(tab)!, "New Group chat from this record"));
  assert.deepEqual(opened, ["new"]);
});

test("a change of status and a pause are announced through a live region", async () => {
  recordCommands();
  const tab = await render(RUNNING());
  const status = bar(tab).querySelector("[role=status]")!;
  assert.equal(status.textContent, "Running");
  await rerender(PAUSED("budget"));
  assert.equal(status.textContent, "Paused: budget reached");
  await rerender(PAUSED("treeChange"));
  assert.equal(status.textContent, "Paused: the working tree changed");
});

test("every control has a visible focus, every field a label, and every button a name", async () => {
  recordCommands();
  const tab = await render(PAUSED("budget"));
  await click(bar(tab).querySelector<HTMLButtonElement>("[data-bar-part=meter]")!);
  await click(button(bar(tab), "Export"));
  for (const control of tab.querySelectorAll<HTMLElement>("button, input, textarea")) {
    const name = control.getAttribute("aria-label") ?? control.textContent ?? "";
    assert.ok(control.className.includes("focus-visible:outline"), `${control.tagName} ${name} shows its focus`);
    if (control.tagName === "BUTTON") assert.ok(name.trim() !== "", "the button has a name");
    else assert.ok((control as HTMLInputElement).labels?.length, `${control.tagName} has a label`);
  }
});
