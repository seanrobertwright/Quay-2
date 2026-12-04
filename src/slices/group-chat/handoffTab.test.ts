/// <reference types="node" />
// Approve and start work on the stage tab: the handoff picker, Run in one terminal, and the
// read-only record a handed-off room becomes. The room manager alone changes the room and opens the
// terminal; only Tauri's `invoke` and the workspace's terminal hooks are faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { gateRoom, plan, ROOM_ID } = await import("./roomFixtures.ts");
const { MACHINA_CHECKING } = await import("./handoffView.ts");

const SESSION = "0b9d4a52-6a1e-4c1f-9d55-3f0b8d7e2a10";
const TERMINAL = {
  id: "term-7",
  name: "Handoff: Claude 1",
  project_path: "E:/Projects/alpha",
  run_kind: "claude",
  permission_mode: "skip",
  live_mode: "skip",
  claude_status: "starting",
  auto_approved_count: 0,
};

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

function atGate() {
  const raw = gateRoom("consensus");
  return { ...raw, synthesizer: { ...raw.synthesizer, sessionId: SESSION } };
}

function handedOff() {
  return {
    ...atGate(),
    status: "handedOff",
    handoff: {
      atMs: 9,
      target: { kind: "terminal", terminalId: "term-7", seatId: "synthesizer", sessionId: SESSION, resumed: true, transcriptPath: null },
    },
  };
}

function hooks(names: [string, string][] = []) {
  const opened: string[] = [];
  const shown: string[] = [];
  return {
    opened,
    shown,
    handoff: {
      terminalNames: new Map(names),
      terminalSize: () => ({ cols: 120, rows: 30 }),
      onOpened: (terminal: { id: string }) => opened.push(terminal.id),
      onShow: (id: string) => shown.push(id),
    },
  };
}

async function render(raw: unknown, handoff: ReturnType<typeof hooks>["handoff"]) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw), handoff })));
  return container;
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);
const radio = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((r) => r.labels?.[0]?.textContent?.startsWith(label));

async function click(target: HTMLElement | undefined | null) {
  assert.ok(target, "the control is there");
  await act(async () => target.click());
}

function seatSelect(container: HTMLElement): HTMLSelectElement {
  const found = [...container.querySelectorAll("select")].find((s) => s.labels?.[0]?.textContent === "Resume the session of");
  assert.ok(found, "the seat choice has a programmatic label");
  return found;
}

async function choose(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), "value")!.set!;
  await act(async () => {
    setter.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function recordCommands(reply: (cmd: string) => unknown) {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return reply(cmd);
  });
  return calls;
}

test("Approve and start work opens a picker: Run in one terminal is the default, Machina is off until checked, the Synthesizer and Interactive Approvals are chosen", async () => {
  recordCommands(() => atGate());
  const tab = await render(atGate(), hooks().handoff);
  assert.equal(radio(tab, "Run in one terminal") === undefined, true, "no picker before Approve");

  await click(button(tab, "Approve and start work"));

  assert.equal(radio(tab, "Run in one terminal")?.checked, true);
  const machina = radio(tab, "Submit as Machina work orders");
  assert.equal(machina?.disabled, true);
  assert.ok(tab.textContent?.includes(MACHINA_CHECKING), "off until the factory config is checked");
  assert.equal(seatSelect(tab).value, "synthesizer");
  assert.equal(radio(tab, "Interactive Approvals")?.checked, true);
  assert.equal(radio(tab, "Skip Permissions")?.checked, false);
});

test("Open terminal sends the seat and mode the operator chose, and Quay takes in the terminal it opened", async () => {
  const calls = recordCommands(() => ({ room: handedOff(), terminal: TERMINAL }));
  const { handoff, opened } = hooks();
  const tab = await render(atGate(), handoff);
  await click(button(tab, "Approve and start work"));
  await choose(seatSelect(tab), "seat-1");
  await click(radio(tab, "Skip Permissions"));

  await click(button(tab, "Open terminal"));

  assert.deepEqual(calls, [
    ["group_chat_hand_off_to_terminal", { roomId: ROOM_ID, choice: { seatId: "seat-1", permissionMode: "skip" }, cols: 120, rows: 30 }],
  ]);
  assert.deepEqual(opened, ["term-7"]);
});

