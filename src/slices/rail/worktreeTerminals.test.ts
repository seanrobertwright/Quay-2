/// <reference types="node" />
// Terminals in a project's worktrees, in the Projects panel: the real `ProjectsPanel` rendered into
// happy-dom. A terminal that runs in a worktree is listed under that worktree's row, inside the
// project's Worktrees list. These check what the operator observes: the list is open while it holds
// a terminal, so the terminal's row is in sight after a launch; the operator's own toggle still
// decides; and the project's count includes those terminals. An element is compared as a boolean,
// since a failed assertion on a happy-dom element prints the whole document.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { terminalCountTitle, terminalsInWorktrees, worktreesCollapsed } from "./worktreeList.ts";

const { ProjectsPanel } = await import("./ProjectsPanel.tsx");
type Project = import("../workspace/types.ts").Project;
type TerminalInfo = import("../terminal/types.ts").TerminalInfo;
type GitWorktree = import("../git/types.ts").GitWorktree;

const ALPHA: Project = { path: "C:\\src\\alpha", name: "alpha", terminal_ids: [] };
const BETA: Project = { path: "C:\\src\\beta", name: "beta", terminal_ids: [] };
const ALPHA_ONE = "C:/src/alpha/.worktrees/one";
const ALPHA_TWO = "C:/src/alpha/.worktrees/two";
const worktreesOf = (project: Project, ...paths: string[]): Partial<GitWorktree>[] => [
  { path: project.path, branch: "main", is_main: true },
  ...paths.map((path) => ({ path, branch: path.split("/").pop(), is_main: false })),
];
const terminal = (id: string, folder: string): Partial<TerminalInfo> => ({ id, name: id, project_path: folder, claude_status: "idle" });

let mounted: { root: Root; container: HTMLElement } | null = null;

beforeEach(() => {
  // A list's fold is kept between launches, so one test's click must not open the next test's list.
  window.localStorage.clear();
  fakeInvoke(async () => null);
});
afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
  document.body.innerHTML = "";
});

/** Renders the panel with `terminals` in `projects`, whose worktrees are `worktrees`. Calling it again renders the same panel anew. */
function renderPanel(projects: Project[], terminals: Partial<TerminalInfo>[], worktrees: Record<string, Partial<GitWorktree>[]>) {
  if (!mounted) {
    const container = document.createElement("div");
    document.body.append(container);
    mounted = { root: createRoot(container), container };
  }
  const { root } = mounted;
  const nothing = () => {};
  act(() =>
    root.render(
      createElement(ProjectsPanel, {
        projects,
        activeProject: projects[0].path,
        terminals: terminals as TerminalInfo[],
        projectWorktrees: worktrees as Record<string, GitWorktree[]>,
        activeTerminalId: null,
        bridgePort: 0,
        onSelectTerminal: nothing,
        onCloseTerminal: nothing,
        onNewTerminal: nothing,
        onSelectProject: nothing,
        onAddProject: nothing,
        onRemoveProject: nothing,
      })
    )
  );
}

/** The card of the project named `name`. */
function card(name: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>("[data-project-card]")].find(
    (el) => el.querySelector("[data-project-name]")?.textContent === name
  );
  assert.ok(found, `no card ${name}`);
  return found;
}

/** The header button of the Worktrees list in the card of the project named `name`. */
function worktreesHeader(name: string): HTMLButtonElement {
  const found = [...card(name).querySelectorAll<HTMLButtonElement>("button[aria-controls]")].find((b) =>
    b.textContent?.startsWith("Worktrees (")
  );
  assert.ok(found, `no Worktrees list in ${name}`);
  return found;
}

const isOpen = (name: string) => worktreesHeader(name).getAttribute("aria-expanded") === "true";
/** Whether the row of the terminal named `id` is drawn in the card of the project named `name`. */
const showsTerminal = (name: string, id: string) =>
  [...card(name).querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === `Close terminal ${id}`);
const countOf = (name: string) => card(name).querySelector<HTMLElement>("[data-terminal-count]");

test("a Worktrees list that holds a terminal starts open, so the terminal's row is in sight", () => {
  renderPanel([ALPHA], [terminal("in-one", ALPHA_ONE)], { [ALPHA.path]: worktreesOf(ALPHA, ALPHA_ONE, ALPHA_TWO) });

  assert.equal(isOpen("alpha"), true);
  assert.equal(showsTerminal("alpha", "in-one"), true);
});

