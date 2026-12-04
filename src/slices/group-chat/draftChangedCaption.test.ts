/// <reference types="node" />
// A Synthesis card's "changed since round" caption on the stage tab: it shows only while a
// highlighted change is in view, and when the changes are all in the sections folded away, the
// control that unfolds them says the changes are inside.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { draftEntry, gateRoom, plan, USAGE } = await import("./roomFixtures.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

/** A room at its gate after round 2, whose round 1 draft had `round1Plan`. */
async function render(round1Plan: string) {
  const raw = gateRoom("noConsensus", "atTheGate", 2);
  (raw.transcript as unknown[]).splice(2, 0, { kind: "draft", atMs: 3, round: 1, seatId: "synthesizer", plan: round1Plan, disagreements: "", usage: USAGE });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw) })));
  await act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Transcript")?.click());
  const card = [...container.querySelectorAll("[data-card]")].find((c) => c.querySelector("[data-card-title]")?.textContent === "Round 2 · Synthesis");
  assert.ok(card, "the round 2 Synthesis card is there");
  return card;
}

const caption = (card: Element) => [...card.querySelectorAll("p")].some((p) => p.textContent === "Highlighted: changed since round 1.");
const toggle = (card: Element) => [...card.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Show all six sections") || b.textContent?.startsWith("Show the lead"));

test("with the only change in a folded section, there is no caption, and the control that unfolds it says changes are inside", async () => {
  const card = await render(plan().replace("## Rationale\n\nr", "## Rationale\n\nAn older reason."));
  assert.equal(caption(card), false, "no caption while no highlight is in view");
  assert.equal(card.querySelector("mark") === null, true);
  assert.equal(toggle(card)?.textContent, "Show all six sections, with changes since round 1");

  await act(async () => toggle(card)?.click());
  assert.equal(caption(card), true, "the caption shows once the highlight is in view");
  assert.equal(card.querySelector("mark")?.closest("div")?.querySelector("h4")?.textContent, "Rationale", "the change is highlighted in Rationale");
  assert.equal(toggle(card)?.textContent, "Show the lead sections only");
});

test("with a change in a lead section, the caption shows and the control says nothing of changes", async () => {
  const card = await render(draftEntry(1, "Cache the lockfile.").plan);
  assert.equal(caption(card), true);
  assert.equal(toggle(card)?.textContent, "Show all six sections");
});
