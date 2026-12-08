/// <reference types="node" />
// The New Group chat dialog's presets column: the built-in presets, then the operator's own, and
// Save this team as a preset. Only Tauri's `invoke` is faked; the preset store's rules are its own
// tests' business.
import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { NewGroupChatDialog } = await import("./NewGroupChatDialog.tsx");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

const noop = () => {};

/** A preset of the operator's own as the store returns it. */
const OURS = {
  id: "custom-1",
  title: "Our Review",
  description: "Our usual review",
  seats: [
    { perspective: "Security", cli: null, flags: "" },
    { perspective: "Docs", cli: "pig", flags: "--thinking high" },
  ],
  teamCli: "codex",
  teamFlags: "-m o3",
  synthesizer: { cli: null, flags: "" },
  roundCap: 2,
  turnTimeoutMinutes: 20,
  budgetUsd: 15,
};

/** Fakes the backend: every CLI installed, and a preset store holding `stored`. Records each save and remove. */
function backend(stored: unknown[], refuse?: string) {
  const calls: { cmd: string; args: Record<string, unknown> }[] = [];
  let presets = stored;
  fakeInvoke(async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "group_chat_seat_clis") return ["claude", "codex", "pig", "opencode", "antigravity"].map((id) => ({ id, installed: true }));
    if (cmd === "group_chat_presets") return presets;
    if (cmd === "group_chat_save_preset") {
      if (refuse) throw new Error(refuse);
      presets = [...presets, { ...(args.draft as object), id: "custom-2" }];
      return presets;
    }
    if (cmd === "group_chat_remove_preset") {
      presets = presets.filter((p) => (p as { id: string }).id !== args.id);
      return presets;
    }
    throw new Error(`no fake for ${cmd}`);
  });
  return calls;
}

async function open() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(NewGroupChatDialog, { isOpen: true, folder: "E:/Projects/alpha", onClose: noop, onStarted: noop })));
}

const column = () => document.querySelector('[role=dialog] [aria-label="Presets"]') as HTMLElement;
const buttons = (within: ParentNode = document) => [...within.querySelectorAll("button")];
const button = (name: string, within: ParentNode = document) =>
  buttons(within).find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name || b.querySelector("b")?.textContent === name);
const perspectives = () =>
  [...document.querySelectorAll<HTMLInputElement>('[role=dialog] [aria-label^="Perspective for seat"]')].map((input) => input.value);
const byLabel = (name: string) => {
  const label = [...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent === name) as HTMLLabelElement;
  return document.getElementById(label.htmlFor) as HTMLInputElement;
};

test("the column lists the built-in presets, then the operator's own, with Save this team as a preset", async () => {
  backend([OURS]);
  await open();
  const titles = [...column().querySelectorAll("li b")].map((b) => b.textContent);
  assert.deepEqual(titles, ["Codebase Review", "Architecture Review", "Bug Triage", "Our Review"]);
  assert.ok(button("Save this team as a preset", column()));
});

test("a built-in preset fills in the seats and their perspectives", async () => {
  backend([]);
  await open();
  assert.deepEqual(perspectives(), ["", ""]);
  await act(async () => button("Bug Triage", column())!.click());
  assert.deepEqual(perspectives(), ["Reproduction", "Root cause", "Regression risk"]);
  await act(async () => button("Codebase Review", column())!.click());
  assert.deepEqual(perspectives(), ["Architecture", "Security", "Performance", "Testing", "Maintainability"]);
});

test("an operator's preset fills in its team CLI, its seats and its limits", async () => {
  backend([OURS]);
  await open();
  await act(async () => button("Our Review", column())!.click());
  assert.deepEqual(perspectives(), ["Security", "Docs"]);
  assert.equal(byLabel("Team CLI").value, "codex");
  assert.equal(byLabel("Team flags").value, "-m o3");
  assert.equal((document.querySelector('[aria-label="Flags for seat 2"]') as HTMLInputElement).value, "--thinking high");
  assert.deepEqual(
    [byLabel("Round cap (1 to 5)").value, byLabel("Turn timeout, minutes (2 to 30)").value, byLabel("Room budget, $ (empty for No budget)").value],
    ["2", "20", "15"],
  );
});

