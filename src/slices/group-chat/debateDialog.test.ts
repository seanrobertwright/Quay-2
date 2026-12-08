/// <reference types="node" />
// The New Group chat dialog's Debate round checkbox: off by default, labelled, named in the limits
// line once ticked, and sent with the setup. Only Tauri's `invoke` is faked.
import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { OPENING, PROBLEM, rawRoom } from "./roomFixtures.ts";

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

async function open(sent: Record<string, unknown>[]) {
  fakeInvoke(async (cmd, args) => {
    if (cmd === "group_chat_seat_clis") return [{ id: "claude", installed: true }];
    if (cmd === "group_chat_presets") return [];
    if (cmd === "group_chat_codex_windows_sandbox") return null;
    if (cmd === "group_chat_start") {
      sent.push(args as Record<string, unknown>);
      return rawRoom(OPENING, []);
    }
    throw new Error(`no fake for ${cmd}`);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(NewGroupChatDialog, { isOpen: true, folder: "E:/Projects/alpha", onClose: noop, onStarted: noop })));
}

const checkbox = () => {
  const label = [...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent === "Debate round") as HTMLLabelElement | undefined;
  assert.ok(label, "the dialog has a Debate round label");
  const box = document.getElementById(label.htmlFor) as HTMLInputElement;
  assert.equal(box.type, "checkbox");
  return box;
};
const startButton = () => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Start Group chat");
/** The limits line, which Start is described by. */
const limits = () => document.getElementById(startButton()?.getAttribute("aria-describedby")?.split(" ")[0] ?? "")?.textContent ?? "";

test("the Debate round checkbox is labelled, off by default, and once ticked the limits line counts and names the debate", async () => {
  await open([]);
  const box = checkbox();
  assert.equal(box.checked, false);
  assert.equal(box.labels?.[0]?.textContent, "Debate round");
  assert.ok(document.getElementById(box.getAttribute("aria-describedby") ?? "")?.textContent?.includes("each participant answers"));
  assert.ok(limits().startsWith("Up to 12 turns · 3 rounds · 5 runs at a time"), limits());
  await act(async () => box.click());
  assert.equal(checkbox().checked, true);
  assert.ok(limits().startsWith("Up to 14 turns · 3 rounds · debate on · 5 runs at a time"), limits());
});

test("Start sends the Debate round with the setup", async () => {
  const sent: Record<string, unknown>[] = [];
  await open(sent);
  await act(async () => typeInto(document.querySelector("[role=dialog] textarea") as HTMLTextAreaElement, PROBLEM));
  await act(async () => checkbox().click());
  await act(async () => startButton()?.click());
  assert.equal(sent.length, 1);
  assert.equal((sent[0].setup as { debate: boolean }).debate, true);
});

test("with No budget the Debate round box stays open and no warning appears when it is ticked", async () => {
  await open([]);
  const budget = [...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent?.startsWith("Room budget")) as HTMLLabelElement;
  await act(async () => typeInto(document.getElementById(budget.htmlFor) as HTMLInputElement, ""));
  const alerts = () => document.querySelectorAll("[role=dialog] [role=alert]").length;
  const before = alerts();
  assert.equal(checkbox().disabled, false);
  await act(async () => checkbox().click());
  assert.equal(checkbox().checked, true);
  assert.ok(limits().startsWith("Up to 14 turns · 3 rounds · debate on"), limits());
  assert.equal(alerts(), before);
});
