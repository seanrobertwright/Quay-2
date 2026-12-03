/// <reference types="node" />
// The shared dialog Tab trap, through a rendered dialog that uses `useDialogFocus`: a textarea is a
// control Tab reaches like any other, so Tab from it moves on in the browser's order rather than
// jumping back to the first control.
import { mount, pressTab, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, useRef } from "react";

const { useDialogFocus } = await import("./useOverlay.ts");

afterEach(unmount);

function Dialog() {
  const panel = useRef<HTMLDivElement | null>(null);
  useDialogFocus(true, panel);
  return createElement(
    "div",
    { ref: panel, role: "dialog" },
    createElement("input", { "aria-label": "Name" }),
    createElement("textarea", { "aria-label": "Message" }),
    createElement("button", { type: "button" }, "OK"),
  );
}

async function render() {
  await mount(createElement(Dialog));
}

const control = (selector: string) => document.querySelector<HTMLElement>(`[role=dialog] ${selector}`)!;

test("Tab and Shift+Tab from a dialog's textarea are left to the browser", async () => {
  await render();
  control("textarea").focus();
  assert.equal(await pressTab(false), false, "Tab from the textarea moves on to the next control");
  assert.equal(document.activeElement === control("textarea"), true);
  assert.equal(await pressTab(true), false, "Shift+Tab from the textarea moves back to the previous control");
});

test("Tab from a dialog's last control still goes to its first", async () => {
  await render();
  control("button").focus();
  assert.equal(await pressTab(false), true);
  assert.equal(document.activeElement === control("input"), true);
});
