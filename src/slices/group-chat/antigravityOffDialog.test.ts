/// <reference types="node" />
// The New Group chat dialog in a project whose workspace hooks or custom agents an Antigravity seat
// would load: the backend says Antigravity is off there and why, and the dialog offers it off,
// with the reason, in every CLI choice, the way it marks a CLI that isn't installed. Only Tauri's
// `invoke` is faked; which projects turn Antigravity off is the backend's business.
import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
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
const FOLDER = "E:/Projects/alpha";
const REASON = "Project has workspace hooks";

/** An operator's preset whose team runs on Antigravity. */
const ON_ANTIGRAVITY = {
  id: "custom-1",
  title: "Agy crew",
  description: "",
  seats: [
    { perspective: "Security", cli: null, flags: "" },
    { perspective: "Docs", cli: null, flags: "" },
  ],
  teamCli: "antigravity",
  teamFlags: "",
  synthesizer: { cli: null, flags: "" },
  roundCap: 2,
  turnTimeoutMinutes: 10,
  budgetUsd: 5,
};

/** Fakes the backend: every CLI installed, Antigravity off in the folder. Records each call. */
function backend() {
  const calls: { cmd: string; args: Record<string, unknown> }[] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "group_chat_seat_clis")
      return ["claude", "codex", "pig", "opencode", "antigravity"].map((id) => ({
        id,
        installed: true,
        offReason: id === "antigravity" ? REASON : null,
      }));
    if (cmd === "group_chat_presets") return [ON_ANTIGRAVITY];
    throw new Error(`no fake for ${cmd}`);
  });
  return calls;
}

async function open() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(NewGroupChatDialog, { isOpen: true, folder: FOLDER, onClose: noop, onStarted: noop })));
}

const byLabel = (name: string) => {
  const label = [...document.querySelectorAll("[role=dialog] label")].find((l) => l.textContent === name) as HTMLLabelElement;
  return document.getElementById(label.htmlFor) as HTMLSelectElement;
};
const antigravityIn = (select: HTMLSelectElement) => {
  const option = [...select.options].find((o) => o.value === "antigravity")!;
  return [option.textContent, option.disabled];
};

test("the dialog asks about its own folder, and offers Antigravity off with the reason in every CLI choice", async () => {
  const calls = backend();
  await open();

  assert.deepEqual(
    calls.filter((c) => c.cmd === "group_chat_seat_clis").map((c) => c.args),
    [{ folder: FOLDER }],
  );
  const off = [`Antigravity (${REASON})`, true];
  assert.deepEqual(antigravityIn(byLabel("Team CLI")), off);
  assert.deepEqual(antigravityIn(byLabel("Synthesizer CLI")), off);
  assert.deepEqual(antigravityIn(document.querySelector('[aria-label="CLI for seat 1"]') as HTMLSelectElement), off);
  // The other CLIs stay on
  const claude = [...byLabel("Team CLI").options].find((o) => o.value === "claude")!;
  assert.deepEqual([claude.textContent, claude.disabled], ["Claude", false]);
});

test("a preset that puts the team on Antigravity holds Start back and says why", async () => {
  backend();
  await open();
  const presetButton = [...document.querySelectorAll('[role=dialog] [aria-label="Presets"] button')].find(
    (b) => b.querySelector("b")?.textContent === "Agy crew",
  ) as HTMLButtonElement;
  await act(async () => presetButton.click());
  const problem = document.querySelector("[role=dialog] textarea") as HTMLTextAreaElement;
  await act(async () => typeInto(problem, "Pick a cache design."));

  const start = [...document.querySelectorAll("button")].find((b) => b.textContent === "Start Group chat")!;
  assert.equal(start.disabled, true);
  const why = document.getElementById(start.getAttribute("aria-describedby")!.split(" ")[1])!;
  assert.equal(why.textContent, `Antigravity can't run a seat in this folder (${REASON}): pick another team CLI.`);
});
