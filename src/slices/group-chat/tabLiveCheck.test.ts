/// <reference types="node" />
// The Group chat stage tab's defects from the third round of live checks: turns held while the room
// is paused are counted as held, and a seat's own Proposals prompt is captioned as sent to that seat
// only, while a Review prompt that leaves out a seat's own objection says so. Nothing is faked: the
// tab only draws the room it is given.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { OPENING, gateRoom, rawRoom } = await import("./roomFixtures.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

async function render(raw: unknown): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, { room: parseRoom(raw) })));
  return container;
}

const paused = (turns: [string, string][]) => ({ ...rawRoom(OPENING, turns), status: "paused", pauseReason: "operator" });

test("while a room is paused its held turns are counted as held on the turns line, not as queued", async () => {
  const text =
    (
      await render(
        paused([
          ["seat-1", "queued"],
          ["seat-2", "queued"],
        ]),
      )
    ).textContent ?? "";
  assert.ok(text.includes("0 turns finishing · 2 held"), text);
  assert.ok(!text.includes("queued"), text);
  assert.ok(text.includes("Held while the room is paused"), text);
});

test("a paused room with a turn still finishing counts it finishing and the rest held", async () => {
  const text =
    (
      await render(
        paused([
          ["seat-1", "running"],
          ["seat-2", "queued"],
        ]),
      )
    ).textContent ?? "";
  assert.ok(text.includes("1 turn finishing · 1 held"), text);
});

test("a running room still counts its waiting turns as queued", async () => {
  const text =
    (
      await render(
        rawRoom(OPENING, [
          ["seat-1", "running"],
          ["seat-2", "queued"],
        ]),
      )
    ).textContent ?? "";
  assert.ok(text.includes("1 turn working · 1 queued"), text);
});

/** Opens every "Show Quay's prompt" in the tab and returns the captions of the prompts sent to one seat. */
async function seatPromptCaptions(container: HTMLElement): Promise<string[]> {
  for (const fold of [...container.querySelectorAll("button")].filter((b) => b.textContent?.startsWith("▸"))) {
    await act(async () => fold.click());
  }
  for (const show of [...container.querySelectorAll("button")].filter((b) => b.textContent === "Show Quay's prompt")) {
    await act(async () => show.click());
  }
  return [...container.querySelectorAll("p")].map((p) => p.textContent ?? "").filter((t) => t.startsWith("Sent to "));
}

test("a seat's own Proposals prompt is captioned as sent to that seat only, with no objection", async () => {
  const perspective = { kind: "prompt", atMs: 1, phase: "proposals", round: 0, seatId: "seat-1", text: "You are Security." };
  const container = await render(rawRoom([...OPENING, perspective], [["seat-1", "running"], ["seat-2", "running"]]));
  assert.deepEqual(await seatPromptCaptions(container), ["Sent to Claude 1 only."]);
});

test("a Review prompt that leaves out a seat's own objection still says so", async () => {
  const raw = gateRoom("consensus");
  const transcript = raw.transcript as { kind: string; phase?: string }[];
  const shared = transcript.findIndex((e) => e.kind === "prompt" && e.phase === "review");
  transcript.splice(shared + 1, 0, { kind: "prompt", atMs: 3, phase: "review", round: 1, seatId: "seat-2", text: "Claude 2's Review." } as never);
  const container = await render(raw);
  // At the gate the plan takes the stream's place; the Transcript switch shows the stream again.
  const transcriptSwitch = [...container.querySelectorAll("button")].find((b) => b.textContent === "Transcript");
  assert.ok(transcriptSwitch, "the gate offers its Transcript switch");
  await act(async () => transcriptSwitch.click());
  assert.deepEqual(await seatPromptCaptions(container), ["Sent to Claude 2 only, without its own objection."]);
});
