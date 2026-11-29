/// <reference types="node" />
// Project settings that cannot be saved (#854): the real `WorkspaceSettingsModal` rendered into
// happy-dom, with the save it is given refusing as the backend does when the write fails.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { WorkspaceSettingsModal } = await import("./WorkspaceSettingsModal.tsx");
type Project = import("./types.ts").Project;

const ALPHA: Project = { path: "C:\\src\\alpha", name: "alpha", terminal_ids: [] };

let mounted: { root: Root; container: HTMLElement } | null = null;

afterEach(() => {
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
  document.body.innerHTML = "";
});

test("settings that cannot be saved keep the dialog open and say why", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  let closed = 0;
  await act(async () =>
    root.render(
      createElement(WorkspaceSettingsModal, {
        isOpen: true,
        project: ALPHA,
        onClose: () => {
          closed += 1;
        },
        onSave: async () => {
          throw "Couldn't save your projects to workspaces.json: disk full";
        },
      })
    )
  );

  const form = container.querySelector("form");
  assert.ok(form, "no settings form");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

  assert.match(container.textContent ?? "", /Couldn't save your projects to workspaces\.json: disk full/);
  assert.equal(container.textContent?.includes("Saved!"), false);
  assert.equal(closed, 0, "the dialog stays open");
});
