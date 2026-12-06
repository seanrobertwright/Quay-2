/// <reference types="node" />
// The ticket pipeline's reads of GitHub (#651): open tickets paged up to a cap, closed tickets since
// local midnight, and the signed-in login. GitHub is reached through Tauri's `invoke`, the
// out-of-process boundary this test fakes.
import { fakeInvoke } from "../../test-support/dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { GithubIssue } from "../github/types.ts";
import { formatUtcTimestamp, startOfLocalDay } from "../../lib/dates.ts";

const { readRepoTickets, OPEN_TICKETS_READ_CAP, TICKETS_PAGE_SIZE } = await import("./pipelineReads.ts");

const issue = (number: number): GithubIssue => ({
  number,
  title: `Ticket ${number}`,
  state: "OPEN",
  labels: [],
  assignees: [],
  updatedAt: "2026-11-15T10:00:00Z",
  url: "",
  blockedBy: [],
  openBlockerCount: 0,
});

const NOW = Date.UTC(2026, 10, 15, 12, 0, 0);

test("open tickets are read a page at a time until GitHub has no more or the cap is reached", async () => {
  const calls: Record<string, unknown>[] = [];
  let n = 0;
  fakeInvoke(async (cmd, args) => {
    if (cmd === "get_github_viewer") return "you";
    if (cmd !== "list_github_issues") throw new Error(cmd);
    calls.push(args);
    if (args.state === "closed") return { items: [], endCursor: null, hasNextPage: false };
    // An endless list: every page full, always another after it.
    const items = Array.from({ length: Number(args.pageSize) }, () => issue(++n));
    return { items, endCursor: `c${n}`, hasNextPage: true };
  });
  const read = await readRepoTickets("E:/alpha", NOW);
  const open = calls.filter((c) => c.state === "open");
  assert.equal(open.length, OPEN_TICKETS_READ_CAP / TICKETS_PAGE_SIZE);
  assert.deepEqual(open.map((c) => c.after ?? null), [null, ...open.slice(1).map((_, i) => `c${(i + 1) * TICKETS_PAGE_SIZE}`)]);
  assert.equal(read.open.length, OPEN_TICKETS_READ_CAP);
  assert.equal(read.openComplete, false);
  assert.equal(read.viewer, "you");
  const closed = calls.filter((c) => c.state === "closed");
  assert.equal(closed.length, 1);
  assert.equal(closed[0].since, formatUtcTimestamp(startOfLocalDay(NOW)));
});

test("a list GitHub ends early is complete", async () => {
  fakeInvoke(async (cmd, args) => {
    if (cmd === "get_github_viewer") return null;
    if (args.state === "closed") return { items: [], endCursor: null, hasNextPage: false };
    return args.after ? { items: [issue(2)], endCursor: null, hasNextPage: false } : { items: [issue(1)], endCursor: "c1", hasNextPage: true };
  });
  const read = await readRepoTickets("E:/alpha", NOW);
  assert.deepEqual(read.open.map((i) => i.number), [1, 2]);
  assert.equal(read.openComplete, true);
  assert.equal(read.viewer, null);
});

test("reloadRepo refreshes only the named project's tickets and its lane pull requests", async () => {
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { usePipelineReads } = await import("./pipelineReads.ts");

  const calls: [string, Record<string, unknown>][] = [];
  let holdAlpha = false;
  let releaseAlpha: (() => void) | null = null;
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "list_github_issues" && args.repoPath === "E:/alpha" && args.state === "open" && holdAlpha) {
      await new Promise<void>((r) => { releaseAlpha = r; });
    }
    if (cmd === "get_github_viewer") return "you";
    if (cmd === "list_github_issues") return { items: [], endCursor: null, hasNextPage: false };
    if (cmd === "get_github_pr_readiness") return { number: args.number, state: "OPEN" };
    throw new Error(cmd);
  });

  let api: ReturnType<typeof usePipelineReads> | null = null;
  const Harness = () => {
    api = usePipelineReads(
      ["E:/alpha", "E:/beta"],
      [
        { repoPath: "E:/alpha", repo: null, number: 10 },
        { repoPath: "E:/beta", repo: null, number: 20 },
      ],
    );
    return null;
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() => root.render(createElement(Harness)));
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
    calls.length = 0;

    holdAlpha = true;
    act(() => api!.reloadRepo("E:/alpha"));
    assert.equal(api!.isRefreshing("E:/alpha"), true);
    assert.equal(api!.isRefreshing("E:/beta"), false);

    await act(async () => {
      releaseAlpha?.();
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });
    assert.equal(api!.isRefreshing("E:/alpha"), false);
    assert.ok(calls.some(([cmd, args]) => cmd === "list_github_issues" && args.repoPath === "E:/alpha"));
    assert.ok(calls.some(([cmd, args]) => cmd === "get_github_pr_readiness" && args.repoPath === "E:/alpha"));
    assert.equal(calls.some(([, args]) => args.repoPath === "E:/beta"), false, "beta was not reloaded");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

test("each lane pull request's read records when it started, and a failed read keeps the time of the last one that landed", async () => {
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { usePipelineReads, pullRequestKey } = await import("./pipelineReads.ts");

  let failReadiness = false;
  fakeInvoke(async (cmd, args) => {
    if (cmd === "get_github_viewer") return "you";
    if (cmd === "list_github_issues") return { items: [], endCursor: null, hasNextPage: false };
    if (cmd === "get_github_pr_readiness") {
      if (failReadiness) throw new Error("gh failed");
      return { number: args.number, state: "OPEN" };
    }
    throw new Error(cmd);
  });

  const location = { repoPath: "E:/alpha", repo: null, number: 10 };
  let api: ReturnType<typeof usePipelineReads> | null = null;
  const Harness = () => {
    api = usePipelineReads(["E:/alpha"], [location]);
    return null;
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
  try {
    const before = Date.now();
    act(() => root.render(createElement(Harness)));
    await settle();
    const readAt = api!.readinessReadAt[pullRequestKey(location)];
    assert.equal(typeof readAt === "number" && readAt >= before && readAt <= Date.now(), true);

    failReadiness = true;
    act(() => api!.reloadRepo("E:/alpha"));
    await settle();
    assert.equal(api!.readinessReadAt[pullRequestKey(location)], readAt);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
