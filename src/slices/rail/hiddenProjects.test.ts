/// <reference types="node" />
// Hidden projects in the Projects panel (P21, #1184): the real `ProjectsPanel` rendered into
// happy-dom, wired as the app wires it, with the backend's hide and show stood in for. They check
// what the operator observes: Hide project in the menu, the "N hidden" line and its Show buttons,
// reordering around hidden projects, and what is said when a hide fails. An element is compared as
// a boolean, since a failed assertion on a happy-dom element prints the whole document.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { ProjectsPanel } = await import("./ProjectsPanel.tsx");
type Project = import("../workspace/types.ts").Project;
type TerminalInfo = import("../terminal/types.ts").TerminalInfo;
type GitWorktree = import("../git/types.ts").GitWorktree;

const project = (name: string): Project => ({ path: `C:\\src\\${name}`, name, terminal_ids: [] });
const ALPHA = project("alpha");
const BETA = project("beta");
const GAMMA = project("gamma");
const DELTA = project("delta");

let mounted: { root: Root; container: HTMLElement } | null = null;
/** What the panel's handlers were asked to do, in order. */
let calls: string[] = [];
/** What the next hide or show is refused with, as when the backend refuses or cannot save it. */
let refuseWith: string | null = null;

beforeEach(() => {
  window.localStorage.clear();
  calls = [];
  refuseWith = null;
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

interface Setup {
  /** The project order, with the names of the hidden projects. */
  projects: Project[];
  hidden?: string[];
  terminals?: Partial<TerminalInfo>[];
  worktrees?: Record<string, Partial<GitWorktree>[]>;
  /** How many live rooms the app sees in a set of folders. */
  liveRooms?: (folders: readonly string[]) => number;
}

/** Renders the panel holding `setup`, and shows each hide, show and reorder as the app does. */
function renderPanel(setup: Setup) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  let hidden = new Set(setup.hidden ?? []);
  let order = setup.projects;
  const byPath = new Map(setup.projects.map((p) => [p.path, p]));
  const nameOf = (path: string) => byPath.get(path)?.name;
  const log = (name: string) => (...args: unknown[]) => void calls.push([name, ...args.map(String)].join(" "));
  const render = () =>
    act(() =>
      root.render(
        createElement(ProjectsPanel, {
          projects: order.map((p) => ({ ...p, hidden: hidden.has(p.name) })),
          activeProject: ALPHA.path,
          terminals: (setup.terminals ?? []) as TerminalInfo[],
          projectWorktrees: (setup.worktrees ?? {}) as Record<string, GitWorktree[]>,
          activeTerminalId: null,
          bridgePort: 0,
          onSelectTerminal: log("selectTerminal"),
          onCloseTerminal: log("closeTerminal"),
          onNewTerminal: log("newTerminal"),
          onSelectProject: (path: string) => void calls.push(`select ${nameOf(path)}`),
          onAddProject: log("addProject"),
          onRemoveProject: log("removeProject"),
          onReorderProjects: async (paths: string[]) => {
            calls.push(`reorder ${paths.map(nameOf).join(" ")}`);
            order = paths.map((p) => byPath.get(p)!);
            render();
          },
          onSetProjectHidden: async (path: string, hide: boolean) => {
            calls.push(`${hide ? "hide" : "show"} ${nameOf(path)}`);
            if (refuseWith) throw refuseWith;
            hidden = new Set(hidden);
            if (hide) hidden.add(nameOf(path)!);
            else hidden.delete(nameOf(path)!);
            render();
          },
          liveRoomCount: setup.liveRooms,
        })
      )
    );
  render();
}

const cards = () => [...document.querySelectorAll<HTMLElement>("[data-project-card]")];
const header = (card: HTMLElement) => card.querySelector<HTMLElement>("[data-project-header]")!;
const shownOrder = () => cards().map((card) => header(card).querySelector("[data-project-name]")?.textContent);

/** The header row of the project named `name`. */
function row(name: string): HTMLElement {
  const found = cards().map(header).find((el) => el.querySelector("[data-project-name]")?.textContent === name);
  assert.ok(found, `no row ${name}`);
  return found;
}

function openMenu(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }));
  });
}

const menuItem = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent?.startsWith(name));

