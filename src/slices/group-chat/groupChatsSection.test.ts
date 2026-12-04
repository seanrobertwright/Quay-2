/// <reference types="node" />
// The Group chats section of the Agents panel and a record tab's Delete record, drawn. Only Tauri's
// `invoke` is faked.
import { emitEvent, fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatsSection } = await import("./GroupChatsSection.tsx");
const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { groupChatRows, GROUP_CHAT_ROWS_SHOWN } = await import("./groupChatRows.ts");
const { useGroupChatTabs } = await import("./useGroupChatTabs.tsx");
const { OPENING, rawRoom, ROOM_ID } = await import("./roomFixtures.ts");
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

const buttons = () => [...document.querySelectorAll("button")];
const button = (text: string) => buttons().find((b) => b.textContent === text);
const noop = () => {};
const FOLDER = "E:/Projects/alpha";
const NOW = 1_764_460_800_000 + 60 * 60 * 1000;

const stopped = parseRoom({ ...rawRoom(OPENING, []), status: "stopped" });
const unreadable = { id: "0193d1f2-7a6b-4c8d-9e0f-aaaaaaaaaaaa", folder: "C:/Quay2/group-chat/x", projectFolder: FOLDER, reason: "Its state file is damaged" };

test("a room's row opens its room, and names its problem and status for a screen reader", async () => {
  const opened: string[] = [];
  await render(createElement(GroupChatsSection, { rows: groupChatRows([stopped], [], FOLDER, NOW), onOpen: (id: string) => opened.push(id), onOpenFolder: noop, onDelete: async () => {} }));
  const row = buttons().find((b) => b.getAttribute("aria-label")?.startsWith("Open Group chat"))!;
  assert.ok(row.getAttribute("aria-label")!.includes("Why is the build slow?"));
  assert.ok(row.getAttribute("aria-label")!.includes("Stopped"));
  assert.ok(row.textContent!.includes("$0.00"));
  await act(async () => row.click());
  assert.deepEqual(opened, [ROOM_ID]);
});

test("the list shows 5 rows and scrolls for the rest", async () => {
  await render(createElement(GroupChatsSection, { rows: groupChatRows([stopped], [], FOLDER, NOW), onOpen: noop, onOpenFolder: noop, onDelete: async () => {} }));
  const list = document.querySelector("ul")!;
  assert.equal(GROUP_CHAT_ROWS_SHOWN, 5);
  assert.equal(list.style.overflowY, "auto");
  assert.ok(list.style.maxHeight.endsWith("px"));
});

test("a folder with no rooms says so", async () => {
  await render(createElement(GroupChatsSection, { rows: [], onOpen: noop, onOpenFolder: noop, onDelete: async () => {} }));
  assert.ok(document.body.textContent!.includes("No Group chats in this folder yet."));
});

test("a room that can't be read shows Couldn't be read with Open folder and Delete record, which confirms first", async () => {
  const folders: string[] = [];
  const deleted: string[] = [];
  await render(
    createElement(GroupChatsSection, {
      rows: groupChatRows([], [unreadable], FOLDER, NOW),
      onOpen: noop,
      onOpenFolder: (folder: string) => folders.push(folder),
      onDelete: async (id: string) => void deleted.push(id),
    }),
  );
  assert.ok(document.body.textContent!.includes("Couldn't be read"));
  await act(async () => button("Open folder")!.click());
  assert.deepEqual(folders, [unreadable.folder]);

  await act(async () => button("Delete record")!.click());
  assert.deepEqual(deleted, [], "nothing is deleted before the operator confirms");
  assert.ok(document.body.textContent!.includes("Delete this record?"));
  await act(async () => button("Cancel")!.click());
  assert.equal(button("Delete") === undefined, true);

  await act(async () => button("Delete record")!.click());
  await act(async () => button("Delete")!.click());
  assert.deepEqual(deleted, [unreadable.id]);
});

test("a room that can't be read says Project unknown when its folder is unknown", async () => {
  const unknown = { ...unreadable, id: "0193d1f2-7a6b-4c8d-9e0f-bbbbbbbbbbbb", projectFolder: null };
  await render(createElement(GroupChatsSection, { rows: groupChatRows([], [unknown], "E:/Projects/beta", NOW), onOpen: noop, onOpenFolder: noop, onDelete: async () => {} }));
  assert.ok(document.body.textContent!.includes("Project unknown"));
});

test("a room that can't be read whose folder is known doesn't say Project unknown", async () => {
  await render(createElement(GroupChatsSection, { rows: groupChatRows([], [unreadable], FOLDER, NOW), onOpen: noop, onOpenFolder: noop, onDelete: async () => {} }));
  assert.ok(document.body.textContent!.includes("Couldn't be read"));
  assert.equal(document.body.textContent!.includes("Project unknown"), false);
});

test("a delete that fails says why", async () => {
  await render(
    createElement(GroupChatsSection, {
      rows: groupChatRows([], [unreadable], FOLDER, NOW),
      onOpen: noop,
      onOpenFolder: noop,
      onDelete: async () => {
        throw new Error("The room's folder couldn't be removed: in use");
      },
    }),
  );
  await act(async () => button("Delete record")!.click());
  await act(async () => button("Delete")!.click());
  assert.ok(document.querySelector("[role=alert]")?.textContent?.includes("in use"));
});

