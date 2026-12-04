/// <reference types="node" />
// Submit as Machina work orders on the stage tab: the picker's second target, the review list of
// drafts, and the record a room handed off to work orders becomes. The room manager alone drafts,
// keeps and submits; only Tauri's `invoke` and the workspace's hooks are faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { gateRoom, plan, ROOM_ID } = await import("./roomFixtures.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

const DRAFTS = [
  { title: "Cache deps", objective: "Key on the lockfile.", allowedOutputPaths: ["ci/cache.yml"], dependsOn: [], author: "claude", budgetUsd: 5, maxCorrections: 3, submittedId: null },
  { title: "Split tests", objective: "Two jobs.", allowedOutputPaths: ["ci/test.yml", "scripts/**"], dependsOn: [1], author: "claude", budgetUsd: 5, maxCorrections: 3, submittedId: null },
];

function atGate(workOrders: Record<string, unknown> | null = null) {
  return {
    ...gateRoom("consensus"),
    chosenPlan: plan(),
    workOrders: workOrders && { state: "ready", plan: plan(), tasks: ["Cache the dependencies.", "Split the test job."], drafts: DRAFTS, fellBack: null, ...workOrders },
  };
}

function handedOff() {
  return { ...atGate({}), status: "handedOff", handoff: { atMs: 9, target: { kind: "workOrders", workOrderIds: ["WO-1", "WO-2"] } } };
}

const APPROVED = { configExists: true, configApproved: true, configError: null };

function hooks(info: unknown = APPROVED) {
  const configs: number[] = [];
  const opened: string[][] = [];
  const asked: string[] = [];
  return {
    configs,
    opened,
    asked,
    handoff: {
      terminalNames: new Map<string, string>(),
      terminalSize: () => ({ cols: 120, rows: 30 }),
      onOpened: () => {},
      onShow: () => {},
      machina: {
        readiness: async (folder: string) => {
          asked.push(folder);
          return info as { configExists: boolean; configApproved: boolean; configError: string | null };
        },
        onOpenFactoryConfig: () => configs.push(1),
        onOpenWorkOrders: (ids: string[]) => opened.push(ids),
      },
    },
  };
}

async function render(raw: unknown, handoff: ReturnType<typeof hooks>["handoff"]) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw), handoff })));
  return {
    container,
    rerender: async (next: unknown) => act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(next), handoff }))),
  };
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);
const radio = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((r) => r.labels?.[0]?.textContent?.startsWith(label));
const field = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select")].find((f) => f.getAttribute("aria-label") === label);

async function click(target: HTMLElement | undefined | null) {
  assert.ok(target, "the control is there");
  await act(async () => target.click());
}

async function type(input: HTMLInputElement | HTMLSelectElement | undefined, value: string) {
  assert.ok(input, "the field is there");
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new Event("focusout", { bubbles: true }));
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

test("the Machina target is on once the repository's factory config is approved, and drafting asks the room manager", async () => {
  const calls = recordCommands(() => atGate({ state: "drafting", drafts: [] }));
  const { handoff, asked } = hooks();
  const { container: tab } = await render(atGate(), handoff);
  await click(button(tab, "Approve and start work"));

  assert.deepEqual(asked, ["E:/Projects/alpha"], "the room's folder is checked");
  const machina = radio(tab, "Submit as Machina work orders");
  assert.equal(machina?.disabled, false);
  await click(machina);
  assert.equal(machina?.checked, true);
  assert.equal(button(tab, "Open terminal") === undefined, true, "the terminal's choices go");

  await click(button(tab, "Draft the work orders"));

  assert.deepEqual(calls, [["group_chat_draft_work_orders", { roomId: ROOM_ID }]]);
  assert.ok(tab.textContent?.includes("The Synthesizer is drafting a work order for each task"));
});

test("without an approved factory config the target is off, with the reason and a link to Factory config", async () => {
  recordCommands(() => atGate());
  const { handoff, configs } = hooks({ configExists: true, configApproved: false, configError: null });
  const { container: tab } = await render(atGate(), handoff);
  await click(button(tab, "Approve and start work"));

  assert.equal(radio(tab, "Submit as Machina work orders")?.disabled, true);
  assert.ok(tab.textContent?.includes("isn't approved"));
  await click(button(tab, "Open Factory config"));
  assert.deepEqual(configs, [1]);
});

