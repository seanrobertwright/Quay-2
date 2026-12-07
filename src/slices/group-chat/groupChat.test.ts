/// <reference types="node" />
// New Group chat from the command palette: the dialog starts a room for the selected folder and
// opens its stage tab, which draws what the room manager reports. Only Tauri's `invoke` and its
// events are faked.
import { emitEvent, fakeInvoke, typeInto } from "../../test-support/dom.ts";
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
function Harness({ folder, projectFolder = null }: { folder: string; projectFolder?: string | null }) {
  const [front, setFront] = useState<string | null>(null);
  const tabs = useGroupChatTabs({ activeProject: folder, frontId: front, onFront: setFront });
  return createElement(
    Fragment,
    null,
    createElement(NewGroupChatDialog, { isOpen: true, folder, projectFolder, onClose: () => {}, onStarted: tabs.open }),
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

test("Start creates a room for the selected folder and its project, with two generalist seats on the team CLI, and opens its Group chat tab", async () => {
  const sent: Record<string, unknown>[] = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_seat_clis") return [{ id: "claude", installed: true }];
    if (cmd === "group_chat_start") {
      sent.push(args);
      return room(OPENING, RUNNING);
    }
    throw new Error(`unexpected ${cmd}`);
  });
  await render(createElement(Harness, { folder: FOLDER, projectFolder: FOLDER }));
  assert.ok(text("[role=dialog]").includes("Up to 12 turns · 3 rounds · 5 runs at a time · $10 budget · 0 of 3 seats unpriced"));

  await act(async () => typeInto(document.querySelector("textarea")!, PROBLEM));
  await act(async () => button("Start Group chat")!.click());

  const generalist = { cli: "claude", perspective: "", flags: "" };
  assert.deepEqual(sent, [
    {
      folder: FOLDER,
      projectFolder: FOLDER,
      setup: {
        problem: PROBLEM,
        participants: [generalist, generalist],
        synthesizer: { cli: "claude", flags: "" },
        roundCap: 3,
        turnTimeoutMinutes: 10,
        budget: 10,
        debate: false,
      },
    },
  ]);
  assert.equal(text("[data-tabs]"), "Group chat");
  assert.ok(text("[data-front]").includes(PROBLEM), "the Opening shows the problem");
  await act(async () => button("Show Quay's prompt")!.click());
  const stream = text("[data-front]");
  assert.ok(stream.includes(PROMPT), "Quay's prompt shows word for word");
  assert.ok(stream.includes("Working"));
});

/** The dialog's control labelled `name`, by its label element or its aria-label. */
function control<T extends HTMLElement>(name: string): T {
  const byAria = document.querySelector(`[role=dialog] [aria-label="${name}"]`);
  if (byAria) return byAria as T;
  const label = [...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent === name) as HTMLLabelElement | undefined;
  const found = label && document.getElementById(label.htmlFor);
  assert.ok(found, `no control named ${name}`);
  return found as T;
}

async function choose(name: string, value: string) {
  const select = control<HTMLSelectElement>(name);
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function fill(name: string, value: string) {
  await act(async () => typeInto(control<HTMLTextAreaElement>(name), value));
}

test("each seat takes a perspective and its CLI, the team default or an override with its own flags, and Start sends them", async () => {
  const sent: Record<string, unknown>[] = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_seat_clis")
      return ["claude", "codex", "pig", "opencode"].map((id) => ({ id, installed: true })).concat({ id: "antigravity", installed: false });
    if (cmd === "group_chat_start") {
      sent.push(args);
      return room(OPENING, RUNNING);
    }
    throw new Error(`unexpected ${cmd}`);
  });
  await render(createElement(Harness, { folder: FOLDER }));

  // Every control has a programmatic label
  for (const field of document.querySelectorAll<HTMLInputElement>("[role=dialog] input, [role=dialog] select, [role=dialog] textarea")) {
    assert.ok((field.labels?.length ?? 0) > 0 || field.getAttribute("aria-label"), `${field.outerHTML.slice(0, 60)} has no label`);
  }
  // Only CLIs with an adapter are offered, and one that isn't installed is listed and off
  const seatCli = control<HTMLSelectElement>("CLI for seat 1");
  assert.deepEqual(
    [...seatCli.options].map((o) => [o.textContent, o.disabled]),
    [
      ["Team default (Claude)", false],
      ["Claude", false],
      ["Codex", false],
      ["PiG", false],
      ["OpenCode", false],
      ["Antigravity (Not installed)", true],
    ],
  );

  await choose("Participant seats (2 to 9), plus the Synthesizer", "3");
  assert.equal(document.querySelectorAll("[role=dialog] [aria-label^='Perspective for seat']").length, 3);
  assert.ok(text("[role=dialog]").includes("Up to 16 turns · 3 rounds"), "the limits line follows the seat count");
  await fill("Perspective for seat 1", "Security");
  await choose("CLI for seat 2", "codex");
  await fill("Flags for seat 2", "-m o3");
  await fill("Team flags", "--model opus");
  await choose("Synthesizer CLI", "pig");
  await fill("Synthesizer flags", "--thinking high");
  await fill("Round cap (1 to 5)", "2");
  await fill("Room budget, $ (empty for No budget)", "");
  assert.ok(text("[role=dialog]").includes("Up to 12 turns · 2 rounds · 5 runs at a time · no budget · 1 of 4 seats unpriced"));
  await fill("Problem", PROBLEM);
  await act(async () => button("Start Group chat")!.click());

  assert.deepEqual(sent, [
    {
      folder: FOLDER,
      projectFolder: null,
      setup: {
        problem: PROBLEM,
        participants: [
          { cli: "claude", perspective: "Security", flags: "--model opus" },
          { cli: "codex", perspective: "", flags: "-m o3" },
          { cli: "claude", perspective: "", flags: "--model opus" },
        ],
        synthesizer: { cli: "pig", flags: "--thinking high" },
        roundCap: 2,
        // A Codex seat's room defaults to the longer turn timeout
        turnTimeoutMinutes: 12,
        budget: null,
        debate: false,
      },
    },
  ]);
  assert.equal(text("[data-tabs]"), "Group chat");
});