/** Chooses `item` in the menu of the project named `name`, and lets what it does finish. */
async function choose(name: string, item: string) {
  openMenu(row(name));
  const found = menuItem(item);
  assert.ok(found, `no menu item ${item}`);
  act(() => found.click());
  await act(async () => {});
}

const hiddenLine = () => document.querySelector<HTMLButtonElement>("[data-hidden-projects] > button");
const hiddenRows = () => [...document.querySelectorAll<HTMLElement>("[data-hidden-project]")];
const showButton = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("[data-hidden-project] button")].find(
    (b) => b.getAttribute("aria-label") === `Show ${name}`
  );
const announced = () => document.querySelector('[role="status"]')?.textContent;
const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? "";

function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
}

test("Hide project sits just before Remove project… in the project menu", () => {
  renderPanel({ projects: [ALPHA, BETA] });
  openMenu(row("beta"));

  const names = [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent);
  const hide = names.findIndex((n) => n?.startsWith("Hide project"));
  assert.ok(hide >= 0, "no Hide project");
  assert.ok(names[hide + 1]?.startsWith("Remove project"), `${names[hide + 1]} follows Hide project`);
});

test("Hide project takes the project out of the list at once, asks nothing, and says how to get it back", async () => {
  renderPanel({ projects: [ALPHA, BETA, GAMMA] });

  await choose("beta", "Hide project");

  assert.deepEqual(calls, ["hide beta"]);
  assert.deepEqual(shownOrder(), ["alpha", "gamma"]);
  assert.equal(document.querySelector('[role="alertdialog"], [role="dialog"]') === null, true, "a confirmation was asked");
  assert.equal(announced(), "Hid beta. Show it from the hidden list at the bottom of the panel.");
});

test("no hidden line shows while no project is hidden", () => {
  renderPanel({ projects: [ALPHA, BETA] });

  assert.equal(hiddenLine() === null, true);
});

test("the hidden line counts the hidden projects, starts folded, and sits after the projects and before Other Terminals", () => {
  renderPanel({
    projects: [ALPHA, BETA, GAMMA],
    hidden: ["beta", "gamma"],
    terminals: [{ id: "stray", name: "stray", project_path: "D:\\elsewhere", claude_status: "idle" }],
  });

  const line = hiddenLine();
  assert.ok(line, "no hidden line");
  assert.equal(line.textContent, "2 hidden");
  assert.equal(line.getAttribute("aria-expanded"), "false");
  assert.equal(hiddenRows().length, 0, "the list starts folded");
  const list = document.querySelector("[data-project-list]")!;
  const blocks = [...list.children].map((el) =>
    el.hasAttribute("data-project-card") ? "card" : el.hasAttribute("data-hidden-projects") ? "hidden" : el.textContent?.includes("Other Terminals") ? "orphans" : "other"
  );
  assert.deepEqual(blocks.filter((b) => b !== "other"), ["card", "hidden", "orphans"]);
});

test("expanded, the hidden line lists the hidden projects in project order, each with Show and nothing else", () => {
  renderPanel({ projects: [ALPHA, GAMMA, BETA, DELTA], hidden: ["beta", "gamma"] });

  act(() => hiddenLine()!.click());

  assert.equal(hiddenLine()!.getAttribute("aria-expanded"), "true");
  assert.deepEqual(hiddenRows().map((r) => r.querySelector("[data-hidden-project-name]")?.textContent), ["gamma", "beta"]);
  for (const r of hiddenRows()) {
    assert.deepEqual([...r.querySelectorAll("button")].map((b) => b.textContent), ["Show"]);
  }
  const controls = hiddenLine()!.getAttribute("aria-controls");
  assert.ok(controls && document.getElementById(controls), "the line controls the list");
});

test("Show puts the project back in its place without selecting it", async () => {
  renderPanel({ projects: [ALPHA, BETA, GAMMA], hidden: ["beta"] });
  act(() => hiddenLine()!.click());

  act(() => showButton("beta")!.click());
  await act(async () => {});

  assert.deepEqual(calls, ["show beta"]);
  assert.deepEqual(shownOrder(), ["alpha", "beta", "gamma"]);
  assert.equal(hiddenLine() === null, true, "nothing is hidden now");
});

