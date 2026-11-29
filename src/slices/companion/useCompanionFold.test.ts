/// <reference types="node" />
// The companion's fold as the app holds it (#861): the operator's choice is remembered between
// launches, and the Praxis Builder's own unfold is not.
import "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { companionPrefs, type PrefsStorage } from "./companionPrefs.ts";
import { memoryStorage } from "./fixtures/companionFixtures.ts";
import type { CompanionFoldControl } from "./useCompanionFold.ts";

const { useCompanionFold } = await import("./useCompanionFold.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (!mounted) return;
  const { root, container } = mounted;
  act(() => root.unmount());
  container.remove();
  mounted = null;
});

function mount(storage: PrefsStorage) {
  const prefs = companionPrefs(storage);
  let control!: CompanionFoldControl;
  const Harness = ({ builderInFront }: { builderInFront: boolean }) => {
    control = useCompanionFold(prefs, builderInFront);
    return null;
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const draw = (builderInFront: boolean) => act(() => root.render(createElement(Harness, { builderInFront })));
  draw(false);
  return {
    folded: () => control.folded,
    toggle: () => act(() => control.toggle()),
    unfold: () => act(() => control.unfold()),
    builder: draw,
    saved: () => companionPrefs(storage).readFolded(),
  };
}

test("the companion starts unfolded when nothing is remembered", () => {
  assert.equal(mount(memoryStorage()).folded(), false);
});

test("the companion starts folded when the operator left it folded", () => {
  assert.equal(mount(memoryStorage({ "quay_companion_folded": "true" })).folded(), true);
});

test("the toggle folds and unfolds the companion, and each choice is remembered", () => {
  const fold = mount(memoryStorage());
  fold.toggle();
  assert.equal(fold.folded(), true);
  assert.equal(fold.saved(), true);
  fold.toggle();
  assert.equal(fold.folded(), false);
  assert.equal(fold.saved(), false);
});

test("asking for something in a folded companion unfolds it, and that is remembered", () => {
  const fold = mount(memoryStorage({ "quay_companion_folded": "true" }));
  fold.unfold();
  assert.equal(fold.folded(), false);
  assert.equal(fold.saved(), false);
});

test("the builder unfolds the companion while its tab is in front, without changing what is remembered", () => {
  const fold = mount(memoryStorage({ "quay_companion_folded": "true" }));
  fold.builder(true);
  assert.equal(fold.folded(), false);
  assert.equal(fold.saved(), true);
  fold.builder(false);
  assert.equal(fold.folded(), true);
  assert.equal(fold.saved(), true);
});

test("an unfold the operator asks for in the builder stands when its tab goes", () => {
  const fold = mount(memoryStorage({ "quay_companion_folded": "true" }));
  fold.builder(true);
  fold.unfold();
  fold.builder(false);
  assert.equal(fold.folded(), false);
  assert.equal(fold.saved(), false);
});
