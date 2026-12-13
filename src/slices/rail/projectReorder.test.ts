/// <reference types="node" />
// Reordering projects in the Projects panel (#853): the real `ProjectsPanel` rendered into
// happy-dom, with the cards' positions faked, since happy-dom lays nothing out. They check what a
// user observes: where a drag lands, what cancels it, that a click still selects, and that the
// menu and the keys move a project one place. An element is compared as a boolean, since a
// failed assertion on a happy-dom element spends its time printing the whole document.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { ProjectsPanel } = await import("./ProjectsPanel.tsx");
type Project = import("../workspace/types.ts").Project;

const ALPHA: Project = { path: "C:\\src\\alpha", name: "alpha", terminal_ids: [] };
const BETA: Project = { path: "C:\\src\\beta", name: "beta", terminal_ids: [] };
const GAMMA: Project = { path: "C:\\src\\gamma", name: "gamma", terminal_ids: [] };
const BY_PATH = new Map([ALPHA, BETA, GAMMA].map((p) => [p.path, p]));

let mounted: { root: Root; container: HTMLElement } | null = null;
/** What the panel's handlers were asked to do, in order. */
let calls: string[] = [];
/** Whether the next reorder is refused, as when the backend cannot save it. */
let refuse = false;

beforeEach(() => {
  window.localStorage.clear();
  calls = [];
  refuse = false;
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

const box = (left: number, top: number, right: number, bottom: number) => ({
  left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}),
});

/**
 * Renders the panel with alpha, beta and gamma, and shows a reorder as the app does: at once.
 * The list is 340 × 400 px at the window's corner, and each card is 30 px tall with 10 px
 * between cards, wherever its project now is in the list.
 */
function renderPanel() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const log = (name: string) => (...args: unknown[]) => void calls.push([name, ...args.map(String)].join(" "));
  const render = (projects: Project[]) =>
    act(() =>
      root.render(
        createElement(ProjectsPanel, {
          projects,
          activeProject: ALPHA.path,
          terminals: [],
          activeTerminalId: null,
          bridgePort: 0,
          onSelectTerminal: log("selectTerminal"),
          onCloseTerminal: log("closeTerminal"),
          onNewTerminal: log("newTerminal"),
          onSelectProject: log("select"),
          onAddProject: log("addProject"),
          onRemoveProject: log("removeProject"),
          onReorderProjects: async (order: string[]) => {
            calls.push(`reorder ${order.map((p) => BY_PATH.get(p)?.name).join(" ")}`);
            if (refuse) throw new Error("disk full");
            render(order.map((p) => BY_PATH.get(p)!));
          },
        })
      )
    );
  render([ALPHA, BETA, GAMMA]);
  const list = document.querySelector<HTMLElement>("[data-project-list]");
  assert.ok(list, "no project list");
  list.getBoundingClientRect = () => box(0, 0, 340, 400);
  for (const card of cards()) {
    card.getBoundingClientRect = () => {
      const index = cards().indexOf(card);
      return box(8, index * 40, 332, index * 40 + 30);
    };
  }
}

const cards = () => [...document.querySelectorAll<HTMLElement>("[data-project-card]")];
const shownOrder = () => cards().map((card) => header(card).querySelector("span.truncate")?.textContent);
const header = (card: HTMLElement) => card.querySelector<HTMLElement>("[data-project-header]")!;

/** The header row of the project named `name`. */
function row(name: string): HTMLElement {
  const found = cards().map(header).find((el) => el.querySelector("span.truncate")?.textContent === name);
  assert.ok(found, `no row ${name}`);
  return found;
}

function pointer(type: string, el: Element, x: number, y: number) {
  const PointerEvent = (window as unknown as { PointerEvent: typeof globalThis.PointerEvent }).PointerEvent;
  act(() => {
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: x, clientY: y }));
  });
}

/** Presses on `el` at its place in the list and moves the pointer to `y`, without releasing. */
function dragTo(el: HTMLElement, y: number, x = 100) {
  pointer("pointerdown", el, 100, 15);
  pointer("pointermove", el, x, y);
}

/** Releases the pointer, and sends the click a browser sends after a press and release on one element. */
async function release(el: HTMLElement, y: number, x = 100) {
  pointer("pointerup", el, x, y);
  act(() => el.click());
  await act(async () => {});
}

const chip = () => document.querySelector<HTMLElement>("[data-project-drag-chip]");
const line = () => document.querySelector<HTMLElement>("[data-project-drop-line]");

test("dragging a project's row below the last card moves it to the end, and does not select it", async () => {
  renderPanel();
  dragTo(row("alpha"), 115);
  assert.equal(chip()?.textContent, "alpha", "a chip with the project's name follows the pointer");
  assert.ok(line(), "a line marks where it would land");
  await release(row("alpha"), 115);
  assert.deepEqual(calls, ["reorder beta gamma alpha"]);
  assert.deepEqual(shownOrder(), ["beta", "gamma", "alpha"]);
  assert.equal(chip() === null && line() === null, true, "the drag's marks are gone");
});