test("a record's tab offers Delete record, which confirms and then deletes the room through the room manager", async () => {
  const calls: [string, unknown][] = [];
  fakeInvoke(async (command, args) => {
    calls.push([command, args]);
    return null;
  });
  const gone: string[] = [];
  await render(createElement(GroupChatTab, { room: stopped, onNewFrom: noop, onDeleted: (id: string) => gone.push(id) }));
  await act(async () => button("Delete record")!.click());
  assert.deepEqual(calls, []);
  await act(async () => button("Delete")!.click());
  assert.deepEqual(calls, [["group_chat_delete_room_record", { roomId: ROOM_ID }]]);
  assert.deepEqual(gone, [ROOM_ID]);
});

test("a live room's tab offers no Delete record", async () => {
  await render(createElement(GroupChatTab, { room: parseRoom(rawRoom(OPENING, [])), onNewFrom: noop, onDeleted: noop }));
  assert.equal(button("Delete record") === undefined, true);
});

/** Draws `useGroupChatTabs` for `FOLDER` and hands back what it returns each draw. */
function Tabs({ seen }: { seen: { current: ReturnType<typeof useGroupChatTabs> | null } }) {
  seen.current = useGroupChatTabs({ activeProject: FOLDER, frontId: null, onFront: noop });
  return null;
}

test("a record's tab shows its status after the label, and a room the room manager removed leaves its tab and the list", async () => {
  fakeInvoke(async (command) => (command === "group_chat_rooms" ? [{ ...rawRoom(OPENING, []), status: "stopped" }] : []));
  const seen: { current: ReturnType<typeof useGroupChatTabs> | null } = { current: null };
  await render(createElement(Tabs, { seen }));
  assert.deepEqual(seen.current!.rooms.map((r) => r.id), [ROOM_ID]);
  await act(async () => seen.current!.open(stopped));
  assert.deepEqual(seen.current!.tools.map((t) => t.label), ["Group chat · Stopped"]);

  await act(async () => emitEvent("group-chat-room-removed", ROOM_ID));
  assert.deepEqual(seen.current!.rooms, []);
  assert.deepEqual(seen.current!.tools, []);
});

test("the Agents panel lists the selected folder's rooms in its Group chats section, under Agents in the project", async () => {
  fakeInvoke(async () => []);
  const { AgentsPanel } = await import("../agents/AgentsPanel.tsx");
  await render(
    createElement(AgentsPanel, {
      isOpen: false,
      project: FOLDER,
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
      onNewGroupChat: noop,
      groupChats: { rows: groupChatRows([stopped], [], FOLDER, NOW), onOpen: noop, onOpenFolder: noop, onDelete: async () => {} },
      onResumeSession: noop,
    }),
  );
  const sections = [...document.querySelectorAll("section")].map((s) => s.getAttribute("aria-label"));
  assert.ok(sections.indexOf("Group chats") === sections.indexOf("Agents in the project") + 1);
  const section = document.querySelector('section[aria-label="Group chats"]')!;
  assert.ok(section.textContent!.includes("Why is the build slow?"));
  assert.ok(section.textContent!.includes("Stopped"));
});

const WORKTREE = "E:/Projects/alpha/.wt/fix";
/** The Projects panel showing alpha with no worktree left. */
const alphaAlone = (project: string) => (project === FOLDER ? [FOLDER] : null);

/** The section and the stage tab in front for `FOLDER`, wired as the app wires them, listing removed worktrees' rooms. */
function ProjectSection() {
  const [front, setFront] = useState<string | null>(null);
  const tabs = useGroupChatTabs({ activeProject: FOLDER, shownFolders: alphaAlone, frontId: front, onFront: setFront });
  return createElement(
    Fragment,
    null,
    createElement(GroupChatsSection, {
      rows: groupChatRows(tabs.rooms, [], FOLDER, NOW, undefined, alphaAlone),
      onOpen: (roomId: string) => {
        const room = tabs.rooms.find((r) => r.id === roomId);
        if (room) tabs.open(room);
      },
      onOpenFolder: noop,
      onDelete: async () => {},
    }),
    createElement("section", { "data-front": tabs.tools.find((tool) => tool.id === front)?.label ?? "" }, tabs.tools.find((tool) => tool.id === front)?.content ?? null),
  );
}

test("a removed worktree's record is listed under its project, opens in its tab, and Delete record removes it", async () => {
  const calls: string[] = [];
  const record = { ...rawRoom(OPENING, [], WORKTREE), status: "stopped", projectFolder: FOLDER };
  fakeInvoke(async (command) => {
    calls.push(command);
    return command === "group_chat_rooms" ? [record] : null;
  });
  await render(createElement(ProjectSection));
  const row = buttons().find((b) => b.getAttribute("aria-label")?.startsWith("Open Group chat"))!;
  assert.ok(row.textContent!.includes(`Worktree removed: ${WORKTREE}`), "the row names the removed worktree's folder");
  assert.ok(row.getAttribute("aria-label")!.includes(`Worktree removed: ${WORKTREE}`));

  await act(async () => row.click());
  assert.equal(document.querySelector("[data-front]")!.getAttribute("data-front"), "Group chat · Stopped");

  await act(async () => button("Delete record")!.click());
  await act(async () => button("Delete")!.click());
  assert.ok(calls.includes("group_chat_delete_room_record"));
  assert.equal(buttons().some((b) => b.getAttribute("aria-label")?.startsWith("Open Group chat")), false, "the row is gone");
  assert.equal(document.querySelector("[data-front]")!.getAttribute("data-front"), "", "the tab is gone");
});
