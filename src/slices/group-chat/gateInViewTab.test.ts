/// <reference types="node" />
// The gate keeps its actions and the handoff picker in view and the keyboard in its place: the
// action bar sits outside the part that scrolls, the picker opens in the bar's place with focus on
// it, a reason every off action shares is said once, the plan scrolls from the keyboard, and focus
// never drops to the page body. Only Tauri's `invoke` and the workspace's terminal hooks are faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { deadlockGateRoom, gateRoom } = await import("./roomFixtures.ts");
const { NO_LAUNCH_PROMPT } = await import("./handoffView.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

const HANDOFF = {
  terminalNames: new Map<string, string>(),
  terminalSize: () => ({ cols: 120, rows: 30 }),
  onOpened: () => {},
  onShow: () => {},
};

async function render(raw: unknown, handoff: typeof HANDOFF | undefined = HANDOFF) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw), handoff })));
  return container;
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);

async function click(target: HTMLElement | undefined | null) {
  assert.ok(target, "the control is there");
  await act(async () => target.click());
}

test("a seat that can't take the handoff says why in the picker while another seat is selected", async () => {
  fakeInvoke(async () => null);
  const raw = gateRoom("consensus");
  const tab = await render({ ...raw, seats: [raw.seats[0], { ...raw.seats[1], name: "Antigravity 1", cli: "antigravity" }] });
  await click(button(tab, "Approve and start work"));
  const select = [...tab.querySelectorAll("select")].find((s) => s.labels?.[0]?.textContent === "Resume the session of");
  assert.equal(select?.value, "synthesizer", "another seat is selected");
  const off = [...(select?.options ?? [])].find((option) => option.disabled);
  assert.equal(off?.textContent?.startsWith("Antigravity 1"), true);
  const reasons = tab.querySelector("[aria-label=\"Seats that can't take the handoff\"]");
  assert.equal(reasons?.textContent?.includes(`Antigravity 1 (Antigravity): ${NO_LAUNCH_PROMPT}`), true, reasons?.textContent ?? "no list of off seats");
  const describedBy = (select?.getAttribute("aria-describedby") ?? "").split(" ");
  assert.equal(reasons !== null && describedBy.includes(reasons.id), true, "the seat choice refers to the reasons");
});

/** Whether `element` scrolls its content: its classes give it an auto or scroll overflow. */
const scrolls = (element: Element) => /(^|\s)overflow(-y)?-(auto|scroll)(\s|$)/.test(element.getAttribute("class") ?? "");
function ancestors(element: Element | null): Element[] {
  const out: Element[] = [];
  for (let at = element?.parentElement ?? null; at; at = at.parentElement) out.push(at);
  return out;
}
const gateBar = (container: HTMLElement) => container.querySelector("[data-gate-bar]");

for (const [name, raw] of [
  ["Consensus", () => gateRoom("consensus")],
  ["No-consensus", () => deadlockGateRoom()],
] as const) {
  test(`at a ${name} gate the action bar is outside the part that scrolls, and nothing of it is drawn below the bar`, async () => {
    fakeInvoke(async () => null);
    const tab = await render(raw());
    const bar = gateBar(tab);
    assert.equal(bar !== null, true, "the bar is there");
    assert.equal(ancestors(bar).some(scrolls), false, "no element around the bar scrolls");
    const plan = tab.querySelector("[aria-label='Gate plan'], [aria-label='Leading draft']");
    const scroller = ancestors(plan).find(scrolls);
    assert.equal(scroller !== undefined, true, "the plan scrolls");
    assert.equal(Boolean(scroller && bar && scroller.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING), true, "the bar comes after the scrolling part");
    assert.equal(scroller?.contains(bar ?? null), false);
    assert.equal(bar?.nextElementSibling === null && bar?.parentElement?.nextElementSibling === null, true, "the bar ends the gate");
  });
}

test("the plan's scrolling area is in the tab order, has a name and shows a focus mark", async () => {
  fakeInvoke(async () => null);
  const tab = await render(gateRoom("consensus"));
  const scroller = ancestors(tab.querySelector("[aria-label='Gate plan']")).find(scrolls) as HTMLElement | undefined;
  assert.equal(scroller?.tabIndex, 0);
  assert.equal((scroller?.getAttribute("aria-label") ?? "").length > 0, true, "it has a name");
  assert.equal(/focus-visible:(outline|ring)/.test(scroller?.getAttribute("class") ?? ""), true, "it shows a focus mark");
});

const scrollingPart = (container: HTMLElement) => container.querySelector("[data-gate-scroller]");
const focused = () => document.activeElement as HTMLElement | null;
const radioLabel = (element: HTMLElement | null) => (element?.tagName === "INPUT" ? ((element as HTMLInputElement).labels?.[0]?.textContent ?? "") : "");

test("Approve and start work opens the handoff picker in the bar's place with focus on its first control, and Back gives focus to Approve and start work", async () => {
  fakeInvoke(async () => null);
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Approve and start work"));
  const picker = tab.querySelector("[data-gate-picker]");
  assert.equal(picker !== null && scrollingPart(tab)?.contains(picker) === false, true, "the picker is outside the part that scrolls");
  assert.equal(ancestors(picker).some(scrolls), false, "and nothing around it scrolls");
  assert.equal(picker?.contains(focused()), true, "focus is in the picker");
  assert.equal(radioLabel(focused()).startsWith("Run in one terminal"), true, "on its first control");

  await click(button(tab, "Back"));
  assert.equal(focused()?.textContent === "Approve and start work", true, "focus is on Approve and start work");
});

test("after Approve as edited focus is in the picker, and its Back gives focus to Approve and start work", async () => {
  fakeInvoke(async () => gateRoom("consensus"));
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Edit"));
  await click(button(tab, "Approve as edited"));
  assert.equal(radioLabel(focused()).startsWith("Run in one terminal"), true, "focus is on the picker's first control");
  await click(button(tab, "Back"));
  assert.equal(focused()?.textContent === "Approve and start work", true, "focus is on Approve and start work");
});

test("Save plan, Discard and Another round give focus to the confirmation that opened in the bar, and its Cancel gives it back", async () => {
  fakeInvoke(async () => null);
  const tab = await render(gateRoom("consensus"));
  const cases: [string, (element: HTMLElement | null) => boolean][] = [
    ["Save plan", (element) => element?.getAttribute("aria-label") === "Confirm save plan"],
    ["Discard", (element) => element?.getAttribute("aria-label") === "Confirm discard"],
    ["Another round", (element) => element?.tagName === "TEXTAREA" && (element as HTMLTextAreaElement).labels?.[0]?.textContent === "What should change?"],
  ];
  for (const [action, isConfirmation] of cases) {
    await click(button(tab, action));
    assert.equal(isConfirmation(focused()), true, `${action}: focus is on its confirmation`);
    assert.equal(gateBar(tab)?.contains(focused()), true, `${action}: in the bar`);
    await click(button(tab, "Cancel"));
    assert.equal(focused()?.textContent === action, true, `${action}: Cancel gives focus back to it`);
  }
});
