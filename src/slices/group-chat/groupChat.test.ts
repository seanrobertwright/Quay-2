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
const { OPENING, OBJECTION, PROBLEM, PROMPT, rawRoom, replyEntry, gateRoom, deadlockGateRoom, plan, ROOM_ID, satOutEntries } = await import("./roomFixtures.ts");
const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");

const FOLDER = "E:/Projects/alpha";
function room(transcript: unknown[], turns: [string, string][], folder = FOLDER) {
  return rawRoom(transcript, turns, folder);
}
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

  await act(async () => typeInto(document.querySelector("textarea")!, PROBLEM));
  await act(async () => button("Start Group chat")!.click());

  assert.deepEqual(sent, [{ folder: FOLDER, setup: { problem: PROBLEM, participants: [{ cli: "claude" }, { cli: "claude" }] } }]);
  assert.equal(text("[data-tabs]"), "Group chat");
  assert.ok(text("[data-front]").includes(PROBLEM), "the Opening shows the problem");
  await act(async () => button("Show Quay's prompt")!.click());
  const stream = text("[data-front]");
  assert.ok(stream.includes(PROMPT), "Quay's prompt shows word for word");
  assert.ok(stream.includes("Working"));
});

test("each seat's CLI is chosen in the dialog, Codex, PiG, OpenCode and Antigravity among them, and Start sends it", async () => {
  const sent: Record<string, unknown>[] = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_start") {
      sent.push(args);
      const started = room(OPENING, RUNNING);
      started.seats = [
        { id: "seat-1", name: "Claude", cli: "claude", sessionId: null },
        { id: "seat-2", name: "Codex", cli: "codex", sessionId: null },
      ];
      return started;
    }
    throw new Error(`unexpected ${cmd}`);
  });
  await render(createElement(Harness, { folder: FOLDER }));
  const choices = [...document.querySelectorAll("[role=dialog] select")] as HTMLSelectElement[];
  assert.equal(choices.length, 2);
  for (const choice of choices) {
    assert.ok(choice.labels?.[0]?.textContent?.includes("CLI"), "each choice has a label");
    assert.deepEqual([...choice.options].map((o) => o.textContent), ["Claude", "Codex", "PiG", "OpenCode", "Antigravity"]);
    assert.equal(choice.value, "claude");
  }

  await act(async () => {
    choices[1].value = "codex";
    choices[1].dispatchEvent(new Event("change", { bubbles: true }));
  });
  assert.ok(text("[role=dialog]").includes("2 participant seats on Claude and Codex"));
  await act(async () => typeInto(document.querySelector("textarea")!, PROBLEM));
  await act(async () => button("Start Group chat")!.click());

  assert.deepEqual(sent, [{ folder: FOLDER, setup: { problem: PROBLEM, participants: [{ cli: "claude" }, { cli: "codex" }] } }]);
  assert.equal(text("[data-tabs]"), "Group chat");
  assert.ok(text("[data-front]").includes(PROBLEM), "the room with a Codex seat is drawn");
});

test("the tab shows each reply as it arrives, and a failed run as failed", async () => {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_start") return room(OPENING, RUNNING);
    throw new Error(`unexpected ${cmd}`);
  });
  await render(createElement(Harness, { folder: FOLDER }));
  await act(async () => typeInto(document.querySelector("textarea")!, PROBLEM));
  await act(async () => button("Start Group chat")!.click());

  const reply = replyEntry("seat-2", "<b>Cache</b> the index.");
  await act(async () => emitEvent("group-chat-room-changed", room([...OPENING, reply], [["seat-1", "running"], ["seat-2", "answered"]])));
  assert.ok(text("[data-front]").includes("<b>Cache</b> the index."), "a reply is drawn as text");
  assert.equal(document.querySelector("[data-front] b"), null);

  const failed = satOutEntries("seat-1", "Claude returned an empty reply.");
  await act(async () => emitEvent("group-chat-room-changed", room([...OPENING, reply, ...failed], [["seat-1", "satOut"], ["seat-2", "answered"]])));
  const stream = text("[data-front]");
  assert.ok(stream.includes("Claude 1 sat out Proposals: Claude returned an empty reply."));
  assert.ok(!stream.includes("Working"));
});

