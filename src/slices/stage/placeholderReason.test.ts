/// <reference types="node" />
// The empty stage at launch when no project can be opened (#989), rendered into happy-dom.
import { mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";

const { Placeholder } = await import("./Placeholder.tsx");

afterEach(unmount);

const status = () => document.querySelector<HTMLElement>('[role="status"]')?.textContent ?? null;

test("the empty stage says why no project is open", async () => {
  await mount(createElement(Placeholder, { onNewTerminal: () => {}, reason: "None of your projects can be opened." }));

  assert.equal(status(), "None of your projects can be opened.");
});

test("the empty stage with no reason says nothing more", async () => {
  await mount(createElement(Placeholder, { onNewTerminal: () => {} }));

  assert.equal(status(), null);
});
