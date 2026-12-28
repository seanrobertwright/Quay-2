/// <reference types="node" />
// The project row menu's items (#509), from the pure item builder: the items, in what order and
// groups, their hints, and the Collapse or Expand label for the row's current state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { shownMenu as shown } from "../../test-support/menuEntries.ts";
import { projectMenu as projectMenuWith, projectMenuLabel, type ProjectMenuState } from "./projectMenu.ts";
import { chordHint } from "../workspace/chordPrefix.ts";

/** The project menu as it reads with the default chord prefix. */
const projectMenu = (state: ProjectMenuState) => projectMenuWith(state, chordHint("ctrl-shift-b"));

const MIDDLE = { collapsed: false, first: false, last: false, hideBlocked: "" };

test("an expanded project's menu lists its items in their groups, ending with the moves, Collapse, Hide project and Remove project…", () => {
  assert.deepEqual(shown(projectMenu(MIDDLE)), [
    "New terminal",
    "New worktree… [Ctrl+Shift+B w]",
    "Swarm preset…",
    "---",
    "Open Topos",
    "Project settings…",
    "---",
    "Copy path",
    "Open folder in Explorer",
    "---",
    "Move up [Alt+Up]",
    "Move down [Alt+Down]",
    "Collapse",
    "Hide project",
    "Remove project…",
  ]);
});

test("the first project cannot move up, nor the last down, and each says why", () => {
  const moves = (state: { first: boolean; last: boolean }) =>
    shown(projectMenu({ ...MIDDLE, ...state }).filter((i) => i.action === "moveUp" || i.action === "moveDown"));
  assert.deepEqual(moves({ first: true, last: false }), ["Move up (disabled: Already first)", "Move down [Alt+Down]"]);
  assert.deepEqual(moves({ first: false, last: true }), ["Move up [Alt+Up]", "Move down (disabled: Already last)"]);
});

test("a collapsed project's menu offers Expand in Collapse's place", () => {
  const fold = projectMenu({ ...MIDDLE, collapsed: true }).find((i) => i.action === "toggleCollapse");
  assert.equal(fold?.name, "Expand");
});

test("Hide project is off while the project has running work, with what runs as its reason", () => {
  const hide = (hideBlocked: string) => shown(projectMenu({ ...MIDDLE, hideBlocked }).filter((i) => i.action === "hide"));
  assert.deepEqual(hide(""), ["Hide project"]);
  assert.deepEqual(hide("2 running terminals, 1 live Group chat"), [
    "Hide project (disabled: 2 running terminals, 1 live Group chat)",
  ]);
});

test("the menu is named for the project it acts on", () => {
  assert.equal(projectMenuLabel({ name: "Quay-2" }), "Project Quay-2");
});

test("the New worktree hint names the chord prefix the operator picked", () => {
  const hint = (id: Parameters<typeof chordHint>[0]) =>
    projectMenuWith(MIDDLE, chordHint(id)).find((i) => i.action === "newWorktree")?.hint;
  assert.equal(hint("ctrl-shift-b"), "Ctrl+Shift+B w");
  assert.equal(hint("ctrl-a"), "Ctrl+A w");
  assert.equal(hint("alt-q"), "Alt+Q w");
});
