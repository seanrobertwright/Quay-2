/// <reference types="node" />
// The ticket pipeline's reads of GitHub (#651, #1115): open tickets paged up to a cap, closed
// tickets since local midnight, and the signed-in login; when they are read again, including when
// the Projects panel opens; and the one-repository re-read an action card's send waits on. GitHub
// is reached through Tauri's `invoke`, the out-of-process boundary this test fakes.
import { fakeInvoke } from "../../test-support/dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { GithubIssue } from "../github/types.ts";
import type { PullRequestLocation } from "../companion/usePullRequestReadiness.ts";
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

/**
 * Mounts `usePipelineReads(repoPaths, pullRequests, open)` in a harness component and lets its first
 * reads settle. Set up `fakeInvoke` first. `api` is what the hook returned last; `render` draws the
 * harness again with the panel `open` or not; `unmount` takes it down.
 */
async function mountPipelineReads(repoPaths: string[], pullRequests: PullRequestLocation[], open = true) {
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { usePipelineReads } = await import("./pipelineReads.ts");
  let api: ReturnType<typeof usePipelineReads> | null = null;
  const Harness = (props: { open: boolean }) => {
    api = usePipelineReads(repoPaths, pullRequests, props.open);
    return null;
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (props: { open: boolean }) => {
    act(() => root.render(createElement(Harness, props)));
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
  };
  await render({ open });
  return {
    get api() {
      return api!;
    },
    act,
    render,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

test("the pipeline reads GitHub again when the Projects panel opens, and not when it stays open or closes", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "get_github_viewer") return "you";
    if (cmd === "list_github_issues") return { items: [], endCursor: null, hasNextPage: false };
    if (cmd === "get_github_pr_readiness") return { number: args.number, state: "OPEN" };
    throw new Error(cmd);
  });
  /** The repositories whose open tickets were read, and the pull requests read, since the last look. */
  const reads = () => {
    const seen = calls.flatMap(([cmd, args]) =>
      cmd === "list_github_issues" && args.state === "open" ? [`${args.repoPath}`] : cmd === "get_github_pr_readiness" ? [`#${args.number}`] : [],
    );
    calls.length = 0;
    return seen.sort();
  };
  const harness = await mountPipelineReads(["E:/alpha", "E:/beta"], [{ repoPath: "E:/alpha", repo: null, number: 10 }]);
  try {
    assert.deepEqual(reads(), ["#10", "E:/alpha", "E:/beta"], "one read when it mounts open");
    await harness.render({ open: true });
    assert.deepEqual(reads(), []);
    await harness.render({ open: false });
    assert.deepEqual(reads(), []);
    await harness.render({ open: true });
    assert.deepEqual(reads(), ["#10", "E:/alpha", "E:/beta"], "a read when it opens");
  } finally {
    harness.unmount();
  }
});

test("rereadRepo re-reads one repository and its lanes' pull requests, keeps what it read, and resolves to it once every read settles", async () => {
  const { pullRequestKey } = await import("./pipelineReads.ts");
  let title = "Before";
  let failTickets = false;
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === "get_github_viewer") return "you";
    if (cmd === "list_github_issues") {
      if (failTickets) throw new Error("gh failed");
      return { items: args.state === "open" ? [{ ...issue(7), title }] : [], endCursor: null, hasNextPage: false };
    }
    if (cmd === "get_github_pr_readiness") return { number: args.number, state: "OPEN", headRefOid: title };
    throw new Error(cmd);
  });
  const alphaPr = { repoPath: "E:/alpha", repo: null, number: 10 };
  const harness = await mountPipelineReads(["E:/alpha", "E:/beta"], [alphaPr, { repoPath: "E:/beta", repo: null, number: 20 }]);
  try {
    calls.length = 0;
    title = "After";
    let reread: Awaited<ReturnType<typeof harness.api.rereadRepo>> | null = null;
    await harness.act(async () => {
      reread = await harness.api.rereadRepo("e:/alpha/");
    });
    assert.equal(reread!.tickets?.open[0].title, "After");
    assert.deepEqual(reread!.pullRequests.map((p) => `${p.location.number} ${p.read.headRefOid}`), ["10 After"]);
    assert.equal(calls.some(([, args]) => args.repoPath === "E:/beta"), false, "beta was not re-read");
    assert.equal(harness.api.tickets["E:/alpha"]?.open[0].title, "After", "the panel draws from the new read, under its own spelling of the path");
    assert.equal(Object.keys(harness.api.tickets).length, 2);
    assert.equal(harness.api.readiness[pullRequestKey(alphaPr)]?.headRefOid, "After");

    failTickets = true;
    await harness.act(async () => {
      reread = await harness.api.rereadRepo("E:/alpha");
    });
    assert.equal(reread!.tickets, null);
    assert.equal(reread!.pullRequests.length, 1);
  } finally {
    harness.unmount();
  }
});
