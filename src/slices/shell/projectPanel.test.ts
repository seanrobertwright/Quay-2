/// <reference types="node" />
// Component tests for the Project panel (#647): trimmed to the selected project's own actions
// (Workspace settings and Open in VS Code) and the `t` / `$` chord focus target.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { ProjectPanel } = await import("./ProjectPanel.tsx");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
});

type Props = Parameters<typeof ProjectPanel>[0];

async function render(over: Partial<Props> = {}) {
  const calls: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const props: Props = {
    projectName: "quay-2",
    hasProject: true,
    focusRequest: null,
    onOpenWorkspaceSettings: () => calls.push("settings"),
    onOpenInVsCode: () => calls.push("vscode"),
    ...over,
  };
  await act(async () => root.render(createElement(ProjectPanel, props)));
  const rerender = (next: Partial<Props>) =>
    act(async () => root.render(createElement(ProjectPanel, { ...props, ...next })));
  return { container, calls, rerender };
}

const group = (container: HTMLElement, name: string): HTMLElement => {
  const found = [...container.querySelectorAll<HTMLElement>("[role=group]")].find((el) => {
    const labelledBy = el.getAttribute("aria-labelledby");
    return labelledBy !== null && document.getElementById(labelledBy)?.textContent === name;
  });
  assert.ok(found, `group ${name}`);
  return found;
};

const buttonNamed = (scope: HTMLElement, name: string): HTMLButtonElement => {
  const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name
  );
  assert.ok(found, `button ${name}`);
  return found;
};

const isFocused = (el: HTMLElement) => document.activeElement === el;

test("This project holds only Workspace settings and Open in VS Code", async () => {
  const { container, calls } = await render();
  const thisProject = group(container, "This project");
  const labels = [...thisProject.querySelectorAll<HTMLButtonElement>("button")].map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim()
  );
  assert.deepEqual(labels, ["Workspace settings", "Open in VS Code"]);
  for (const [name, call] of [
    ["Workspace settings", "settings"],
    ["Open in VS Code", "vscode"],
  ] as const) {
    await act(async () => buttonNamed(thisProject, name).click());
    assert.equal(calls[calls.length - 1], call);
  }
  assert.equal(container.textContent?.includes("Quay · every project"), false);
  assert.equal(container.textContent?.includes("Token spend"), false);
  assert.equal(container.textContent?.includes("Logs folder"), false);
});

test("without a project, Workspace settings and Open in VS Code are disabled", async () => {
  const { container } = await render({ hasProject: false, projectName: null });
  const thisProject = group(container, "This project");
  assert.equal(buttonNamed(thisProject, "Workspace settings").disabled, true);
  assert.equal(buttonNamed(thisProject, "Open in VS Code").disabled, true);
});

test("chords t and $ focus Workspace settings, and again on a repeat", async () => {
  const { container, rerender } = await render();
  const ws = buttonNamed(group(container, "This project"), "Workspace settings");
  await rerender({ focusRequest: { target: "this-project", seq: 1 } });
  assert.ok(isFocused(ws), "Workspace settings is focused");
  ws.blur();
  await rerender({ focusRequest: { target: "this-project", seq: 2 } });
  assert.ok(isFocused(ws), "Workspace settings is focused again");
});

test("every control in the panel has a programmatic label", async () => {
  const { container } = await render();
  const controls = [...container.querySelectorAll<HTMLElement>("button, input, select")];
  assert.equal(controls.length, 2);
  for (const control of controls) {
    const name = control.getAttribute("aria-label") ?? control.textContent?.trim();
    assert.ok(name, control.outerHTML);
  }
});