test("Start waits for limits in their ranges and says why, with no extra confirm step for a large room", async () => {
  const sent: unknown[] = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd === "group_chat_rooms") return [];
    if (cmd === "group_chat_seat_clis") throw new Error("no PATH");
    if (cmd === "group_chat_start") {
      sent.push(args);
      return room(OPENING, RUNNING);
    }
    throw new Error(`unexpected ${cmd}`);
  });
  await render(createElement(Harness, { folder: FOLDER }));
  await fill("Problem", PROBLEM);
  await fill("Turn timeout, minutes (2 to 30)", "45");
  assert.equal(button("Start Group chat")!.disabled, true);
  assert.ok(text("[role=dialog]").includes("The turn timeout is a whole number of minutes from 2 to 30."));
  await fill("Turn timeout, minutes (2 to 30)", "30");
  await choose("Participant seats (2 to 9), plus the Synthesizer", "9");
  await fill("Round cap (1 to 5)", "5");
  assert.ok(text("[role=dialog]").includes("Up to 60 turns · 5 rounds"));
  await act(async () => button("Start Group chat")!.click());
  assert.equal(sent.length, 1, "Start is the confirmation");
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
  assert.equal(document.querySelector("[data-front] b") === null, true);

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
  // Each section is drawn under its own heading: the words are the plan's, without its Markdown heading marks and blank lines
  assert.equal(gate(), plan().replace(/^## /gm, "").replace(/\n+/g, ""), "the gate plan is drawn word for word, as text");
  const facts = container.querySelector("[aria-label='Facts']")?.textContent ?? "";
  assert.ok(facts.includes("written by Quay") && facts.includes("Rounds run") && facts.includes("Claude 2") && facts.includes("Agree"));
  assert.ok((container.querySelector("[role=status]")?.textContent ?? "").includes("At the gate · Consensus"));

  await act(async () => button("Discard")!.click());
  assert.deepEqual(sent, [], "nothing is discarded before the operator confirms");
  assert.ok(text("[role=dialog], [aria-label='Confirm discard']").includes("The transcript and the plan are kept."));
  await act(async () => button("Cancel")!.click());
  assert.equal(button("Discard room") === undefined, true);

  await act(async () => button("Discard")!.click());
  await act(async () => button("Discard room")!.click());
  assert.deepEqual(sent, [["group_chat_discard", { roomId: ROOM_ID }]]);

  // The room manager reports the room Discarded: its record keeps the plan and the transcript
  await act(async () => mounted!.root.render(createElement(GroupChatTab, { room: parseRoom(gateRoom("consensus", "discarded")) })));
  assert.equal(gate(), plan().replace(/^## /gm, "").replace(/\n+/g, ""));
  assert.ok((container.querySelector("[role=status]")?.textContent ?? "").includes("Discarded"));
  await act(async () => button("Transcript")!.click());
  assert.ok(container.querySelector("[aria-label='Group chat stream']")?.textContent?.includes("Round 1 · Review"), "the transcript is still there behind the Transcript switch");
  assert.equal(button("Discard") === undefined, true);
});

test("a Discard the room manager refuses says why", async () => {
  fakeInvoke(async () => {
    throw "A room can be discarded only at the gate.";
  });
  // At a No-consensus gate Discard needs no pick
  await render(createElement(GroupChatTab, { room: parseRoom(gateRoom("noConsensus")) }));
  assert.ok((document.querySelector("[role=status]")?.textContent ?? "").includes("At the gate · No consensus"));
  await act(async () => button("Discard")!.click());
  await act(async () => button("Discard room")!.click());
  assert.ok(text("[role=alert]").includes("only at the gate"));
});

test("a room at its No-consensus gate shows the leading draft, the competing options with their backers and the open objections, as text", async () => {
  const container = await render(createElement(GroupChatTab, { room: parseRoom(deadlockGateRoom()) }));
  assert.ok((container.querySelector("[role=status]")?.textContent ?? "").includes("At the gate · No consensus"));
  assert.equal(container.querySelector("[aria-label='Leading draft']")?.textContent, plan().replace(/^## /gm, "").replace(/\n+/g, ""));
  // Each choice is a card in the row the operator picks from: the leading draft, then the options
  const options = [...container.querySelectorAll("[role=radiogroup] > *")].map((card) => card.textContent ?? "").slice(1);
  assert.equal(options.length, 2);
  assert.ok(options[0].includes("Option 1: Rebuild nightly") && options[0].includes("Rebuild once a day.") && options[0].includes("Backed by Claude 2"));
  assert.ok(options[1].includes("Backed by Claude 1, Claude 2"));
  const objections = [...container.querySelectorAll("[aria-label='Open objections'] li")].map((li) => li.textContent ?? "");
  assert.equal(objections.length, 1);
  assert.ok(objections[0].includes("Claude 2") && objections[0].includes(OBJECTION), "the objection is drawn word for word, as text");
  assert.equal(container.querySelector("[aria-label='Open objections'] b") === null, true, "markup in a reply is never drawn as markup");
});
