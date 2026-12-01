/// <reference types="node" />
// The Group chat stage tab's roster rail: it lists every seat and the Synthesizer beside the
// stream, and picking a seat swaps the rail for that seat's record until the operator goes back.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { gateRoom } = await import("./roomFixtures.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

type Views = Parameters<typeof GroupChatTab>[0]["views"];

async function mount(views?: Views): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(gateRoom("noConsensus")), views })));
  // The rail sits beside the stream: at the gate, the Transcript switch brings both back
  const transcript = [...container.querySelectorAll("button")].find((b) => b.textContent === "Transcript");
  if (transcript?.getAttribute("aria-pressed") === "false") await act(async () => transcript.click());
  return container;
}

const rail = (container: HTMLElement) => container.querySelector<HTMLElement>('[aria-label="Roster"]')!;
const button = (scope: HTMLElement, name: string) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(name))!;

test("the rail lists every seat and the Synthesizer, with each state and verdict in text", async () => {
  const text = rail(await mount()).textContent ?? "";
  for (const words of ["Claude 1", "Claude 2", "Synthesizer", "Round 1: agreed", "Round 1: objected", "Done", "0 tokens · unpriced"]) {
    assert.ok(text.includes(words), `${words} in ${text}`);
  }
});

test("picking a seat swaps the rail for its record, and All seats brings the rail back with focus on that seat", async () => {
  const container = await mount();
  await act(async () => button(rail(container), "Claude 2").click());
  const record = rail(container).textContent ?? "";
  assert.ok(record.includes("Perspective: none, a generalist"), record);
  assert.ok(record.includes("Round 1 · Review"), record);
  assert.ok(record.includes("Total:"), record);
  assert.ok(!record.includes("Claude 1"), record);

  await act(async () => button(rail(container), "All seats").click());
  assert.ok((rail(container).textContent ?? "").includes("Claude 1"));
  assert.equal(document.activeElement?.textContent?.includes("Claude 2"), true);
});

test("the inspected seat is kept with the tab's view, so a tab drawn again still shows its record", async () => {
  const views: NonNullable<Views> = new Map();
  const first = await mount(views);
  await act(async () => button(rail(first), "Claude 2").click());
  act(() => mounted?.root.unmount());
  mounted?.container.remove();
  mounted = null;
  const again = await mount(views);
  assert.ok((rail(again).textContent ?? "").includes("Perspective: none, a generalist"));
});
