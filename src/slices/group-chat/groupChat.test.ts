/// <reference types="node" />
// New Group chat from the command palette: the dialog starts a room for the selected folder and
// opens its stage tab, which draws what the room manager reports. Only Tauri's `invoke` and its
// events are faked.
import { emitEvent, fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

const { CommandPalette } = await import("../command-palette/CommandPalette.tsx");
const { NewGroupChatDialog } = await import("./NewGroupChatDialog.tsx");
const { useGroupChatTabs } = await import("./useGroupChatTabs.tsx");

const FOLDER = "E:/Projects/alpha";
const ROOM_ID = "0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e6f";
const PROMPT = "You are a participant in a Group chat.\n\nThe problem:\n\nWhy is the build slow?";

function room(transcript: unknown[], turns: [string, string][], folder = FOLDER, id = ROOM_ID) {
  return {
    id,
    folder,
    createdAtMs: 1_764_460_800_000,
    status: "running",
    statusSinceMs: 1_764_460_800_000,
    phase: "proposals",
    setup: { problem: "Why is the build slow?" },
    seats: [
      { id: "seat-1", name: "Claude 1", cli: "claude", sessionId: null },
      { id: "seat-2", name: "Claude 2", cli: "claude", sessionId: null },
    ],
    turns: turns.map(([seatId, state]) => ({ seatId, state })),
    treeSnapshot: { changed: [] },
    transcript,
  };
}
const OPENING = [
  { kind: "problem", atMs: 1, text: "Why is the build slow?" },
  { kind: "prompt", atMs: 1, phase: "proposals", text: PROMPT },
];
const RUNNING: [string, string][] = [
  ["seat-1", "running"],
  ["seat-2", "running"],
];
const usage = { inputTokens: 1, outputTokens: 1, costUsd: null };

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
  return container;
}

/** The dialog and the tabs, as App puts them together, with the tab in front drawn. */
function Harness({ folder }: { folder: string }) {
  const [front, setFront] = useState<string | null>(null);
  const tabs = useGroupChatTabs({ activeProject: folder, frontId: front, onFront: setFront });
  return createElement(
    Fragment,
    null,
    createElement(NewGroupChatDialog, { isOpen: true, folder, onClose: () => {}, onStarted: tabs.open }),
    createElement(
      "ul",
      { "data-tabs": "" },
      tabs.tools.map((tool) => createElement("li", { key: tool.id }, tool.label)),
    ),
    createElement("section", { "data-front": "" }, tabs.tools.find((tool) => tool.id === front)?.content ?? null),
  );
}

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const button = (title: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(title));

function typeInto(field: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!;
  setter.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

test("New Group chat in the command palette opens the dialog", async () => {
  const calls: string[] = [];
  const noop = () => {};
  await render(
    createElement(CommandPalette, {
      isOpen: true,
      onClose: noop,
      projects: [],
      activeProject: "",
      terminals: [],
      activeTerminalId: null,
      onSelectProject: noop,
      onSelectTerminal: noop,
      onSetLayout: noop,
      onToggleZoom: noop,
      onFocusNextPane: noop,
      onNewTerminal: noop,
      onOpenWorkspaceSettings: noop,
      onOpenSwarmBuilder: noop,
      onLaunchSwarmPreset: noop,
      savedSwarms: [],
      onOpenActionLog: noop,
      onBroadcast: noop,
      onOpenDiffInspector: noop,
      onAddProject: noop,
      onNewGroupChat: () => calls.push("new group chat"),
    }),
  );
  await act(async () => button("New Group chat")!.click());
  assert.deepEqual(calls, ["new group chat"]);
});

test("Start creates a room for the selected folder, with two Claude seats, and opens its Group chat tab", async () => {
  const sent: Record<string, unknown>[] = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_start") {
      sent.push(args);
      return room(OPENING, RUNNING);
    }
    throw new Error(`unexpected ${cmd}`);
  });
  await render(createElement(Harness, { folder: FOLDER }));
  assert.ok(text("[role=dialog]").includes("2 participant seats on Claude"));

  await act(async () => typeInto(document.querySelector("textarea")!, "Why is the build slow?"));
  await act(async () => button("Start Group chat")!.click());

  assert.deepEqual(sent, [{ folder: FOLDER, setup: { problem: "Why is the build slow?", participants: [{ cli: "claude" }, { cli: "claude" }] } }]);
  assert.equal(text("[data-tabs]"), "Group chat");
  const stream = text("[data-front]");
  assert.ok(stream.includes("Why is the build slow?"), "the Opening shows the problem");
  assert.ok(stream.includes(PROMPT), "Quay's prompt shows word for word");
  assert.ok(stream.includes("Writing a proposal…"));
});

test("the tab shows each reply as it arrives, and a failed run as failed", async () => {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_start") return room(OPENING, RUNNING);
    throw new Error(`unexpected ${cmd}`);
  });
  await render(createElement(Harness, { folder: FOLDER }));
  await act(async () => typeInto(document.querySelector("textarea")!, "Why is the build slow?"));
  await act(async () => button("Start Group chat")!.click());

  const reply = { kind: "reply", atMs: 2, phase: "proposals", seatId: "seat-2", text: "<b>Cache</b> the index.", cut: false, usage };
  await act(async () => emitEvent("group-chat-room-changed", room([...OPENING, reply], [["seat-1", "running"], ["seat-2", "answered"]])));
  assert.ok(text("[data-front]").includes("<b>Cache</b> the index."), "a reply is drawn as text");
  assert.equal(document.querySelector("[data-front] b"), null);

  const failed = { kind: "failed", atMs: 3, phase: "proposals", seatId: "seat-1", reason: "Claude returned an empty reply." };
  await act(async () => emitEvent("group-chat-room-changed", room([...OPENING, reply, failed], [["seat-1", "failed"], ["seat-2", "answered"]])));
  const stream = text("[data-front]");
  assert.ok(stream.includes("Turn failed") && stream.includes("Claude returned an empty reply."));
  assert.ok(!stream.includes("Writing a proposal…"));
});

test("a room's tab shows only while its folder is selected", async () => {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_start") return room(OPENING, RUNNING, "E:/Projects/beta");
    throw new Error(`unexpected ${cmd}`);
  });
  await render(createElement(Harness, { folder: FOLDER }));
  await act(async () => typeInto(document.querySelector("textarea")!, "Why is the build slow?"));
  await act(async () => button("Start Group chat")!.click());
  assert.equal(text("[data-tabs]"), "");
});

test("a room that fails to start says why and opens no tab", async () => {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_rooms") return [];
    throw "The folder E:/gone couldn't be found.";
  });
  await render(createElement(Harness, { folder: FOLDER }));
  await act(async () => typeInto(document.querySelector("textarea")!, "Anything"));
  await act(async () => button("Start Group chat")!.click());
  assert.ok(text("[role=alert]").includes("couldn't be found"));
  assert.equal(text("[data-tabs]"), "");
});
