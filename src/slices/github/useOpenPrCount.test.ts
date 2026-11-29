/// <reference types="node" />
// Hook tests for the module bar's open pull request count: initial read and manual refresh.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { useOpenPrCount } = await import("./useOpenPrCount.ts");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  fakeInvoke((cmd) => Promise.reject(new Error(`no fake for ${cmd}`)));
  if (!mounted) return;
  const { root, container } = mounted;
  act(() => root.unmount());
  container.remove();
  mounted = null;
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });

const Probe = ({ repoPath, refreshSeq }: { repoPath: string; refreshSeq?: number }) => {
  const count = useOpenPrCount(repoPath, refreshSeq);
  return createElement("span", { "data-count": count === null ? "null" : String(count) });
};

test("bumping refreshSeq reads the open pull request count again", async () => {
  let current = 2;
  const calls: Record<string, unknown>[] = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd !== "count_open_github_prs") throw new Error(cmd);
    calls.push(args);
    return current;
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };

  act(() => root.render(createElement(Probe, { repoPath: "E:/repo", refreshSeq: 0 })));
  await settle();
  assert.equal(container.querySelector("span")?.getAttribute("data-count"), "2");
  assert.equal(calls.length, 1);

  current = 5;
  act(() => root.render(createElement(Probe, { repoPath: "E:/repo", refreshSeq: 1 })));
  await settle();
  assert.equal(container.querySelector("span")?.getAttribute("data-count"), "5");
  assert.equal(calls.length, 2);
});