test("dragging a project's row up drops it in the gap above the card the pointer is in the upper half of", async () => {
  renderPanel();
  pointer("pointerdown", row("gamma"), 100, 95);
  pointer("pointermove", row("gamma"), 100, 50);
  await release(row("gamma"), 50);
  assert.deepEqual(calls, ["reorder alpha gamma beta"]);
});

test("a press that barely moves is a click: it selects the project and starts no drag", async () => {
  renderPanel();
  dragTo(row("beta"), 17);
  assert.equal(chip() === null, true);
  await release(row("beta"), 17);
  assert.deepEqual(calls, [`select ${BETA.path}`]);
});

test("no line shows over a project's own place, and dropping it there saves nothing", async () => {
  renderPanel();
  dragTo(row("alpha"), 25);
  assert.ok(chip(), "the drag started");
  assert.equal(line() === null, true);
  await release(row("alpha"), 25);
  assert.deepEqual(calls, []);
});

test("Escape cancels a drag, and so does releasing outside the list", async () => {
  renderPanel();
  dragTo(row("alpha"), 115);
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  assert.equal(chip() === null, true, "Escape ends the drag");
  await release(row("alpha"), 115);

  dragTo(row("alpha"), 115, 500);
  await release(row("alpha"), 115, 500);
  assert.deepEqual(calls, []);
  assert.deepEqual(shownOrder(), ["alpha", "beta", "gamma"]);
});

test("a press on one of the row's buttons never starts a drag", () => {
  renderPanel();
  const button = row("alpha").querySelector<HTMLElement>('button[title="New Terminal in alpha"]');
  assert.ok(button);
  dragTo(button, 115);
  assert.equal(chip() === null, true);
});

function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
}

const announced = () => document.querySelector('[role="status"]')?.textContent;

test("Alt+Down and Alt+Up move the focused project one place, keep focus on it and announce its new place", async () => {
  renderPanel();
  row("alpha").focus();
  press("ArrowDown", { altKey: true });
  await act(async () => {});
  assert.deepEqual(shownOrder(), ["beta", "alpha", "gamma"]);
  assert.equal(document.activeElement === row("alpha"), true, "focus stays on the moved row");
  assert.equal(announced(), "alpha, 2 of 3");

  press("ArrowUp", { altKey: true });
  await act(async () => {});
  assert.deepEqual(shownOrder(), ["alpha", "beta", "gamma"]);
  assert.equal(announced(), "alpha, 1 of 3");

  press("ArrowUp", { altKey: true });
  assert.deepEqual(calls, ["reorder beta alpha gamma", "reorder alpha beta gamma"], "the first project cannot move up");
});

const menuItem = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent?.startsWith(name));

function openMenu(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }));
  });
}

test("the project menu's Move up and Move down move the project one place, and are disabled at the ends", async () => {
  renderPanel();
  openMenu(row("alpha"));
  assert.equal(menuItem("Move up")?.getAttribute("aria-disabled"), "true");
  act(() => menuItem("Move down")!.click());
  await act(async () => {});
  assert.deepEqual(shownOrder(), ["beta", "alpha", "gamma"]);

  openMenu(row("gamma"));
  assert.equal(menuItem("Move down")?.getAttribute("aria-disabled"), "true");
  act(() => menuItem("Move up")!.click());
  await act(async () => {});
  assert.deepEqual(shownOrder(), ["beta", "gamma", "alpha"]);
});

test("a reorder that cannot be saved says so, until the message is dismissed", async () => {
  renderPanel();
  refuse = true;
  row("alpha").focus();
  press("ArrowDown", { altKey: true });
  await act(async () => {});
  const alert = document.querySelector<HTMLElement>('[role="alert"]');
  assert.match(alert?.textContent ?? "", /Couldn't save the new project order/);
  act(() => alert!.querySelector("button")!.click());
  assert.equal(document.querySelector('[role="alert"]') === null, true);
});

test("a panel that cannot reorder offers no moves and starts no drag", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const noop = () => {};
  act(() =>
    root.render(
      createElement(ProjectsPanel, {
        projects: [ALPHA, BETA],
        activeProject: ALPHA.path,
        terminals: [],
        activeTerminalId: null,
        bridgePort: 0,
        onSelectTerminal: noop,
        onCloseTerminal: noop,
        onNewTerminal: noop,
        onSelectProject: noop,
        onAddProject: noop,
        onRemoveProject: noop,
      })
    )
  );
  dragTo(row("alpha"), 115);
  assert.equal(chip() === null, true);
  openMenu(row("alpha"));
  assert.equal(menuItem("Move down") === undefined, true);
});