test("Hide project is off while a terminal runs in the project or one of its worktrees, and says what runs", () => {
  renderPanel({
    projects: [ALPHA, BETA, GAMMA],
    terminals: [
      { id: "a1", name: "a1", project_path: ALPHA.path, claude_status: "working" },
      { id: "a2", name: "a2", project_path: ALPHA.path, claude_status: "idle" },
      { id: "b1", name: "b1", project_path: "D:\\wt\\beta-one", claude_status: "waiting" },
      { id: "g1", name: "g1", project_path: GAMMA.path, claude_status: "exited" },
    ],
    // The worktree holds a terminal, so its list is open and its row, with its branch, is drawn
    worktrees: {
      [BETA.path]: [
        { path: BETA.path, branch: "main", is_main: true },
        { path: "D:\\wt\\beta-one", branch: "beta-one", is_main: false },
      ],
    },
  });

  openMenu(row("alpha"));
  assert.equal(menuItem("Hide project")?.getAttribute("aria-disabled"), "true");
  assert.match(menuItem("Hide project")?.textContent ?? "", /2 running terminals/);
  openMenu(row("beta"));
  assert.match(menuItem("Hide project")?.textContent ?? "", /1 running terminal/);
  openMenu(row("gamma"));
  assert.equal(menuItem("Hide project")?.getAttribute("aria-disabled"), "false", "an exited terminal does not run");
});

test("Hide project is off while the project has a live Group chat, and says so", () => {
  renderPanel({
    projects: [ALPHA, BETA],
    liveRooms: (folders) => (folders.includes(ALPHA.path) ? 1 : 0),
  });

  openMenu(row("alpha"));
  assert.equal(menuItem("Hide project")?.getAttribute("aria-disabled"), "true");
  assert.match(menuItem("Hide project")?.textContent ?? "", /1 live Group chat/);
});

