/// <reference types="node" />
// Hook tests for the module bar's open pull request count: initial read, manual refresh, and
// recovery of a read that failed while polling was in trouble.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, mock, test } from "node:test";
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

const Probe = ({ repoPath, refreshSeq, recoverySeq }: { repoPath: string; refreshSeq?: number; recoverySeq?: number }) => {
  const count = useOpenPrCount(repoPath, refreshSeq, recoverySeq);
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

test("the count is read again only on a bump or a project switch, never on a timer (#1239)", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    const reads: unknown[] = [];
    fakeInvoke(async (_cmd, args) => reads.push(args.repoPath));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted = { root, container };
    act(() => root.render(createElement(Probe, { repoPath: "E:/repo" })));
    await settle();
    act(() => mock.timers.tick(60 * 60_000));
    await settle();
    assert.deepEqual(reads, ["E:/repo"]);
    act(() => root.render(createElement(Probe, { repoPath: "E:/other" })));
    await settle();
    assert.deepEqual(reads, ["E:/repo", "E:/other"]);
  } finally {
    mock.timers.reset();
  }
});

test("an older read that answers late never replaces a newer count (#1239)", async () => {
  const held: ((n: number) => void)[] = [];
  fakeInvoke(() => new Promise((resolve) => held.push(resolve)));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  act(() => root.render(createElement(Probe, { repoPath: "E:/repo", refreshSeq: 0 })));
  act(() => root.render(createElement(Probe, { repoPath: "E:/repo", refreshSeq: 1 })));
  held[1](7);
  await settle();
  held[0](3);
  await settle();
  assert.equal(container.querySelector("span")?.getAttribute("data-count"), "7");
});

/** Mounts the count, and hands back what it shows and how to render it again. */
async function mountCount(props: Parameters<typeof Probe>[0]) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const render = async (next: Parameters<typeof Probe>[0]) => {
    act(() => root.render(createElement(Probe, next)));
    await settle();
  };
  await render(props);
  return { render, shown: () => container.querySelector("span")?.getAttribute("data-count") };
}

test("a count whose first read failed is read again once polling recovers (#1238)", async () => {
  let online = false;
  let reads = 0;
  fakeInvoke(async () => {
    reads++;
    if (!online) throw new Error("error connecting to api.github.com");
    return 4;
  });
  const { render, shown } = await mountCount({ repoPath: "E:/repo", refreshSeq: 0, recoverySeq: 0 });
  assert.equal(shown(), "null");
  online = true;
  await render({ repoPath: "E:/repo", refreshSeq: 0, recoverySeq: 1 });
  assert.equal(shown(), "4");
  assert.equal(reads, 2);
  await render({ repoPath: "E:/repo", refreshSeq: 0, recoverySeq: 2 });
  assert.equal(reads, 2, "a count that was read is not read again");
});

test("a count still being read when polling recovers is read again, and the older answer is dropped (#1238)", async () => {
  const held: { resolve: (n: number) => void; reject: (e: Error) => void }[] = [];
  fakeInvoke(() => new Promise((resolve, reject) => held.push({ resolve, reject })));
  const { render, shown } = await mountCount({ repoPath: "E:/repo", recoverySeq: 0 });
  await render({ repoPath: "E:/repo", recoverySeq: 1 });
  assert.equal(held.length, 2);
  held[0].reject(new Error("gh did not answer within 20 s"));
  held[1].resolve(6);
  await settle();
  assert.equal(shown(), "6");
});
