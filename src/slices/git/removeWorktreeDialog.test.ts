/// <reference types="node" />
// The "Worktree not removed" dialog (#1012) is modal: Tab from its last control goes to its first
// and Shift+Tab from its first to its last, focus goes back to what had it when it closes, and
// Escape closes it unless a removal is running. It renders the real dialog into happy-dom.
import { mount, pressTab, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";

const { RemoveWorktreeDialog } = await import("./RemoveWorktreeDialog.tsx");
type Prompt = Parameters<typeof RemoveWorktreeDialog>[0]["prompt"];

afterEach(unmount);

const PROMPT = {
  repoPath: "C:/repo",
  worktreePath: "C:/repo/.wt/feature",
  message: "fatal: 'C:/repo/.wt/feature' contains modified or untracked files, use --force to delete it",
};

let cancels = 0;

async function render(prompt: Prompt, onRemoveAnyway: () => Promise<void> = async () => {}) {
  await mount(
    createElement(
      "div",
      null,
      createElement("button", { type: "button", id: "opener" }, "Remove worktree"),
      createElement(RemoveWorktreeDialog, { prompt, onCancel: () => (cancels += 1), onRemoveAnyway }),
    ),
  );
  // Let a focus the dialog defers to its next tick land.
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent === name)!;

async function pressEscape() {
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
}

test("Tab from the last control goes to the first, Shift+Tab from the first to the last", async () => {
  await render(PROMPT);
  button("Remove anyway").focus();
  assert.equal(await pressTab(false), true, "Tab from Remove anyway is held in the dialog");
  assert.equal(document.activeElement === button("Cancel"), true, "Tab from Remove anyway lands on Cancel");
  assert.equal(await pressTab(true), true, "Shift+Tab from Cancel is held in the dialog");
  assert.equal(document.activeElement === button("Remove anyway"), true, "Shift+Tab from Cancel lands on Remove anyway");
});

test("focus starts on Cancel and goes back to what had it when the dialog closes", async () => {
  await render(null);
  document.getElementById("opener")!.focus();
  await render(PROMPT);
  assert.equal(document.activeElement === button("Cancel"), true, "focus starts on Cancel");
  await render(null);
  assert.equal(document.activeElement?.id, "opener");
});

test("Escape closes the dialog, but not while a removal is running", async () => {
  await render(PROMPT, () => new Promise<void>(() => {}));
  cancels = 0;
  await pressEscape();
  assert.equal(cancels, 1, "Escape cancels");

  await act(async () => button("Remove anyway").click());
  assert.equal(button("Removing...") !== undefined, true, "the removal is running");
  await pressEscape();
  assert.equal(cancels, 1, "Escape does nothing while the removal runs");
});
