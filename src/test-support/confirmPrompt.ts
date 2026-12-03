/// <reference types="node" />
// Answers Quay's own confirm prompt (`askToConfirm`) in a component test, as the operator would:
// by pressing one of its buttons or Escape. Import `./dom.ts` first, as every component test does.
import assert from "node:assert/strict";
import { act } from "react";

/** The open confirm prompt, or null when none is shown. */
export function confirmPrompt(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="alertdialog"][data-confirm-prompt]');
}

/**
 * Waits for the confirm prompt, which shows once its view has loaded, and returns it. Fails when
 * none is shown after a bounded number of turns of the event loop.
 */
export async function waitForPrompt(): Promise<HTMLElement> {
  for (let turn = 0; turn < 50; turn += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const prompt = confirmPrompt();
    if (prompt) return prompt;
  }
  assert.fail("no confirm prompt is shown");
}

/**
 * Plays the part of the plugin that replaces `window.confirm` with an async function: it returns a
 * Promise, which is truthy, so a caller that still reads `window.confirm` goes ahead unasked.
 */
export function confirmReturnsPromise(): void {
  (window as unknown as { confirm: () => unknown }).confirm = () => Promise.reject(new Error("Command plugin:dialog|message not allowed by ACL"));
}

/**
 * Waits for the confirm prompt, then answers it: `true` presses its confirm button, `false` its
 * Cancel button, and `"escape"` presses Escape inside it. Resolves to the question it asked.
 */
export async function answerConfirm(answer: boolean | "escape"): Promise<string> {
  const prompt = await waitForPrompt();
  const question = prompt.querySelector("[data-confirm-question]")?.textContent ?? "";
  if (answer === "escape") {
    const target = document.activeElement instanceof HTMLElement && prompt.contains(document.activeElement) ? document.activeElement : prompt;
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
  } else {
    const button = prompt.querySelector<HTMLElement>(answer ? "[data-confirm-yes]" : "[data-confirm-no]");
    assert.ok(button, "the confirm prompt has no such button");
    await act(async () => button.click());
  }
  await act(async () => {});
  return question;
}
