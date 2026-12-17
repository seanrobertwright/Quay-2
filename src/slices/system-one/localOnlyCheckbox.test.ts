/// <reference types="node" />
// The Local-only checkbox in a project's settings (#1351), rendered into happy-dom with the backend
// faked as a marker file that exists or not: ticking it creates the marker at the project root,
// clearing it deletes the marker, and a mark inherited from a parent folder locks it with a note.
import { fakeInvoke, mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import type { ProjectMark } from "./types.ts";

const { LocalOnlyCheckbox } = await import("./LocalOnlyCheckbox.tsx");

afterEach(unmount);

const PROJECT = "C:\\clients\\acme\\repo";

/**
 * Fakes the mark commands over one project whose own marker exists while `own` is true and whose
 * parent folder holds a marker when `parent` is; returns the `system_one_set_project_mark` calls.
 */
function fakeMarker(start: { own: boolean; parent: boolean }): { own: boolean; sets: Record<string, unknown>[] } {
  const state = { own: start.own, sets: [] as Record<string, unknown>[] };
  const mark = (): ProjectMark => ({ kind: state.own ? "own" : start.parent ? "parent" : "none" });
  fakeInvoke(async (cmd, args) => {
    assert.equal(args.project, PROJECT);
    if (cmd === "system_one_project_mark") return mark();
    if (cmd === "system_one_set_project_mark") {
      state.sets.push(args);
      state.own = args.marked as boolean;
      return mark();
    }
    throw new Error(`unexpected ${cmd}`);
  });
  return state;
}

function checkbox(): HTMLInputElement {
  const box = document.querySelector<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(box, "the Local-only checkbox");
  const label = document.querySelector(`label[for="${box.id}"]`);
  assert.equal(label?.textContent?.trim(), "Local-only");
  return box;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

test("ticking Local-only creates the marker, and clearing it deletes the marker", async () => {
  const marker = fakeMarker({ own: false, parent: false });
  await mount(createElement(LocalOnlyCheckbox, { projectPath: PROJECT }));
  await settle();
  assert.equal(checkbox().checked, false);
  assert.equal(checkbox().disabled, false);

  await act(async () => checkbox().click());
  await settle();
  assert.equal(marker.own, true, "the marker was created");
  assert.equal(checkbox().checked, true);

  await act(async () => checkbox().click());
  await settle();
  assert.equal(marker.own, false, "the marker was deleted");
  assert.equal(checkbox().checked, false);
  assert.deepEqual(marker.sets, [
    { project: PROJECT, marked: true },
    { project: PROJECT, marked: false },
  ]);
});

test("a mark inherited from a parent folder shows checked, locked, with the parent-folder note", async () => {
  const marker = fakeMarker({ own: false, parent: true });
  await mount(createElement(LocalOnlyCheckbox, { projectPath: PROJECT }));
  await settle();
  const box = checkbox();
  assert.equal(box.checked, true);
  assert.equal(box.disabled, true);
  const note = document.getElementById(box.getAttribute("aria-describedby") ?? "");
  assert.equal(note?.textContent, "Marked by a parent folder");

  await act(async () => box.click());
  await settle();
  assert.deepEqual(marker.sets, [], "a locked checkbox clears nothing");
});