test("a room's tab shows only while its folder is selected", async () => {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_start") return room(OPENING, RUNNING, "E:/Projects/beta");
    throw new Error(`unexpected ${cmd}`);
  });
  await render(createElement(Harness, { folder: FOLDER }));
  await act(async () => typeInto(document.querySelector("textarea")!, PROBLEM));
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

test("a room at the gate shows the gate plan word for word and the facts, and Discard asks first", async () => {
  const sent: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    sent.push([cmd, args]);
    return gateRoom("consensus", "discarded");
  });
  const container = await render(createElement(GroupChatTab, { room: parseRoom(gateRoom("consensus")) }));
  const gate = () => container.querySelector("[aria-label='Gate plan']")?.textContent ?? "";
  assert.equal(gate(), plan(), "the gate plan is drawn word for word, as text");
  const facts = container.querySelector("[aria-label='Facts']")?.textContent ?? "";
  assert.ok(facts.includes("Written by Quay") && facts.includes("Rounds run") && facts.includes("Claude 2") && facts.includes("Agree"));
  assert.ok((container.querySelector("[role=status]")?.textContent ?? "").includes("At the gate · Consensus"));

  await act(async () => button("Discard")!.click());
  assert.deepEqual(sent, [], "nothing is discarded before the operator confirms");
  assert.ok(text("[role=dialog], [aria-label='Confirm discard']").includes("The transcript and the plan are kept."));
  await act(async () => button("Cancel")!.click());
  assert.equal(button("Discard room"), undefined);

  await act(async () => button("Discard")!.click());
  await act(async () => button("Discard room")!.click());
  assert.deepEqual(sent, [["group_chat_discard", { roomId: ROOM_ID }]]);

  // The room manager reports the room Discarded: its record keeps the plan and the transcript
  await act(async () => mounted!.root.render(createElement(GroupChatTab, { room: parseRoom(gateRoom("consensus", "discarded")) })));
  assert.equal(gate(), plan());
  assert.ok((container.querySelector("[role=status]")?.textContent ?? "").includes("Discarded"));
  assert.ok((container.textContent ?? "").includes(PROBLEM), "the transcript is still drawn");
  assert.equal(button("Discard"), undefined);
});

test("a Discard the room manager refuses says why", async () => {
  fakeInvoke(async () => {
    throw "A room can be discarded only at the gate.";
  });
  // At a No-consensus gate Discard waits for the operator's pick, like every gate action
  const raw = gateRoom("noConsensus");
  (raw.gate.facts as Record<string, unknown>).plan = { kind: "leadingDraft" };
  await render(createElement(GroupChatTab, { room: parseRoom(raw) }));
  assert.ok((document.querySelector("[role=status]")?.textContent ?? "").includes("At the gate · No consensus"));
  await act(async () => button("Discard")!.click());
  await act(async () => button("Discard room")!.click());
  assert.ok(text("[role=alert]").includes("only at the gate"));
});

test("a room at its No-consensus gate shows the leading draft, the competing options with their backers and the open objections, as text", async () => {
  const container = await render(createElement(GroupChatTab, { room: parseRoom(deadlockGateRoom()) }));
  assert.ok((container.querySelector("[role=status]")?.textContent ?? "").includes("At the gate · No consensus"));
  assert.equal(container.querySelector("[aria-label='Leading draft']")?.textContent, plan());
  const options = [...container.querySelectorAll("[aria-label='Competing options'] li")].map((li) => li.textContent ?? "");
  assert.equal(options.length, 2);
  assert.ok(options[0].includes("Option 1: Rebuild nightly") && options[0].includes("Rebuild once a day.") && options[0].includes("Backed by Claude 2"));
  assert.ok(options[1].includes("Backed by Claude 1, Claude 2"));
  const objections = [...container.querySelectorAll("[aria-label='Open objections'] li")].map((li) => li.textContent ?? "");
  assert.equal(objections.length, 1);
  assert.ok(objections[0].includes("Claude 2") && objections[0].includes(OBJECTION), "the objection is drawn word for word, as text");
  assert.equal(container.querySelector("[aria-label='Open objections'] b"), null, "markup in a reply is never drawn as markup");
});
