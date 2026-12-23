/// <reference types="node" />
// The New Terminal dialog (#1407) tells a screen reader that a modal opened, and what it and its
// close button are called; Escape closes it and Enter starts the terminal. It renders the real
// dialog into happy-dom.
import "../../test-support/bundlerImports.ts";
import { mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";

const { NewTerminalModal } = await import("./NewTerminalModal.tsx");

afterEach(unmount);

let closes = 0;
let spawns: string[] = [];

async function render(isOpen: boolean) {
  closes = 0;
  spawns = [];
  await mount(
    createElement(
      "div",
      null,
      createElement("input", { id: "behind", "aria-label": "Behind" }),
      createElement(NewTerminalModal, {
        isOpen,
        projectPath: "C:/repo",
        onClose: () => (closes += 1),
        onSpawn: (request) => spawns.push(request.run_kind),
      }),
    ),
  );
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

test("the open dialog is a modal named New Terminal", async () => {
  await render(true);
  assert.equal(dialog()?.getAttribute("aria-modal"), "true");
  const heading = document.getElementById(dialog()?.getAttribute("aria-labelledby") ?? "");
  assert.equal(heading?.textContent, "New Terminal");
});

test("the button named Close closes the dialog and starts nothing", async () => {
  await render(true);
  const close = document.querySelector<HTMLElement>('button[aria-label="Close"]');
  assert.equal(close === null, false, "a button is named Close");
  await act(async () => close!.click());
  assert.equal(closes, 1);
  assert.deepEqual(spawns, []);
});

async function press(key: string) {
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

test("Escape closes the dialog once and starts nothing", async () => {
  await render(true);
  await press("Escape");
  assert.equal(closes, 1);
  assert.deepEqual(spawns, []);
});

// The backdrop closes it as it does every dialog built on useOverlay.
test("a click on the backdrop closes the dialog once and starts nothing", async () => {
  await render(true);
  const backdrop = dialog()!.parentElement!;
  await act(async () => {
    backdrop.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  assert.equal(closes, 1);
  assert.deepEqual(spawns, []);
});

test("Enter starts the chosen terminal once and closes the dialog", async () => {
  await render(true);
  await press("Enter");
  assert.deepEqual(spawns, ["claude"]);
  assert.equal(closes, 1);
});

// A terminal doesn't take the focus from a text field outside its pane, so the new one could not.
test("starting a terminal leaves the focus free for it, not back in the field it came from", async () => {
  await render(false);
  document.getElementById("behind")!.focus();
  await render(true);
  await press("Enter");
  await render(false);
  assert.equal(document.activeElement === document.body, true);
});
