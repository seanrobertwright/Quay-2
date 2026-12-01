/// <reference types="node" />
// The New Group chat dialog says, in text, which Windows sandbox mode Codex seats would run under
// once a Codex seat is chosen. Only Tauri's `invoke` is faked.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { NewGroupChatDialog } = await import("./NewGroupChatDialog.tsx");

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0.0.0";

let mounted: { root: Root; container: HTMLElement } | null = null;
const userAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
  if (userAgent) Object.defineProperty(navigator, "userAgent", userAgent);
  else delete (navigator as { userAgent?: string }).userAgent;
});

/** The dialog on Windows, with the room manager reporting `mode` as the one a room started now would use. */
async function dialog(mode: unknown): Promise<HTMLElement> {
  Object.defineProperty(navigator, "userAgent", { value: WINDOWS, configurable: true });
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_codex_windows_sandbox") return mode;
    throw new Error(`unexpected ${cmd}`);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () =>
    root.render(createElement(NewGroupChatDialog, { isOpen: true, folder: "E:/Projects/alpha", onClose: () => {}, onStarted: () => {} })),
  );
  return container;
}

async function chooseCodex(container: HTMLElement) {
  const choice = container.querySelectorAll("select")[1] as HTMLSelectElement;
  await act(async () => {
    choice.value = "codex";
    choice.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

test("choosing a Codex seat says its commands can reach the network under unelevated", async () => {
  const container = await dialog("unelevated");
  assert.ok(!(container.textContent ?? "").includes("Windows sandbox"), "no line before Codex is chosen");
  await chooseCodex(container);
  const text = container.textContent ?? "";
  assert.ok(text.includes("unelevated Windows sandbox"), text);
  assert.ok(text.includes("a command they run can reach the network"), text);
});

test("choosing a Codex seat with no mode set up says Codex seats can't run commands", async () => {
  const container = await dialog(null);
  await chooseCodex(container);
  const text = container.textContent ?? "";
  assert.ok(text.includes("Codex seats can't run commands until a Windows sandbox is set up for Codex."), text);
});

test("a mode the room manager can't report says nothing of a Windows sandbox", async () => {
  const container = await dialog("elevated --x");
  await chooseCodex(container);
  assert.ok(!(container.textContent ?? "").includes("Windows sandbox"));
});
