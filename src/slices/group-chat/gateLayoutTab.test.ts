/// <reference types="node" />
// The gate as the stage tab lays it out: in place of the stream, with a Plan and Transcript switch,
// the plan on the left and the facts panel on the right, the actions pinned along the bottom, and at
// a No-consensus gate a row of option cards above the plan. Only Tauri's `invoke` is faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { deadlockGateRoom, gateRoom, OPENING, rawRoom, replyEntry } = await import("./roomFixtures.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

async function render(raw: unknown) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw) })));
  return container;
}

async function rerender(raw: unknown) {
  assert.ok(mounted);
  const { root } = mounted;
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw) })));
}

const button = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);
const stream = (container: HTMLElement) => container.querySelector("[aria-label='Group chat stream']");

async function click(target: HTMLElement | undefined | null) {
  assert.ok(target, "the control is there");
  await act(async () => target.click());
}

test("at the gate the plan takes the stream's place, and the Plan and Transcript switch brings the stream back", async () => {
  fakeInvoke(async () => null);
  const tab = await render(gateRoom("consensus"));
  assert.equal(stream(tab) === null, true, "the stream is not drawn under the gate");
  assert.equal(tab.querySelector("[aria-label='Roster']") === null, true, "the gate takes the roster rail's place too");
  assert.equal(button(tab, "Plan")?.getAttribute("aria-pressed"), "true");
  assert.equal(button(tab, "Transcript")?.getAttribute("aria-pressed"), "false");

  await click(button(tab, "Transcript"));
  assert.equal(stream(tab) !== null, true, "the stream is back");
  assert.equal(tab.querySelector("[aria-label='Gate plan']") === null, true, "the gate gives way to the stream");
  assert.equal(button(tab, "Transcript")?.getAttribute("aria-pressed"), "true");
  assert.equal(tab.querySelector("[aria-label='Roster']") !== null, true, "the roster rail is back beside the stream");

  await click(button(tab, "Plan"));
  assert.equal(stream(tab) === null, true);
  assert.equal(tab.querySelector("[aria-label='Gate plan']") !== null, true);
});

test("a room with no gate has no Plan and Transcript switch", async () => {
  fakeInvoke(async () => null);
  const tab = await render(rawRoom([...OPENING, replyEntry("seat-1", "Hi.")], [["seat-1", "answered"]]));
  assert.equal(stream(tab) !== null, true);
  assert.equal(button(tab, "Transcript") === undefined, true);
});

test("the gate plan fills the left with all six sections, and the facts panel sits on the right, headed as written by Quay", async () => {
  fakeInvoke(async () => null);
  const tab = await render(gateRoom("consensus"));
  const planRegion = tab.querySelector("[aria-label='Gate plan']");
  assert.equal(planRegion !== null, true);
  const headings = [...(planRegion?.querySelectorAll("h3") ?? [])].map((h) => h.textContent);
  assert.deepEqual(headings, ["Problem", "Agreed approach", "Rationale", "Work breakdown", "Risks and open questions", "Reservations"]);
  assert.equal(planRegion?.textContent?.includes("Cache the index."), true, "the plan is drawn word for word");
  const facts = tab.querySelector("[aria-label='Facts']");
  assert.equal(facts?.querySelector("h3")?.textContent, "Facts · written by Quay, not by a model");
  assert.equal(facts?.textContent?.includes("Rounds run"), true);
  assert.equal(Boolean(planRegion && facts && planRegion.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING), true, "the plan comes first, on the left");
});

const bar = (container: HTMLElement) => container.querySelector<HTMLElement>("[aria-label='Gate actions']");
const namesIn = (scope: HTMLElement | null) => [...(scope?.querySelectorAll("button") ?? [])].map((b) => b.textContent);

test("the five actions are pinned along the bottom, under the plan and the facts", async () => {
  fakeInvoke(async () => null);
  const tab = await render(gateRoom("consensus"));
  assert.deepEqual(namesIn(bar(tab)), ["Approve and start work", "Edit", "Another round", "Save plan", "Discard"]);
  const facts = tab.querySelector("[aria-label='Facts']");
  assert.equal(Boolean(facts && bar(tab) && facts.compareDocumentPosition(bar(tab)!) & Node.DOCUMENT_POSITION_FOLLOWING), true, "the bar comes after the facts");
  assert.equal(bar(tab)?.closest("[data-gate-bar]")?.className.includes("sticky"), true, "the bar stays pinned while the plan scrolls");
});

test("Save plan and Discard confirm in the action bar itself, and Cancel brings the actions back", async () => {
  fakeInvoke(async () => null);
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Discard"));
  assert.deepEqual(namesIn(bar(tab)), ["Discard room", "Cancel"]);
  assert.equal(bar(tab)?.textContent?.includes("It ends as Discarded"), true);
  await click(button(tab, "Cancel"));
  await click(button(tab, "Save plan"));
  assert.deepEqual(namesIn(bar(tab)), ["Save plan…", "Cancel"]);
  await click(button(tab, "Cancel"));
  assert.deepEqual(namesIn(bar(tab)), ["Approve and start work", "Edit", "Another round", "Save plan", "Discard"]);
});