test("a room at its gate with drafts opens on the review list: one editable row per task, and Submit names the count", async () => {
  recordCommands(() => atGate({}));
  const { container: tab } = await render(atGate({}), hooks().handoff);

  assert.equal((field(tab, "Title 1") as HTMLInputElement).value, "Cache deps");
  assert.equal((field(tab, "Allowed output paths 2") as HTMLInputElement).value, "ci/test.yml, scripts/**");
  assert.equal((field(tab, "Depends on 2") as HTMLInputElement).value, "1");
  assert.equal((field(tab, "Author 2") as HTMLSelectElement).value, "claude");
  assert.equal((field(tab, "Budget 2") as HTMLInputElement).value, "5");
  assert.equal((field(tab, "Correction limit 2") as HTMLInputElement).value, "3");
  assert.ok(tab.textContent?.includes("Split the test job."), "each row shows its task");
  assert.ok(button(tab, "Submit 2 work orders"));
});

test("each change is saved with the room, and Submit saves the rows, then submits", async () => {
  const calls = recordCommands((cmd) => (cmd === "group_chat_hand_off_to_work_orders" ? handedOff() : atGate({})));
  const { container: tab } = await render(atGate({}), hooks().handoff);

  await type(field(tab, "Title 1"), "Cache the lockfile");
  await type(field(tab, "Author 2"), "codex");
  await click(button(tab, "Submit 2 work orders"));

  const edits = calls.filter(([cmd]) => cmd === "group_chat_edit_work_orders");
  assert.ok(edits.length >= 3, "saved on each change and before Submit");
  const last = edits[edits.length - 1][1] as { roomId: string; drafts: { title: string; author: string; dependsOn: number[] }[] };
  assert.equal(last.roomId, ROOM_ID);
  assert.deepEqual(
    last.drafts.map((d) => [d.title, d.author, d.dependsOn]),
    [
      ["Cache the lockfile", "claude", []],
      ["Split tests", "codex", [1]],
    ],
  );
  assert.deepEqual(calls[calls.length - 1], ["group_chat_hand_off_to_work_orders", { roomId: ROOM_ID }]);
});

test("a row that doesn't parse says why and submits nothing", async () => {
  const calls = recordCommands(() => atGate({}));
  const { container: tab } = await render(atGate({}), hooks().handoff);

  await type(field(tab, "Budget 2"), "lots");
  await click(button(tab, "Submit 2 work orders"));

  assert.ok(tab.querySelector("[role=alert]")?.textContent?.includes("Work order 2: the budget"));
  assert.equal(calls.filter(([cmd]) => cmd === "group_chat_hand_off_to_work_orders").length, 0);
});

test("Back returns to the picker and keeps the drafts; Draft again asks for a fresh turn", async () => {
  const calls = recordCommands(() => atGate({ state: "drafting" }));
  const { container: tab } = await render(atGate({}), hooks().handoff);

  await click(button(tab, "Back"));
  assert.equal(radio(tab, "Submit as Machina work orders")?.checked, true, "the picker, on the Machina target");
  assert.equal(calls.length, 0, "Back changes nothing in the room");
  await click(button(tab, "Review the drafts"));
  assert.equal((field(tab, "Title 1") as HTMLInputElement).value, "Cache deps", "the drafts were kept");

  await click(button(tab, "Draft again"));
  assert.deepEqual(calls, [["group_chat_draft_work_orders", { roomId: ROOM_ID }]]);
});

test("a room handed off to work orders is a record whose line opens them in the Workflows panel", async () => {
  recordCommands(() => handedOff());
  const { handoff, opened } = hooks();
  const { container: tab } = await render(handedOff(), handoff);

  assert.equal(button(tab, "Approve and start work") === undefined, true, "no gate action on a record");
  await click(button(tab, "Handed off to 2 Machina work orders"));
  assert.deepEqual(opened, [["WO-1", "WO-2"]]);
  assert.ok(tab.textContent?.includes("Workflows panel"));
});