test("a refused handoff shows why and opens nothing", async () => {
  fakeInvoke(async () => {
    throw "claude isn't installed.";
  });
  const { handoff, opened } = hooks();
  const tab = await render(atGate(), handoff);
  await click(button(tab, "Approve and start work"));
  await click(button(tab, "Open terminal"));
  assert.ok(tab.querySelector("[role=alert]")?.textContent?.includes("claude isn't installed."));
  assert.deepEqual(opened, []);
});

test("a terminal answer that doesn't parse shows why and opens nothing", async () => {
  recordCommands(() => ({ room: handedOff(), terminal: { ...TERMINAL, run_kind: "shell; rm" } }));
  const { handoff, opened } = hooks();
  const tab = await render(atGate(), handoff);
  await click(button(tab, "Approve and start work"));
  await click(button(tab, "Open terminal"));
  assert.ok(tab.querySelector("[role=alert]")?.textContent?.includes("didn't say which terminal it opened"));
  assert.deepEqual(opened, []);
});

test("Approve as edited approves the edit, then opens the picker", async () => {
  const calls = recordCommands(() => atGate());
  const tab = await render(atGate(), hooks().handoff);
  await click(button(tab, "Edit"));
  const editor = tab.querySelector("textarea");
  assert.ok(editor);
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), "value")!.set!;
  await act(async () => {
    // The editor offers every section but Reservations, which the tab puts back on saving
    setter.call(editor, plan("Mine.").replace("\n\n## Reservations\n\nnone", ""));
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await click(button(tab, "Approve as edited"));

  assert.deepEqual(calls, [
    ["group_chat_save_plan_edit", { roomId: ROOM_ID, text: plan("Mine.") }],
    ["group_chat_approve_edit", { roomId: ROOM_ID }],
  ]);
  assert.equal(radio(tab, "Run in one terminal")?.checked, true, "the picker opened");
});

test("a handed-off room is a read-only record whose Handed off to line focuses the terminal", async () => {
  recordCommands(() => handedOff());
  const { handoff, shown } = hooks([["term-7", "Handoff: Synthesizer"]]);
  const tab = await render(handedOff(), handoff);

  assert.equal(button(tab, "Approve and start work") === undefined, true, "no gate action on a record");
  assert.ok(tab.textContent?.includes("It resumed the Synthesizer's session from the deliberation."));
  await click(button(tab, "Handed off to Handoff: Synthesizer"));
  assert.deepEqual(shown, ["term-7"]);
});

test("a handed-off room whose terminal has closed says so and focuses nothing", async () => {
  recordCommands(() => handedOff());
  const tab = await render(handedOff(), hooks().handoff);
  assert.ok(tab.textContent?.includes("Handed off to a terminal that has since closed"));
  assert.equal(button(tab, "Handed off to a terminal that has since closed") === undefined, true);
});

/** The text of the elements that describe the seat choice. */
function seatDescription(container: HTMLElement): string {
  const ids = seatSelect(container).getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids.map((id) => container.ownerDocument.getElementById(id)?.textContent ?? "").join(" | ");
}

test("Under the seat choice, a note says the seat's CLI may first ask to trust the folder, which the operator answers in the terminal", async () => {
  const raw = atGate();
  const room = { ...raw, seats: raw.seats.map((seat) => (seat.id === "seat-2" ? { ...seat, name: "OpenCode 1", cli: "opencode" } : seat)) };
  recordCommands(() => room);
  const tab = await render(room, hooks().handoff);
  await click(button(tab, "Approve and start work"));

  const note = "Claude may first ask whether to trust the room's folder. Answer it in the terminal.";
  assert.ok(seatDescription(tab).includes(note), seatDescription(tab));

  // OpenCode asks no such question
  await choose(seatSelect(tab), "seat-2");
  assert.equal(seatDescription(tab).includes("trust"), false, seatDescription(tab));
});
