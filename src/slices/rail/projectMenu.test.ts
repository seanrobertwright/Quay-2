/// <reference types="node" />
// The project row menu's items (#509), from the pure item builder: the items, in what order and
// groups, their hints, and the Collapse or Expand label for the row's current state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { shownMenu as shown } from "../../test-support/menuEntries.ts";
import { projectMenu, projectMenuLabel } from "./projectMenu.ts";

const MIDDLE = { collapsed: false, first: false, last: false };

test("an expanded project's menu lists its items in their groups, ending with the moves, Collapse and Remove workspace…", () => {
  assert.deepEqual(shown(projectMenu(MIDDLE)), [
    "New terminal",
    "New worktree… [Ctrl+Shift+B w]",
    "Swarm preset…",
    "---",
    "Open Topos",
    "Workspace settings…",
    "---",
    "Copy path",
    "Open folder in Explorer",
    "---",
    "Move up [Alt+Up]",
    "Move down [Alt+Down]",
    "Collapse",
    "Remove workspace…",
  ]);
});

test("the first project cannot move up, nor the last down, and each says why", () => {
  const moves = (state: { first: boolean; last: boolean }) =>
    shown(projectMenu({ collapsed: false, ...state }).filter((i) => i.action === "moveUp" || i.action === "moveDown"));
  assert.deepEqual(moves({ first: true, last: false }), ["Move up (disabled: Already first)", "Move down [Alt+Down]"]);
  assert.deepEqual(moves({ first: false, last: true }), ["Move up [Alt+Up]", "Move down (disabled: Already last)"]);
});

test("a collapsed project's menu offers Expand in Collapse's place", () => {
  const fold = projectMenu({ ...MIDDLE, collapsed: true }).find((i) => i.action === "toggleCollapse");
  assert.equal(fold?.name, "Expand");
});

test("the menu is named for the workspace it acts on", () => {
  assert.equal(projectMenuLabel({ name: "Quay-2" }), "Workspace Quay-2");
});
