/// <reference types="node" />
// The facts panel at a room's gate, as the stage tab draws it: the seats that sat out, the
// interjections and the token and dollar totals the room manager wrote, every value as text, and a
// list of interjections that scrolls and says how many there are. Only Tauri's `invoke` is faked.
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

async function render(raw: unknown) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw) })));
  return container;
}

const MANY = 40;

/** A room at its gate whose facts hold `MANY` interjections, a seat that sat out and an unpriced seat. */
function busyGate() {
  const raw = gateRoom("consensus");
  Object.assign(raw.gate.facts, {
    satOut: [{ seatId: "seat-2", phases: [{ phase: "proposals", round: 0 }] }],
    interjections: Array.from({ length: MANY }, (_, n) => ({ phase: "review", round: 1, text: `Note ${n + 1}: <b>keep</b> it small.` })),
    spend: { inputTokens: 1_200, outputTokens: 300, costUsd: 0.75, unpriced: [{ seatId: "seat-2", inputTokens: 100, outputTokens: 20 }] },
  });
  return raw;
}

const facts = (container: HTMLElement) => container.querySelector("[aria-label='Facts']");

test("the facts panel shows who sat out, how many interjections there were and the spend totals, as text", async () => {
  const panel = facts(await render(busyGate()));
  const text = panel?.textContent ?? "";
  assert.ok(text.includes("Sat outClaude 2, in Proposals"), text);
  assert.ok(text.includes(`Interjections${MANY}`), text);
  assert.ok(text.includes("Tokens1,200 in, 300 out"), text);
  assert.ok(text.includes("Dollars$0.75"), text);
  assert.ok(text.includes("UnpricedClaude 2, 120 tokens; not counted in the dollars"), text);
});

test("many interjections stay readable: the list scrolls, says how many there are, and draws each word for word as text", async () => {
  const list = facts(await render(busyGate()))?.querySelector("ol");
  assert.ok(list, "the interjections are listed");
  assert.equal(list.getAttribute("aria-label"), `Interjections, ${MANY}`);
  assert.equal(list.querySelectorAll("li").length, MANY);
  assert.ok(list.className.includes("overflow-y-auto") && list.className.includes("max-h-"), list.className);
  assert.equal(list.getAttribute("tabindex"), "0", "a scrolling list is reachable by keyboard");
  assert.equal(list.querySelector("b") === null, true, "an interjection is never drawn as markup");
  assert.equal(list.querySelector("li")?.textContent, "1 · For Round 1 · ReviewNote 1: <b>keep</b> it small.");
});

test("a gate with no interjections lists none, and a gate saved before Quay wrote them lists the ones in its record", async () => {
  const raw = busyGate();
  raw.gate.facts = { ...raw.gate.facts, interjections: [] } as typeof raw.gate.facts;
  assert.equal(facts(await render(raw))?.querySelector("ol") === null, true);
  act(() => mounted?.root.unmount());
  mounted?.container.remove();
  mounted = null;
  const before = gateRoom("consensus");
  (before.transcript as unknown[]).push({ kind: "interjection", atMs: 5, phase: "review", round: 1, text: "Keep it small." });
  const old = facts(await render(before));
  assert.equal(old?.querySelector("ol")?.getAttribute("aria-label"), "Interjections, 1");
  assert.equal(old?.querySelector("li")?.textContent, "1 · For Round 1 · ReviewKeep it small.");
});