test("an action that is off shows its reason beside it", async () => {
  fakeInvoke(async () => null);
  const tab = await render({ ...gateRoom("consensus"), budgetReached: true });
  const another = button(tab, "Another round");
  assert.equal(another?.disabled, true);
  const reason = document.getElementById(another?.getAttribute("aria-describedby") ?? "");
  assert.equal(reason?.textContent?.includes("reached its budget"), true, "the reason is tied to the button");
  assert.equal(reason?.parentElement === another?.parentElement, true, "and sits beside it");
});

test("Edit shows the Markdown editor with Approve as edited, Send to Review and Cancel in the action bar", async () => {
  fakeInvoke(async () => null);
  const tab = await render(gateRoom("consensus"));
  await click(button(tab, "Edit"));
  const editor = () => [...tab.querySelectorAll("textarea")].find((area) => area.labels?.[0]?.textContent === "Edit the plan in Markdown");
  assert.equal(editor() !== undefined, true, "the editor has a programmatic label");
  assert.deepEqual(namesIn(tab.querySelector<HTMLElement>("[aria-label='Edit actions']")), ["Approve as edited", "Send to Review", "Cancel"]);
  assert.equal(bar(tab) === null, true, "the five actions give way to the edit's own");
  await click(button(tab, "Cancel"));
  // Cancel first saves what was typed with the room, then closes the editor
  await act(async () => undefined);
  assert.equal(editor() === undefined, true, "the editor is closed");
  assert.deepEqual(namesIn(bar(tab)), ["Approve and start work", "Edit", "Another round", "Save plan", "Discard"]);
});

test("a No-consensus gate adds a row of option cards above the plan, each with its backers, and the open objections word for word", async () => {
  fakeInvoke(async () => null);
  const tab = await render(deadlockGateRoom());
  const row = tab.querySelector<HTMLElement>("[role='radiogroup']");
  assert.equal(row?.getAttribute("aria-label"), "Pick the plan the actions apply to");
  const cards = [...(row?.querySelectorAll<HTMLInputElement>("input[type=radio]") ?? [])];
  assert.deepEqual(
    cards.map((radio) => radio.labels?.[0]?.textContent),
    ["The leading draft", "Option 1: Rebuild nightly", "Option 2: Shard the cache"],
  );
  const described = cards.map((radio) => document.getElementById(radio.getAttribute("aria-describedby") ?? "")?.textContent ?? "");
  assert.equal(described[0].includes("Backed by Claude 1"), true, described[0]);
  assert.equal(described[2].includes("Backed by Claude 1, Claude 2"), true, described[2]);
  const planRegion = tab.querySelector("[aria-label='Leading draft']");
  assert.equal(Boolean(row && planRegion && row.compareDocumentPosition(planRegion) & Node.DOCUMENT_POSITION_FOLLOWING), true, "the cards sit above the plan");
  const objections = tab.querySelector("[aria-label='Open objections']");
  assert.equal(objections?.textContent?.includes("No tests. <b>Really</b>."), true, "objections are drawn word for word, as text");
  assert.equal(objections?.querySelector("b") === null, true);
  assert.equal(button(tab, "Edit")?.disabled, true, "the actions are off until a card is picked");
});

test("reaching the gate is announced through a live region", async () => {
  fakeInvoke(async () => null);
  const tab = await render({ ...gateRoom("consensus"), status: "running", gate: null });
  const region = () => tab.querySelector("[data-gate-announcement]");
  assert.equal(region()?.getAttribute("aria-live"), "polite", "the region is there before the gate is reached");
  assert.equal(region()?.textContent, "");
  await rerender(gateRoom("consensus"));
  assert.equal(region()?.textContent, "The room reached its gate: Consensus. Nothing starts until you pick an action.");
  await rerender(deadlockGateRoom());
  assert.equal(region()?.textContent, "The room reached its gate: No consensus. Pick the leading draft or an option, then an action.");
});

test("after handoff the gate header reads as the approved plan", async () => {
  fakeInvoke(async () => null);
  const tab = await render({ ...gateRoom("consensus"), status: "handedOff" });
  assert.equal(tab.querySelector("h2")?.textContent, "Approved plan");
  assert.equal(bar(tab) === null, true, "a handed-off room offers no gate action");
});

test("every control at the gate has a name, every input a programmatic label, and ids in two gates side by side never clash", async () => {
  fakeInvoke(async () => null);
  const tab = await render(deadlockGateRoom());
  const second = document.createElement("div");
  document.body.append(second);
  const other = createRoot(second);
  await act(async () => other.render(createElement(GroupChatTab, { room: parseRoom(deadlockGateRoom()) })));
  try {
    for (const scope of [tab, second]) {
      for (const control of scope.querySelectorAll("button")) assert.notEqual((control.getAttribute("aria-label") ?? control.textContent ?? "").trim(), "");
      for (const input of scope.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
        assert.equal((input.labels?.length ?? 0) > 0 || input.hasAttribute("aria-label"), true, `${input.type} is labelled`);
      }
    }
    const ids = [...document.querySelectorAll("[id]")].map((element) => element.id);
    assert.equal(new Set(ids).size, ids.length, "no id is used twice");
    const radios = [...tab.querySelectorAll<HTMLInputElement>("input[type=radio]")];
    assert.equal(new Set(radios.map((radio) => radio.name)).size, 1, "the cards are one radio group, so the arrow keys move between them");
    assert.equal(radios.some((radio) => second.querySelector(`input[name="${radio.name}"]`) !== null), false);
  } finally {
    act(() => other.unmount());
    second.remove();
  }
});