test("a Worktrees list with no terminal in it starts collapsed, each project by its own worktrees", () => {
  renderPanel([ALPHA, BETA], [terminal("own", ALPHA.path), terminal("in-beta", "C:/src/beta/.worktrees/b")], {
    [ALPHA.path]: worktreesOf(ALPHA, ALPHA_ONE),
    [BETA.path]: worktreesOf(BETA, "C:/src/beta/.worktrees/b"),
  });

  assert.equal(isOpen("alpha"), false, "alpha's only terminal runs in the project folder");
  assert.equal(showsTerminal("alpha", "own"), true);
  assert.equal(isOpen("beta"), true);
  assert.equal(showsTerminal("beta", "in-beta"), true);
});

test("a collapsed list opens when a terminal starts in one of its worktrees", () => {
  const worktrees = { [ALPHA.path]: worktreesOf(ALPHA, ALPHA_ONE) };
  renderPanel([ALPHA], [], worktrees);
  assert.equal(isOpen("alpha"), false);

  renderPanel([ALPHA], [terminal("launched", ALPHA_ONE)], worktrees);
  assert.equal(isOpen("alpha"), true);
  assert.equal(showsTerminal("alpha", "launched"), true);
});

test("the operator's own toggle decides from then on, whatever the worktrees hold", () => {
  const worktrees = { [ALPHA.path]: worktreesOf(ALPHA, ALPHA_ONE) };
  renderPanel([ALPHA], [terminal("in-one", ALPHA_ONE)], worktrees);

  act(() => worktreesHeader("alpha").click());
  assert.equal(isOpen("alpha"), false, "one click collapses a list that opened by itself");
  assert.equal(showsTerminal("alpha", "in-one"), false);

  renderPanel([ALPHA], [terminal("in-one", ALPHA_ONE), terminal("second", ALPHA_ONE)], worktrees);
  assert.equal(isOpen("alpha"), false, "a list the operator collapsed stays collapsed");

  act(() => worktreesHeader("alpha").click());
  assert.equal(isOpen("alpha"), true);
  renderPanel([ALPHA], [], worktrees);
  assert.equal(isOpen("alpha"), true, "a list the operator opened stays open");
});

test("one click opens a list that started collapsed", () => {
  renderPanel([ALPHA], [], { [ALPHA.path]: worktreesOf(ALPHA, ALPHA_ONE) });

  act(() => worktreesHeader("alpha").click());
  assert.equal(isOpen("alpha"), true);
});

test("a project's count includes the terminals in its worktrees, and says how many are there", () => {
  renderPanel(
    [ALPHA, BETA],
    [terminal("own-1", ALPHA.path), terminal("own-2", ALPHA.path), terminal("in-one", ALPHA_ONE), terminal("b", BETA.path)],
    { [ALPHA.path]: worktreesOf(ALPHA, ALPHA_ONE), [BETA.path]: worktreesOf(BETA) }
  );

  assert.equal(countOf("alpha")?.textContent, "3");
  assert.equal(countOf("alpha")?.getAttribute("title"), "3 terminals, 1 in a worktree");
  assert.equal(countOf("beta")?.textContent, "1");
  assert.equal(countOf("beta")?.getAttribute("title"), "1 terminal");
});

test("the list is collapsed by the operator's choice, and otherwise only while no worktree holds a terminal", () => {
  assert.equal(worktreesCollapsed(undefined, 0), true);
  assert.equal(worktreesCollapsed(undefined, 1), false);
  assert.equal(worktreesCollapsed(true, 3), true);
  assert.equal(worktreesCollapsed(false, 0), false);
});

test("a terminal is in a worktree when its folder is that worktree's, however the path is written", () => {
  const terminals = [{ project_path: "C:\\src\\alpha\\.worktrees\\one\\" }, { project_path: "c:/src/alpha" }, { project_path: ALPHA_TWO }];
  assert.deepEqual(terminalsInWorktrees([{ path: ALPHA_ONE }], terminals), [terminals[0]]);
  assert.deepEqual(terminalsInWorktrees([], terminals), []);
});

test("the count's title gives the total, then how many of them are in worktrees", () => {
  assert.equal(terminalCountTitle(0, 0), "0 terminals");
  assert.equal(terminalCountTitle(1, 0), "1 terminal");
  assert.equal(terminalCountTitle(2, 1), "2 terminals, 1 in a worktree");
  assert.equal(terminalCountTitle(5, 3), "5 terminals, 3 in worktrees");
});