test("a hide that fails says why in the panel's error line and leaves the project where it was", async () => {
  renderPanel({ projects: [ALPHA, BETA] });
  refuseWith = "Can't hide beta while it has 1 running terminal.";

  await choose("beta", "Hide project");

  assert.match(alertText(), /Can't hide beta while it has 1 running terminal\./);
  assert.deepEqual(shownOrder(), ["alpha", "beta"]);
});

test("a show that fails says why in the panel's error line and leaves the project hidden", async () => {
  renderPanel({ projects: [ALPHA, BETA], hidden: ["beta"] });
  act(() => hiddenLine()!.click());
  refuseWith = "Couldn't save your projects.";

  act(() => showButton("beta")!.click());
  await act(async () => {});

  assert.match(alertText(), /Couldn't save your projects\./);
  assert.deepEqual(shownOrder(), ["alpha"]);
});

test("Move up and Move down go by visible neighbours and save the order with each hidden project in its place", async () => {
  // A, H, B, C with H hidden: C moved up twice lands first, and H stays after A.
  renderPanel({ projects: [ALPHA, BETA, GAMMA, DELTA], hidden: ["beta"] });

  openMenu(row("alpha"));
  assert.equal(menuItem("Move up")?.getAttribute("aria-disabled"), "true");
  openMenu(row("delta"));
  assert.equal(menuItem("Move down")?.getAttribute("aria-disabled"), "true");
  act(() => menuItem("Move up")!.click());
  await act(async () => {});
  await choose("delta", "Move up");

  assert.deepEqual(calls, ["reorder alpha beta delta gamma", "reorder delta alpha beta gamma"]);
  assert.deepEqual(shownOrder(), ["delta", "alpha", "gamma"]);
});

test("the first visible project cannot move up even with a hidden project above it, and Alt+Down moves it past visible ones", async () => {
  renderPanel({ projects: [BETA, ALPHA, GAMMA], hidden: ["beta"] });

  openMenu(row("alpha"));
  assert.equal(menuItem("Move up")?.getAttribute("aria-disabled"), "true");
  act(() => document.body.click());
  row("alpha").focus();
  press("ArrowDown", { altKey: true });
  await act(async () => {});

  assert.deepEqual(calls, ["reorder beta gamma alpha"]);
  assert.equal(announced(), "alpha, 2 of 2");
});

test("a hidden project's terminals are never listed under Other Terminals", () => {
  renderPanel({
    projects: [ALPHA, BETA],
    hidden: ["beta"],
    terminals: [
      { id: "dormant", name: "dormant", project_path: BETA.path, claude_status: "exited" },
      { id: "wt", name: "wt", project_path: "D:\\wt\\beta-one", claude_status: "exited" },
    ],
    worktrees: { [BETA.path]: [{ path: "D:\\wt\\beta-one", is_main: false }] },
  });

  assert.equal(document.body.textContent?.includes("Other Terminals"), false);
});

test("after Hide project, focus goes to the hidden line, where the hide can be undone", async () => {
  renderPanel({ projects: [ALPHA, BETA] });

  await choose("beta", "Hide project");

  assert.equal(document.activeElement === hiddenLine(), true, "focus is not on the hidden line");
});

test("after Show, focus goes to the shown project's row", async () => {
  renderPanel({ projects: [ALPHA, BETA], hidden: ["beta"] });
  act(() => hiddenLine()!.click());

  act(() => showButton("beta")!.click());
  await act(async () => {});

  assert.equal(document.activeElement === row("beta"), true, "focus is not on beta's row");
});

test("after a restart, a hidden project's terminals in its saved worktrees are not Other Terminals", () => {
  renderPanel({
    projects: [ALPHA, { ...BETA, hidden_worktrees: ["D:/wt/beta-one"] }],
    hidden: ["beta"],
    terminals: [{ id: "wt", name: "wt", project_path: "D:/wt/beta-one", claude_status: "exited" }],
  });

  assert.equal(document.body.textContent?.includes("Other Terminals"), false);
});

const inlineHideButton = (name: string) =>
  row(name).querySelector<HTMLButtonElement>(`button[aria-label="Hide project ${name}"]`);
const headerRevealButton = () =>
  document.querySelector<HTMLButtonElement>("[data-hidden-projects-toggle]");

test("each project row has an inline Hide button that hides it without selecting it", async () => {
  renderPanel({ projects: [ALPHA, BETA, GAMMA] });

  const btn = inlineHideButton("beta");
  assert.ok(btn, "no inline Hide button on beta");
  assert.equal(btn.disabled, false);

  act(() => btn.click());
  await act(async () => {});

  assert.deepEqual(calls, ["hide beta"]);
  assert.deepEqual(shownOrder(), ["alpha", "gamma"]);
});

test("the inline Hide button is disabled with a reason when a terminal runs or a Group chat is live", () => {
  renderPanel({
    projects: [ALPHA, BETA, GAMMA],
    terminals: [{ id: "a1", name: "a1", project_path: ALPHA.path, claude_status: "working" }],
    liveRooms: (folders) => (folders.includes(BETA.path) ? 1 : 0),
  });

  const alphaBtn = inlineHideButton("alpha");
  assert.ok(alphaBtn, "no inline Hide button on alpha");
  assert.equal(alphaBtn.disabled, true);
  assert.match(alphaBtn.title, /1 running terminal/);

  const betaBtn = inlineHideButton("beta");
  assert.ok(betaBtn, "no inline Hide button on beta");
  assert.equal(betaBtn.disabled, true);
  assert.match(betaBtn.title, /1 live Group chat/);

  const gammaBtn = inlineHideButton("gamma");
  assert.ok(gammaBtn, "no inline Hide button on gamma");
  assert.equal(gammaBtn.disabled, false);
});

test("the Projects header shows a reveal button while projects are hidden and toggles the hidden list", async () => {
  renderPanel({ projects: [ALPHA, BETA, GAMMA] });
  assert.equal(headerRevealButton() === null, true, "no header reveal button when nothing is hidden");

  act(() => inlineHideButton("beta")!.click());
  await act(async () => {});

  const toggle = headerRevealButton();
  assert.ok(toggle, "no header reveal button after hiding beta");
  assert.equal(toggle.textContent, "1");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(hiddenRows().length, 0);

  act(() => toggle.click());

  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.deepEqual(hiddenRows().map((r) => r.querySelector("[data-hidden-project-name]")?.textContent), ["beta"]);

  act(() => showButton("beta")!.click());
  await act(async () => {});

  assert.equal(headerRevealButton() === null, true, "header reveal button disappears once nothing is hidden");
});
