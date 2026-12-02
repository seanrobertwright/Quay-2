/// <reference types="node" />
// The New Group chat dialog's defects from the third round of live checks: a refusal doesn't
// outlive its Start, Tab stays in the dialog, and the dialog reads a budget by the budget editor's
// rule. Only Tauri's `invoke` is faked.
import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { NewGroupChatDialog } = await import("./NewGroupChatDialog.tsx");
const { OPENING, PROBLEM, rawRoom } = await import("./roomFixtures.ts");
const { parseBudgetText } = await import("./spendView.ts");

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

function dialog(isOpen: boolean, folder: string) {
  return createElement(NewGroupChatDialog, { isOpen, folder, onClose: () => {}, onStarted: () => {}, onOpenRoom: () => {} });
}

async function render(isOpen: boolean, folder: string) {
  if (!mounted) {
    const container = document.createElement("div");
    document.body.append(container);
    mounted = { root: createRoot(container), container };
  }
  const { root } = mounted;
  await act(async () => root.render(dialog(isOpen, folder)));
}

const text = (selector: string) => document.querySelector(selector)?.textContent ?? "";
const button = (title: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(title));
const problem = () => document.querySelector<HTMLTextAreaElement>("[role=dialog] textarea")!;

/** The dialog's control labelled `name` by its label element. */
function labelled(name: string): HTMLInputElement {
  const label = [...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent === name) as HTMLLabelElement | undefined;
  const found = label && document.getElementById(label.htmlFor);
  assert.ok(found, `no control named ${name}`);
  return found as HTMLInputElement;
}

function refusingInvoke() {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_presets") return [];
    if (cmd === "group_chat_seat_clis") throw new Error("no PATH");
    if (cmd === "group_chat_start") throw REFUSAL;
    if (cmd === "group_chat_live_room") return rawRoom(OPENING, RUNNING, FOLDER);
    throw new Error(`unexpected ${cmd}`);
  });
}

for (const [where, reopenIn] of [
  ["the same folder", FOLDER],
  ["another folder", OTHER],
] as const) {
  test(`a refused Start's refusal and offer are gone when the dialog opens again for ${where}, and the form is kept`, async () => {
    refusingInvoke();
    await render(true, FOLDER);
    await act(async () => typeInto(problem(), PROBLEM));
    await act(async () => button("Start Group chat")!.click());
    assert.ok(text("[role=alert]").includes("already has a live Group chat"), "the refusal shows after Start");
    assert.ok(button("Open the live Group chat") !== undefined, "the offer shows after Start");

    await render(false, FOLDER);
    await render(true, reopenIn);
    assert.equal(document.querySelector("[role=alert]") === null, true, "no refusal from the earlier Start");
    assert.equal(button("Open the live Group chat") === undefined, true, "no offer from the earlier Start");
    assert.equal(problem().value, PROBLEM, "the rest of a new team's form is kept");
  });
}

/** The controls Tab reaches in the open dialog, in order. */
function tabbable(): HTMLElement[] {
  const panel = document.querySelector<HTMLElement>("[role=dialog]")!;
  return [...panel.querySelectorAll<HTMLElement>("input, select, textarea, button, a[href]")].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0,
  );
}

/** Presses Tab, with Shift when `shift`, on the focused element, as a browser would deliver it. */
async function pressTab(shift: boolean): Promise<boolean> {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true, cancelable: true });
  await act(async () => {
    document.activeElement!.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

test("Tab from the dialog's last control goes to its first, and Shift+Tab from the first to the last", async () => {
  refusingInvoke();
  await render(true, FOLDER);
  // Start is enabled once there is a problem, so it and the refusal's offer are in the tab order
  await act(async () => typeInto(problem(), PROBLEM));
  await act(async () => button("Start Group chat")!.click());

  const controls = tabbable();
  const [first, last] = [controls[0], controls[controls.length - 1]];
  assert.ok(controls.length > 2);
  assert.equal(last.textContent, "Open the live Group chat");

  last.focus();
  assert.equal(await pressTab(false), true, "the browser's own Tab is held back");
  assert.equal(document.activeElement === first, true, "Tab from the last control goes to the first");

  assert.equal(await pressTab(true), true);
  assert.equal(document.activeElement === last, true, "Shift+Tab from the first control goes to the last");

  controls[1].focus();
  assert.equal(await pressTab(false), false, "Tab inside the dialog is left to the browser");
});

test("the dialog reads a budget by the budget editor's rule and shows its message for an amount it refuses", async () => {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_presets") return [];
    if (cmd === "group_chat_seat_clis") throw new Error("no PATH");
    throw new Error(`unexpected ${cmd}`);
  });
  await render(true, FOLDER);
  await act(async () => typeInto(problem(), PROBLEM));
  const budget = labelled("Room budget, $ (empty for No budget)");

  for (const typed of ["0.035", "1e2", "12."]) {
    const refused = parseBudgetText(typed);
    assert.equal(refused.ok, false, `the editor's rule refuses ${typed}`);
    await act(async () => typeInto(budget, typed));
    assert.equal(button("Start Group chat")!.disabled, true, `Start waits for a budget the rule refuses: ${typed}`);
    assert.ok(!refused.ok && text("[role=dialog]").includes(refused.reason), `the rule's own message for ${typed}`);
    assert.ok(!text("[role=dialog]").includes("$0.04"), "a refused amount is never shown rounded");
  }

  await act(async () => typeInto(budget, "12.50"));
  assert.equal(button("Start Group chat")!.disabled, false);
  assert.ok(text("[role=dialog]").includes("$12.50 budget"));
});
