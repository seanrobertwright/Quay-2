/// <reference types="node" />
// Quay's own confirm prompt (#1008), which every confirm and notice in the app goes through: it is
// named by its question, reachable from the keyboard, and Escape declines. Rendered into happy-dom.
import "../../test-support/dom.ts";
import { answerConfirm, confirmPrompt } from "../../test-support/confirmPrompt.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act } from "react";

const { askToConfirm, showNotice } = await import("./confirmPrompt.tsx");

afterEach(() => {
  document.body.innerHTML = "";
});

const QUESTION = { question: 'Remove project "beta"? Any active terminals in this project will be closed.', confirmLabel: "Remove project", destructive: true };

/** An opener with focus, as the button that asked would have it. */
function focusedOpener(): HTMLButtonElement {
  const opener = document.createElement("button");
  opener.textContent = "Remove workspace beta";
  document.body.append(opener);
  opener.focus();
  return opener;
}

test("the prompt is named by its question, and focus starts on the button that declines", async () => {
  const answer = askToConfirm(QUESTION);
  await act(async () => {});
  const prompt = confirmPrompt();
  assert.ok(prompt);
  const name = document.getElementById(prompt.getAttribute("aria-labelledby") ?? "")?.textContent;
  assert.equal(name, QUESTION.question);
  assert.equal(prompt.getAttribute("aria-modal"), "true");
  assert.equal(document.activeElement?.textContent, "Cancel");
  assert.equal(prompt.contains(document.activeElement), true);
  await answerConfirm(false);
  assert.equal(await answer, false);
});

test("Tab moves between its buttons and stays inside it", async () => {
  void askToConfirm(QUESTION);
  await act(async () => {});
  const tab = (shiftKey: boolean) =>
    act(() => void document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true })));
  // From the last button Tab wraps to the first; Shift+Tab from the first wraps to the last.
  tab(true);
  assert.equal(document.activeElement?.textContent, "Remove project");
  tab(false);
  assert.equal(document.activeElement?.textContent, "Cancel");
  await answerConfirm(false);
});

test("Escape declines, closes the prompt and gives focus back to what asked", async () => {
  const opener = focusedOpener();
  const answer = askToConfirm(QUESTION);
  await answerConfirm("escape");
  assert.equal(await answer, false);
  assert.equal(confirmPrompt() === null, true);
  assert.equal(document.activeElement === opener, true);
});

test("the confirm button confirms, and gives focus back to what asked", async () => {
  const opener = focusedOpener();
  const answer = askToConfirm(QUESTION);
  await answerConfirm(true);
  assert.equal(await answer, true);
  assert.equal(confirmPrompt() === null, true);
  assert.equal(document.activeElement === opener, true);
});

test("a notice shows its message with only OK, and resolves once dismissed", async () => {
  let dismissed = false;
  void showNotice("Couldn't start lril-implement: no project").then(() => (dismissed = true));
  await act(async () => {});
  const prompt = confirmPrompt();
  assert.ok(prompt);
  assert.deepEqual([...prompt.querySelectorAll("button")].map((b) => b.textContent), ["OK"]);
  assert.equal(await answerConfirm(true), "Couldn't start lril-implement: no project");
  await act(async () => {});
  assert.equal(dismissed, true);
});
