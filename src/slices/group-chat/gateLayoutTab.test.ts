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
