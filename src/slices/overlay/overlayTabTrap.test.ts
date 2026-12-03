/// <reference types="node" />
// `useOverlay` keeps Tab inside its panel while open (#985), so a modal built on it alone can't let
// Tab walk out into the page behind. Rendered in happy-dom with a button outside the overlay that
// Tab must never reach.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";

const { useOverlay, useDialogFocus } = await import("./useOverlay.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
});

/** A modal on `useOverlay`, with `useDialogFocus` on top when `withDialogFocus`, beside a button in the page behind. */
function Page({ withDialogFocus }: { withDialogFocus: boolean }) {
  const { backdropProps, panelProps } = useOverlay({ isOpen: true, onClose: () => {} });
  const unused = useRef<HTMLDivElement | null>(null);
  useDialogFocus(withDialogFocus, withDialogFocus ? panelProps.ref : unused);
  return createElement(
    "div",
    null,
    createElement("button", { type: "button" }, "Behind"),
    createElement(
      "div",
      { className: "fixed inset-0", ...backdropProps },
      createElement(
        "div",
        { ...panelProps, "aria-label": "Modal" },
        createElement("input", { "aria-label": "Name" }),
        createElement("button", { type: "button" }, "Middle"),
        createElement("button", { type: "button" }, "Last"),
      ),
    ),
  );
}

async function render(withDialogFocus = false) {
  const container = document.createElement("div");
  document.body.append(container);
  mounted = { root: createRoot(container), container };
  const { root } = mounted;
  await act(async () => root.render(createElement(Page, { withDialogFocus })));
}

/** Presses Tab, with Shift when `shift`, on the focused element; true when the trap held the browser's own Tab back. */
async function pressTab(shift: boolean): Promise<boolean> {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true, cancelable: true });
  await act(async () => {
    document.activeElement!.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

const control = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("[role=dialog] input, [role=dialog] button")].find(
    (el) => el.getAttribute("aria-label") === name || el.textContent === name,
  )!;

test("Tab from the panel's last control goes to its first", async () => {
  await render();
  control("Last").focus();
  assert.equal(await pressTab(false), true);
  assert.equal(document.activeElement === control("Name"), true);
});

test("Shift+Tab from the panel's first control goes to its last", async () => {
  await render();
  control("Name").focus();
  assert.equal(await pressTab(true), true);
  assert.equal(document.activeElement === control("Last"), true);
});

test("Tab from the panel itself, where it puts focus on open, goes to its first control", async () => {
  await render();
  assert.equal(document.activeElement?.getAttribute("role"), "dialog");
  assert.equal(await pressTab(false), true);
  assert.equal(document.activeElement === control("Name"), true);
});

test("Tab between two controls inside the panel is left to the browser", async () => {
  await render();
  control("Name").focus();
  assert.equal(await pressTab(false), false);
});

test("with useDialogFocus on the same panel, Tab and Shift+Tab still wrap once", async () => {
  await render(true);
  assert.equal(document.activeElement === control("Name"), true, "useDialogFocus starts on the first control");
  control("Last").focus();
  assert.equal(await pressTab(false), true);
  assert.equal(document.activeElement === control("Name"), true);
  assert.equal(await pressTab(true), true);
  assert.equal(document.activeElement === control("Last"), true);
});
