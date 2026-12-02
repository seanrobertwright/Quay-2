/// <reference types="node" />
// The New Group chat dialog's turn timeout follows the seats' CLIs until the operator sets it: 12
// minutes while any seat, the Synthesizer included, runs on Codex, 10 otherwise. Only Tauri's
// `invoke` is faked.
import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
import { rustConstant } from "../../test-support/rustConstant.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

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
/** The timeout the turn watch's notice says outlasts a Codex stall: the default with a Codex seat. */
const CODEX_MINUTES = String(rustConstant("group_chat/turn_watch.rs", "CODEX_STALL_OUTLASTED_MINUTES"));
/** The default the room manager fills a saved room in with: the default with no Codex seat. */
const PLAIN_MINUTES = String(rustConstant("group_chat/room.rs", "DEFAULT_TURN_TIMEOUT_MINUTES"));

/** A preset of the operator's own, on Claude, with a 20-minute turn timeout. */
const OURS = {
  id: "custom-1",
  title: "Our Review",
  description: "",
  seats: [
    { perspective: "Security", cli: null, flags: "" },
    { perspective: "Docs", cli: null, flags: "" },
  ],
  teamCli: "claude",
  teamFlags: "",
  synthesizer: { cli: null, flags: "" },
  roundCap: 2,
  turnTimeoutMinutes: 20,
  budgetUsd: 15,
};

async function open() {
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_seat_clis") return ["claude", "codex", "pig", "opencode", "antigravity"].map((id) => ({ id, installed: true }));
    if (cmd === "group_chat_presets") return [OURS];
    if (cmd === "group_chat_codex_windows_sandbox") return null;
    throw new Error(`no fake for ${cmd}`);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(NewGroupChatDialog, { isOpen: true, folder: "E:/Projects/alpha", onClose: noop, onStarted: noop })));
}

const byLabel = <T extends HTMLElement>(name: string) => {
  const label = [...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent === name) as HTMLLabelElement;
  return document.getElementById(label.htmlFor) as T;
};
const timeout = () => byLabel<HTMLInputElement>("Turn timeout, minutes (2 to 30)").value;
const seatCli = (n: number) => document.querySelector(`[role=dialog] [aria-label="CLI for seat ${n}"]`) as HTMLSelectElement;

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

test("an untouched turn timeout moves to the Codex default while a seat is on Codex, and back when none is", async () => {
  await open();
  assert.equal(timeout(), PLAIN_MINUTES);
  await choose(seatCli(2), "codex");
  assert.equal(timeout(), CODEX_MINUTES);
  await choose(seatCli(2), "team");
  assert.equal(timeout(), PLAIN_MINUTES);
});

test("a Synthesizer or a team CLI on Codex counts as a Codex seat", async () => {
  await open();
  await choose(byLabel<HTMLSelectElement>("Synthesizer CLI"), "codex");
  assert.equal(timeout(), CODEX_MINUTES);
  await choose(byLabel<HTMLSelectElement>("Synthesizer CLI"), "team");
  await choose(byLabel<HTMLSelectElement>("Team CLI"), "codex");
  assert.equal(timeout(), CODEX_MINUTES);
  await choose(byLabel<HTMLSelectElement>("Team CLI"), "pig");
  assert.equal(timeout(), PLAIN_MINUTES);
});

test("a turn timeout the operator typed doesn't move when a Codex seat is added or removed", async () => {
  await open();
  await act(async () => typeInto(byLabel<HTMLInputElement>("Turn timeout, minutes (2 to 30)"), "15"));
  await choose(seatCli(1), "codex");
  assert.equal(timeout(), "15");
  await choose(seatCli(1), "team");
  assert.equal(timeout(), "15");
});

test("a preset's turn timeout doesn't move when a Codex seat is added", async () => {
  await open();
  const apply = [...document.querySelectorAll("[role=dialog] button")].find((b) => b.querySelector("b")?.textContent === "Our Review") as HTMLButtonElement;
  await act(async () => apply.click());
  assert.equal(timeout(), "20");
  await choose(seatCli(1), "codex");
  assert.equal(timeout(), "20");
});
