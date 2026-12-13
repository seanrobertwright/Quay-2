/// <reference types="node" />
// Removing a project that cannot be saved (#854): the real `ProjectsPanel` rendered into happy-dom.
// The panel asks before removing, so each test answers that question first.
import { fakeInvoke } from "../../test-support/dom.ts";
import { answerConfirm } from "../../test-support/confirmPrompt.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { ProjectsPanel } = await import("./ProjectsPanel.tsx");
type Project = import("../workspace/types.ts").Project;

const ALPHA: Project = { path: "C:\\src\\alpha", name: "alpha", terminal_ids: [] };
const BETA: Project = { path: "C:\\src\\beta", name: "beta", terminal_ids: [] };

let mounted: { root: Root; container: HTMLElement } | null = null;

beforeEach(() => {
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

/** Renders the panel with alpha and beta. `removed` is what removing a project resolves to. */
function renderPanel(removed: boolean) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const asked: string[] = [];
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
        onRemoveProject: async (path: string) => {
          asked.push(path);
          return removed;
        },
      })
    )
  );
  return asked;
}

async function removeFromMenu(name: string) {
  const row = [...document.querySelectorAll<HTMLElement>("[data-project-header]")].find(
    (el) => el.querySelector("span.truncate")?.textContent === name
  );
  assert.ok(row, `no row ${name}`);
  act(() => {
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }));
  });
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent?.startsWith("Remove"));
  assert.ok(item, "no Remove item");
  act(() => item.click());
  await answerConfirm(true);
}

const alert = () => document.querySelector<HTMLElement>('[role="alert"]');

test("a project that could not be removed says so, until the message is dismissed", async () => {
  const asked = renderPanel(false);
  await removeFromMenu("beta");
  assert.deepEqual(asked, [BETA.path]);
  assert.match(alert()?.textContent ?? "", /Couldn't remove beta/);
  act(() => alert()!.querySelector("button")!.click());
  assert.equal(alert() === null, true);
});

test("a project that was removed shows no message", async () => {
  const asked = renderPanel(true);
  await removeFromMenu("beta");
  assert.deepEqual(asked, [BETA.path]);
  assert.equal(alert() === null, true);
});
