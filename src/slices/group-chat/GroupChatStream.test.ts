/// <reference types="node" />
// The stage tab's stream as the operator sees it: phase cards that open and fold, tiles that open
// in place, Quay's prompt behind a toggle, and view state that lasts while the tab is open.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { GroupChatTab } = await import("./GroupChatTab.tsx");
const { parseRoom } = await import("./roomTypes.ts");
const { draftEntry, gateRoom, OPENING, PROMPT, rawRoom, replyEntry, satOutEntries } = await import("./roomFixtures.ts");

type TabProps = Parameters<typeof GroupChatTab>[0];

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

async function render(props: TabProps) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(GroupChatTab, props)));
  return container;
}

const rerender = (props: TabProps) => act(async () => mounted!.root.render(createElement(GroupChatTab, props)));

/** The header button of the card titled `title`. */
const cardButton = (title: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("[data-card] > h3 > button")].find((b) => b.querySelector("[data-card-title]")?.textContent === title)!;
const cardOf = (title: string) => cardButton(title).closest("[data-card]")!;
const buttonIn = (scope: ParentNode, name: string) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(name));
/** At the gate, the Transcript switch brings the stream back in the gate's place. */
const showTranscript = () => act(async () => buttonIn(document, "Transcript")!.click());

/** A room in round 2's Synthesis, with round 1 behind it. */
function midRoom() {
  const raw = gateRoom("noConsensus");
  (raw.transcript as unknown[]).push({ kind: "prompt", atMs: 5, phase: "synthesis", round: 2, seatId: null, text: "Draft again." });
  return parseRoom({ ...raw, gate: null, status: "running", phase: "synthesis", round: 2, turns: [{ seatId: "synthesizer", state: "running", verdict: null }] });
}

test("the running card and the latest draft are open, a finished card folds to its summary, and any card opens or folds", async () => {
  await render({ room: midRoom() });
  assert.equal(cardButton("Round 2 · Synthesis").getAttribute("aria-expanded"), "true");
  assert.equal(cardButton("Round 1 · Synthesis").getAttribute("aria-expanded"), "true");
  const proposals = cardButton("Proposals");
  assert.equal(proposals.getAttribute("aria-expanded"), "false");
  assert.ok(proposals.textContent?.includes("2 proposals"), "a folded card shows its summary");
  assert.equal(document.getElementById(proposals.getAttribute("aria-controls")!)?.hidden ?? true, true);

  await act(async () => proposals.click());
  assert.equal(cardButton("Proposals").getAttribute("aria-expanded"), "true");
  assert.ok(cardOf("Proposals").textContent?.includes("Claude 1"));
  await act(async () => cardButton("Round 2 · Synthesis").click());
  assert.equal(cardButton("Round 2 · Synthesis").getAttribute("aria-expanded"), "false");
});

test("a working seat shows its state in words with a thinking orb", async () => {
  await render({ room: midRoom() });
  const running = cardOf("Round 2 · Synthesis");
  assert.ok(running.textContent?.includes("Working"));
  assert.ok(running.querySelector("[data-orb]"), "a thinking orb shows while the seat works");
});

test("opening a tile shows the whole reply in place with its verdict line, time, tokens and dollars", async () => {
  await render({ room: parseRoom(gateRoom("noConsensus")) });
  await showTranscript();
  await act(async () => cardButton("Round 1 · Review").click());
  const review = cardOf("Round 1 · Review");
  assert.ok(review.textContent?.includes("1 agree · 1 object · 0 sat out"));
  assert.ok(review.textContent?.includes("No consensus"));
  const tiles = [...review.querySelectorAll<HTMLButtonElement>("[data-tile]")];
  assert.deepEqual(tiles.map((t) => t.textContent?.includes("Object")), [true, false], "objections come first");

  await act(async () => tiles[0].click());
  assert.equal(tiles[0].getAttribute("aria-expanded"), "true");
  const detail = document.getElementById(tiles[0].getAttribute("aria-controls")!)!;
  const said = detail.textContent ?? "";
  for (const part of ["No tests.", "VERDICT: OBJECT", "12 tokens", "$0.01"]) assert.ok(said.includes(part), part);
});

test("a reply over twice its cap marks where Quay cut the copy it shared", async () => {
  const long = Array.from({ length: 1001 }, (_, i) => `w${i + 1}`).join(" ");
  await render({ room: parseRoom(rawRoom([...OPENING, replyEntry("seat-1", long)], [["seat-2", "running"]])) });
  const tile = cardOf("Proposals").querySelector<HTMLButtonElement>("[data-tile]")!;
  await act(async () => tile.click());
  const detail = document.getElementById(tile.getAttribute("aria-controls")!)!;
  assert.ok(detail.textContent?.includes("Quay cut the copy it shared with the other agents here"));
  assert.ok(detail.textContent?.includes("w1001"), "the whole reply shows");
});

test("Quay's prompt is folded behind Show Quay's prompt", async () => {
  await render({ room: parseRoom(rawRoom(OPENING, [["seat-1", "running"]])) });
  const card = cardOf("Proposals");
  assert.ok(!card.textContent?.includes(PROMPT));
  const show = buttonIn(card, "Show Quay's prompt")!;
  assert.equal(show.getAttribute("aria-expanded"), "false");
  await act(async () => show.click());
  assert.ok(cardOf("Proposals").textContent?.includes(PROMPT));
});

