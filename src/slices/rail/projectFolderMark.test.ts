/// <reference types="node" />
// Projects whose folder can't be used (#989): the real `ProjectsPanel` rendered into happy-dom marks
// them in words, and offers to remove them.
import { fakeInvoke, mount, unmount } from "../../test-support/dom.ts";
import { answerConfirm } from "../../test-support/confirmPrompt.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";

const { ProjectsPanel } = await import("./ProjectsPanel.tsx");
type Project = import("../workspace/types.ts").Project;

const ALPHA: Project = { path: "C:\\src\\alpha", name: "alpha", terminal_ids: [], folder_state: "ok" };
const GONE: Project = { path: "C:\\src\\gone", name: "gone", terminal_ids: [], folder_state: "missing" };
const RELATIVE: Project = { path: "src\\relative", name: "relative", terminal_ids: [], folder_state: "invalid" };

beforeEach(() => {
  window.localStorage.clear();
  fakeInvoke(async () => null);
});
afterEach(unmount);

/** Renders the panel with `projects`; returns the paths the operator asked to remove. */
async function renderPanel(projects: Project[]) {
  const removed: string[] = [];
  const noop = () => {};
  await mount(
    createElement(ProjectsPanel, {
      projects,
      activeProject: ALPHA.path,
      terminals: [],
      activeTerminalId: null,
      bridgePort: 0,
      onSelectTerminal: noop,
      onCloseTerminal: noop,
      onNewTerminal: noop,
      onSelectProject: noop,
      onAddProject: noop,
      onRemoveProject: async (path: string) => {
        removed.push(path);
        return true;
      },
    })
  );
  return removed;
}

/** The text of the folder mark on the row of the project at `path`, or null when it has none. */
function markOn(path: string): string | null {
  const row = [...document.querySelectorAll<HTMLElement>("[data-project-header]")].find((el) => el.dataset.projectHeader === path);
  assert.ok(row, `no row for ${path}`);
  return row.querySelector("[data-folder-mark]")?.textContent ?? null;
}

test("a project whose folder is missing or whose path is invalid is marked in words; a usable one is not", async () => {
  await renderPanel([ALPHA, GONE, RELATIVE]);

  assert.equal(markOn(ALPHA.path), null);
  assert.equal(markOn(GONE.path), "Folder not found");
  assert.equal(markOn(RELATIVE.path), "Invalid path");
});

test("a marked project can be removed from its row", async () => {
  const removed = await renderPanel([ALPHA, GONE]);

  const button = document.querySelector<HTMLButtonElement>('button[aria-label="Remove project gone"]');
  assert.ok(button, "no Remove button for gone");
  await act(async () => button.click());
  await answerConfirm(true);

  assert.deepEqual(removed, [GONE.path]);
});