test("Save this team as a preset sends the team under its name, and the preset joins the column", async () => {
  const calls = backend([]);
  await open();
  await act(async () => button("Architecture Review", column())!.click());
  const toggle = button("Save this team as a preset", column())!;
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  await act(async () => toggle.click());
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.ok(document.getElementById(toggle.getAttribute("aria-controls")!));
  await act(async () => typeInto(byLabel("Preset name"), "Design crew"));
  await act(async () => typeInto(byLabel("Description"), "Weighs our designs"));
  await act(async () => button("Save preset", column())!.click());

  const saved = calls.find((c) => c.cmd === "group_chat_save_preset")?.args.draft as Record<string, unknown>;
  assert.equal(saved.title, "Design crew");
  assert.equal(saved.description, "Weighs our designs");
  assert.deepEqual(
    (saved.seats as { perspective: string }[]).map((s) => s.perspective),
    ["Simplicity", "Scalability", "Failure modes", "Migration path"],
  );
  assert.equal(Object.prototype.hasOwnProperty.call(saved, "problem"), false);
  const titles = [...column().querySelectorAll("li b")].map((b) => b.textContent);
  assert.deepEqual(titles.slice(3), ["Design crew"]);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
});

test("a name the store refuses is shown, and a built-in title is held back before it is sent", async () => {
  const calls = backend([], "Something went wrong saving.");
  await open();
  await act(async () => button("Save this team as a preset", column())!.click());
  await act(async () => typeInto(byLabel("Preset name"), "bug triage"));
  assert.equal(button("Save preset", column())!.disabled, true);
  assert.match(column().textContent ?? "", /is a built-in preset/);

  await act(async () => typeInto(byLabel("Preset name"), "Ours"));
  await act(async () => button("Save preset", column())!.click());
  assert.ok(calls.some((c) => c.cmd === "group_chat_save_preset"));
  assert.equal(column().querySelector("[role=alert]")?.textContent, "Something went wrong saving.");
});

test("an operator's preset can be removed, and a built-in one offers no remove", async () => {
  const calls = backend([OURS]);
  await open();
  assert.equal(button("Remove the preset Codebase Review", column()) === undefined, true);
  await act(async () => button("Remove the preset Our Review", column())!.click());
  assert.deepEqual(calls.filter((c) => c.cmd === "group_chat_remove_preset").map((c) => c.args.id), ["custom-1"]);
  const titles = [...column().querySelectorAll("li b")].map((b) => b.textContent);
  assert.deepEqual(titles, ["Codebase Review", "Architecture Review", "Bug Triage"]);
});

test("every field in the column has a label and every button a name", async () => {
  backend([OURS]);
  await open();
  await act(async () => button("Save this team as a preset", column())!.click());
  for (const field of column().querySelectorAll("input, textarea, select")) {
    const labelled = field.getAttribute("aria-label") || (field.id && document.querySelector(`label[for="${field.id}"]`)?.textContent);
    assert.ok(labelled, `a ${field.tagName} has no label`);
  }
  for (const b of buttons(column())) assert.ok((b.getAttribute("aria-label") ?? b.textContent ?? "").trim(), "a button has no name");
});

test("a preset carries the Debate round: loading ticks or clears the box, and Save sends it", async () => {
  const calls = backend([{ ...OURS, id: "custom-9", title: "Debaters", debate: true }, OURS]);
  await open();
  const box = () => byLabel("Debate round");
  assert.equal(box().checked, false);
  await act(async () => button("Debaters", column())!.click());
  assert.equal(box().checked, true, "a preset saved with the Debate round on ticks the box");
  await act(async () => button("Our Review", column())!.click());
  assert.equal(box().checked, false, "a preset saved before the Debate round loads with it off");
  await act(async () => button("Debaters", column())!.click());
  await act(async () => button("Bug Triage", column())!.click());
  assert.equal(box().checked, false, "a built-in preset has it off");

  await act(async () => box().click());
  await act(async () => button("Save this team as a preset", column())!.click());
  await act(async () => typeInto(byLabel("Preset name"), "Triage with debate"));
  await act(async () => button("Save preset", column())!.click());
  const saved = calls.find((c) => c.cmd === "group_chat_save_preset")?.args.draft as Record<string, unknown>;
  assert.equal(saved.debate, true);
});
