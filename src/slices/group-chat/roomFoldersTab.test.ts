/// <reference types="node" />
// Rooms and folders in the shell: a refused start offers the folder's live room, closing a tab only
// closes the view, and a room's tab shows only while its folder is selected. Only Tauri's `invoke`
// and its events are faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

const { NewGroupChatDialog } = await import("./NewGroupChatDialog.tsx");
const { useGroupChatTabs } = await import("./useGroupChatTabs.tsx");
const { OPENING, PROBLEM, rawRoom } = await import("./roomFixtures.ts");

const FOLDER = "E:/Projects/alpha";
const OTHER = "E:/Projects/beta";
const REFUSAL = `This folder already has a live Group chat: "${PROBLEM}". Open it instead, or end it first.`;
const RUNNING: [string, string][] = [
  ["seat-1", "running"],
  ["seat-2", "running"],
];

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

/** The dialog and the tabs, as App puts them together, with a close button on each tab and the tabs' notice. */
function Harness({ folder }: { folder: string }) {
  const [front, setFront] = useState<string | null>(null);
  const tabs = useGroupChatTabs({ activeProject: folder, frontId: front, onFront: setFront });
  return createElement(
    Fragment,
    null,
    createElement(NewGroupChatDialog, { isOpen: true, folder, onClose: () => {}, onStarted: tabs.open, onOpenRoom: tabs.open }),
    createElement(
      "ul",
      { "data-tabs": "" },
      tabs.tools.map((tool) =>
        createElement("li", { key: tool.id }, tool.label, createElement("button", { type: "button", onClick: () => tabs.close(tool.id) }, "Close tab")),
      ),
    ),
    createElement("p", { "data-notice": "" }, tabs.notice ?? ""),
  );
}

async function render(folder: string) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(Harness, { folder })));
}

async function select(folder: string) {
  await act(async () => mounted!.root.render(createElement(Harness, { folder })));
}

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const button = (title: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(title));

function typeInto(field: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!;
  setter.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The room commands among `sent`: all but the dialog's looks for the installed seat CLIs and the operator's presets. */
const roomCommands = (sent: string[]) => sent.filter((cmd) => cmd !== "group_chat_seat_clis" && cmd !== "group_chat_presets");

async function startRoom() {
  await act(async () => typeInto(document.querySelector("textarea")!, PROBLEM));
  await act(async () => button("Start Group chat")!.click());
}

test("a start the room manager refuses for the folder's live room offers to open that room", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    sent.push([cmd, args]);
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_presets") return [];
    if (cmd === "group_chat_start") throw REFUSAL;
    if (cmd === "group_chat_live_room") return rawRoom(OPENING, RUNNING, FOLDER);
    throw new Error(`unexpected ${cmd}`);
  });
  await render(FOLDER);
  await startRoom();

  assert.ok(text("[role=alert]").includes("already has a live Group chat"));
  assert.ok(sent.some(([cmd, args]) => cmd === "group_chat_live_room" && args.folder === FOLDER));
  assert.equal(text("[data-tabs]"), "", "no tab opens before the operator asks");
  await act(async () => button("Open the live Group chat")!.click());
  assert.equal(text("[data-tabs]"), "Group chatClose tab", "the live room's tab opens");
});

test("a start refused for another reason offers no room", async () => {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_presets") return [];
    if (cmd === "group_chat_start") throw "The folder E:/gone couldn't be found.";
    if (cmd === "group_chat_live_room") return null;
    throw new Error(`unexpected ${cmd}`);
  });
  await render(FOLDER);
  await startRoom();
  assert.ok(text("[role=alert]").includes("couldn't be found"));
  assert.equal(button("Open the live Group chat"), undefined);
});

test("closing a running room's tab only closes the view, shows the notice and asks nothing", async () => {
  const sent: string[] = [];
  fakeInvoke(async (cmd) => {
    sent.push(cmd);
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_start") return rawRoom(OPENING, RUNNING, FOLDER);
    throw new Error(`unexpected ${cmd}`);
  });
  await render(FOLDER);
  await startRoom();
  assert.equal(text("[data-tabs]"), "Group chatClose tab");

  await act(async () => button("Close tab")!.click());

  assert.equal(text("[data-tabs]"), "");
  assert.equal(text("[data-notice]"), "Still running. Reopen it from the Agents panel.");
  assert.equal(document.querySelector("[role=dialog] [role=alertdialog]"), null, "nothing is asked");
  assert.deepEqual(roomCommands(sent), ["group_chat_rooms", "group_chat_start"], "no room command is sent");
});

test("closing a paused room's tab shows no notice", async () => {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_start") return { ...rawRoom(OPENING, RUNNING, FOLDER), status: "paused", pauseReason: "operator" };
    throw new Error(`unexpected ${cmd}`);
  });
  await render(FOLDER);
  await startRoom();
  await act(async () => button("Close tab")!.click());
  assert.equal(text("[data-tabs]"), "");
  assert.equal(text("[data-notice]"), "");
});

test("switching projects hides a room's tab and sends nothing; switching back shows it again", async () => {
  const sent: string[] = [];
  fakeInvoke(async (cmd) => {
    sent.push(cmd);
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_start") return rawRoom(OPENING, RUNNING, FOLDER);
    throw new Error(`unexpected ${cmd}`);
  });
  await render(FOLDER);
  await startRoom();

  await select(OTHER);
  assert.equal(text("[data-tabs]"), "");
  assert.equal(text("[data-notice]"), "", "switching away is not closing");
  await select(FOLDER);
  assert.equal(text("[data-tabs]"), "Group chatClose tab");
  assert.deepEqual(roomCommands(sent), ["group_chat_rooms", "group_chat_start"], "no room command is sent");
});
