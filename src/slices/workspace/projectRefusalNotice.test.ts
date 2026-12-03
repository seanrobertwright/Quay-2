/// <reference types="node" />
// The notice for a project the stage would not open (#989), rendered into happy-dom.
import { mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";

const { ProjectRefusalNotice } = await import("./ProjectRefusalNotice.tsx");

const REFUSAL = { path: "D:\\work\\gone", name: "gone", message: 'There is no folder at "D:\\work\\gone".' };

afterEach(unmount);

/** Renders the notice, whose removal resolves to `removed`; returns what the operator did with it. */
async function renderNotice(removed: boolean | undefined = true) {
  const did: string[] = [];
  await mount(
    createElement(ProjectRefusalNotice, {
      refusal: REFUSAL,
      onRemove: async (path: string) => {
        did.push(`remove ${path}`);
        return removed;
      },
      onDismiss: () => void did.push("dismiss"),
    })
  );
  return did;
}

const button = (name: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === name
  );
  assert.ok(found, `no button ${name}`);
  return found;
};

test("the notice names the project and quotes the backend's refusal", async () => {
  await renderNotice();

  const alert = document.querySelector<HTMLElement>('[role="alert"]');
  assert.match(alert?.textContent ?? "", /Couldn't open gone/);
  assert.equal(alert?.textContent?.includes(REFUSAL.message), true);
});

test("the project can be removed from the notice, or the notice dismissed", async () => {
  const did = await renderNotice();

  await act(async () => button("Remove project").click());
  await act(async () => button("Dismiss").click());

  assert.deepEqual(did, [`remove ${REFUSAL.path}`, "dismiss"]);
});

test("a removal that fails says so in the notice, and the project stays", async () => {
  await renderNotice(false);

  await act(async () => button("Remove project").click());

  const alert = document.querySelector<HTMLElement>('[role="alert"]');
  assert.match(alert?.textContent ?? "", /Couldn't remove gone\. It and its terminals are as they were\./);
});