test("a draft shows Agreed approach and Work breakdown first, the rest behind Show all six sections, its open disagreements, and what changed", async () => {
  const raw = gateRoom("noConsensus", "atTheGate", 2);
  (raw.transcript as unknown[]).splice(2, 0, draftEntry(1, "Cache the lockfile."));
  await render({ room: parseRoom(raw) });
  await showTranscript();
  const card = () => cardOf("Round 2 · Synthesis");
  assert.equal(cardButton("Round 2 · Synthesis").getAttribute("aria-expanded"), "true");
  const headings = () => [...card().querySelectorAll("h4")].map((h) => h.textContent);
  assert.deepEqual(headings(), ["Agreed approach", "Work breakdown", "Open disagreements"]);
  assert.ok(card().querySelector("mark")?.textContent?.includes("Cache the index."), "what changed is marked");
  assert.ok(card().textContent?.includes("Changed since round 1"));
  await act(async () => buttonIn(card(), "Show all six sections")!.click());
  assert.deepEqual(headings(), ["Problem", "Agreed approach", "Rationale", "Work breakdown", "Risks and open questions", "Reservations", "Open disagreements"]);
});

test("replies are drawn as text, never as markup", async () => {
  await render({ room: parseRoom(rawRoom([...OPENING, replyEntry("seat-1", "<b>Bold</b> [x](javascript:alert(1)) <a href='javascript:x'>y</a>")], [])) });
  const tile = cardOf("Proposals").querySelector<HTMLButtonElement>("[data-tile]")!;
  await act(async () => tile.click());
  assert.ok(cardOf("Proposals").textContent?.includes("<b>Bold</b>"));
  assert.equal(cardOf("Proposals").querySelector("b, a") === null, true);
});

test("a sat-out seat shows as a notice between cards", async () => {
  await render({ room: parseRoom(rawRoom([...OPENING, ...satOutEntries("seat-1", "It timed out.")], [["seat-1", "satOut"], ["seat-2", "running"]])) });
  const notes = [...document.querySelectorAll("[data-notice]")].map((n) => n.textContent);
  assert.deepEqual(notes, ["Claude 1 sat out Proposals: It timed out."]);
});

test("a new reply is announced politely and focus stays where it was", async () => {
  const first = parseRoom(rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "running"]]));
  await render({ room: first });
  const focused = cardButton("Proposals");
  focused.focus();
  await rerender({ room: parseRoom(rawRoom([...OPENING, replyEntry("seat-2", "Mine.")], [["seat-1", "running"], ["seat-2", "answered"]])) });
  const live = document.querySelector("[aria-live=polite]");
  assert.equal(live?.textContent, "Claude 2 answered Proposals.");
  assert.equal(document.activeElement === cardButton("Proposals"), true);
});

test("view state lasts while the tab is open, and a reopened tab opens where the room is now", async () => {
  const views = new Map();
  await render({ room: midRoom(), views });
  await act(async () => cardButton("Proposals").click());
  await rerender({ room: midRoom(), views });
  assert.equal(cardButton("Proposals").getAttribute("aria-expanded"), "true", "a change to the room keeps what the operator opened");

  // The tab unmounts while another folder is selected, then shows again
  act(() => mounted!.root.unmount());
  mounted!.container.remove();
  mounted = null;
  await render({ room: midRoom(), views });
  assert.equal(cardButton("Proposals").getAttribute("aria-expanded"), "true");

  // Closing the tab forgets its view: reopened, it opens at the room as it is now
  act(() => mounted!.root.unmount());
  mounted!.container.remove();
  mounted = null;
  await render({ room: midRoom(), views: new Map() });
  assert.equal(cardButton("Proposals").getAttribute("aria-expanded"), "false");
});

test("ids in two tabs side by side never clash, and every button has a name", async () => {
  const container = await render({ room: midRoom() });
  const second = document.createElement("div");
  document.body.append(second);
  const root = createRoot(second);
  await act(async () => root.render(createElement(GroupChatTab, { room: midRoom() })));
  const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  const unnamed = [...container.querySelectorAll("button")].filter((b) => !(b.getAttribute("aria-label") || b.textContent?.trim()));
  assert.equal(unnamed.length, 0);
  act(() => root.unmount());
  second.remove();
});

test("a debate room's Synthesis 1 card draws Debate outcome under Open disagreements as plain text with Quay's no-reply line", async () => {
  const raw = rawRoom(
    [
      ...OPENING,
      { kind: "prompt", atMs: 2, phase: "debate", round: 0, seatId: "seat-1", text: "Debate." },
      { kind: "reply", atMs: 3, phase: "debate", round: 0, seatId: "seat-1", text: "## To Claude 2\n\n- Objection: slow.", truncated: false, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.01 }, verdict: null, to: ["Claude 2"] },
      { ...draftEntry(1, "Cache the index."), debateOutcome: "Changed the draft:\n- Added <b>retry</b> (Claude 1)" },
    ],
    [["seat-1", "running"]],
  );
  raw.setup = { ...raw.setup, debate: true } as typeof raw.setup;
  await render({ room: parseRoom({ ...raw, phase: "review", round: 1 }) });
  const card = cardOf("Round 1 · Synthesis");
  const headings = [...card.querySelectorAll("h4")].map((h) => h.textContent);
  assert.deepEqual(headings, ["Agreed approach", "Work breakdown", "Open disagreements", "Debate outcome"]);
  assert.ok(card.textContent?.includes("Added <b>retry</b> (Claude 1)"));
  assert.ok(card.textContent?.includes("No Debate reply from Claude 2."));
  assert.equal(card.querySelector("b") === null, true, "Debate outcome is plain text, never markup");
});
