/// <reference types="node" />
// Where the New Group chat dialog opens from beyond the palette: the Agents panel, and a room's
// record, whose New Group chat from this record fills the dialog in. Only Tauri's `invoke` is faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { AgentsPanel } = await import("../agents/AgentsPanel.tsx");
const { NewGroupChatDialog } = await import("./NewGroupChatDialog.tsx");
const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { OPENING, PROBLEM, rawRoom } = await import("./roomFixtures.ts");
const { parseRoom } = await import("./roomTypes.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

async function render(element: ReturnType<typeof createElement>) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(element));
}

const button = (title: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === title);
const noop = () => {};

/** A room that ended, as its record: three seats, two with a perspective, and limits set apart from the defaults. */
function record(status: string) {
  return parseRoom({
    ...rawRoom(OPENING, []),
    status,
    setup: { problem: PROBLEM, roundCap: 2, turnTimeoutMinutes: 20 },
    budgetUsd: 15,
    seats: [
      { id: "seat-1", name: "Security", cli: "claude", sessionId: "s1", perspective: "Security", flags: [] },
      { id: "seat-2", name: "Testing", cli: "codex", sessionId: "s2", perspective: "Testing", flags: ["-m", "o3"] },
      { id: "seat-3", name: "Claude", cli: "claude", sessionId: "s3", perspective: null, flags: [] },
    ],
  });
}

test("the Agents panel opens the New Group chat dialog", async () => {
  fakeInvoke(async () => []);
  const opened: string[] = [];
  await render(
    createElement(AgentsPanel, {
      isOpen: false,
      project: "E:/Projects/alpha",
      terminals: [],
      messages: [],
      waiting: [],
      selectedTerminalId: null,
      sessionHistoryRequest: null,
      onSelectTerminal: noop,
      onOpenWaiting: noop,
      onOpenReply: noop,
      savedSwarms: [],
      onLaunchSwarm: noop,
      onOpenSwarmBuilder: noop,
      onNewGroupChat: () => opened.push("dialog"),
      onResumeSession: noop,
    }),
  );
  await act(async () => button("New Group chat")!.click());
  assert.deepEqual(opened, ["dialog"]);
});

test("a record's tab offers New Group chat from this record, and a live room's doesn't", async () => {
  const asked: string[] = [];
  await render(createElement(GroupChatTab, { room: record("stopped"), onNewFrom: (room) => asked.push(room.id) }));
  await act(async () => button("New Group chat from this record")!.click());
  assert.deepEqual(asked, [record("stopped").id]);
  await act(async () => mounted!.root.render(createElement(GroupChatTab, { room: record("running"), onNewFrom: noop })));
  assert.equal(button("New Group chat from this record") === undefined, true);
});

test("New Group chat from this record fills in the problem, the seats, their perspectives and the limits", async () => {
  fakeInvoke(async () => [
    { id: "claude", installed: true },
    { id: "codex", installed: true },
  ]);
  await render(createElement(NewGroupChatDialog, { isOpen: true, folder: "E:/Projects/alpha", from: record("stopped"), onClose: noop, onStarted: noop }));
  const value = (name: string) => (document.querySelector(`[role=dialog] [aria-label="${name}"]`) as HTMLInputElement | null)?.value;
  const labelled = (name: string) => {
    const label = [...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent === name) as HTMLLabelElement;
    return (document.getElementById(label.htmlFor) as HTMLInputElement).value;
  };
  assert.equal(labelled("Problem"), PROBLEM);
  assert.deepEqual(
    [1, 2, 3].map((n) => [value(`Perspective for seat ${n}`), value(`CLI for seat ${n}`)]),
    [
      ["Security", "team"],
      ["Testing", "codex"],
      ["", "team"],
    ],
  );
  assert.equal(value("Flags for seat 2"), "-m o3");
  assert.equal(labelled("Team CLI"), "claude");
  assert.deepEqual([labelled("Round cap (1 to 5)"), labelled("Turn timeout, minutes (2 to 30)"), labelled("Room budget, $ (empty for No budget)")], ["2", "20", "15"]);
});

test("each opening from a record fills the dialog in again, and a new team's form is kept between openings", async () => {
  fakeInvoke(async () => [{ id: "claude", installed: true }]);
  const problem = () => {
    const label = [...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent === "Problem") as HTMLLabelElement;
    return document.getElementById(label.htmlFor) as HTMLTextAreaElement;
  };
  const type = async (value: string) => {
    const field = problem();
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const draw = (isOpen: boolean, from: ReturnType<typeof record> | null) =>
    act(async () => mounted!.root.render(createElement(NewGroupChatDialog, { isOpen, folder: "E:/Projects/alpha", from, onClose: noop, onStarted: noop })));

  await render(createElement(NewGroupChatDialog, { isOpen: true, folder: "E:/Projects/alpha", from: record("stopped"), onClose: noop, onStarted: noop }));
  await type("Something else");
  assert.equal(problem().value, "Something else");
  // Closed and opened from the same record again, the form is the record's, not what was left in it
  await draw(false, record("stopped"));
  await draw(true, record("stopped"));
  assert.equal(problem().value, PROBLEM);

  // A new team's form keeps what was typed when the dialog is closed and opened again
  await draw(false, null);
  await draw(true, null);
  assert.equal(problem().value, "");
  await type("A new problem");
  await draw(false, null);
  await draw(true, null);
  assert.equal(problem().value, "A new problem");
});
