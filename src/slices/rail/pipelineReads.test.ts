/// <reference types="node" />
// The ticket pipeline's reads of GitHub (#651, #1115): open tickets paged up to a cap, closed
// tickets since local midnight, and the signed-in login; when they are read again (#1240): the
// selected project with the shared poll, every other project only on demand and never on a timer;
// when each project was last checked; and the one-repository re-read an action card's send waits on.
// GitHub is reached through Tauri's `invoke`, the out-of-process boundary this test fakes.
import { fakeInvoke } from "../../test-support/dom.ts";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import type { GithubIssue } from "../github/types.ts";
import type { PipelineFollowing } from "./pipelineReads.ts";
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

test("rereadRepo refreshes only the named project's tickets and its lane pull requests", async () => {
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
      { open: true },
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
    act(() => void api!.rereadRepo("E:/alpha"));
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
    api = usePipelineReads(["E:/alpha"], [location], { open: true });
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
    act(() => void api!.rereadRepo("E:/alpha"));
    await settle();
    assert.equal(api!.readinessReadAt[pullRequestKey(location)], readAt);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

/**
 * Mounts `usePipelineReads(repoPaths, pullRequests, following)` in a harness component and lets its
 * first reads settle. Set up `fakeInvoke` first. `api` is what the hook returned last; `render`
 * draws the harness again with what changed in what it was given; `unmount` takes it down.
 */
async function mountPipelineReads(repoPaths: string[], pullRequests: PullRequestLocation[], following: PipelineFollowing = { open: true }) {
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { usePipelineReads } = await import("./pipelineReads.ts");
  let api: ReturnType<typeof usePipelineReads> | null = null;
  let given = { repoPaths, pullRequests, ...following };
  const Harness = ({ repoPaths, pullRequests, ...following }: typeof given) => {
    api = usePipelineReads(repoPaths, pullRequests, following);
    return null;
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (changed: Partial<typeof given>) => {
    given = { ...given, ...changed };
    act(() => root.render(createElement(Harness, given)));
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
  };
  await render({});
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

/**
 * Fakes GitHub and records what is read. The function it gives names the projects whose open tickets
 * were read ("E:/alpha") and the pull requests read ("#10") since it was last called, sorted.
 * `fails` makes a read of the repository it is true for fail.
 */
function recordReads(fails: (repoPath: string) => boolean = () => false): () => string[] {
  let seen: string[] = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd === "get_github_viewer") return "you";
    if (cmd === "list_github_issues" && args.state === "open") seen.push(String(args.repoPath));
    if (cmd === "get_github_pr_readiness") seen.push(`#${args.number}`);
    if (fails(String(args.repoPath))) throw new Error("gh failed");
    if (cmd === "list_github_issues") return { items: [], endCursor: null, hasNextPage: false };
    if (cmd === "get_github_pr_readiness") return { number: args.number, state: "OPEN" };
    throw new Error(cmd);
  });
  return () => {
    const since = seen.sort();
    seen = [];
    return since;
  };
}

/** Fakes whether Quay's window is shown. `turn` changes it and lets the harness's reads settle; `restore` puts the real one back. */
function fakeVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  return {
    turn: async (harness: Awaited<ReturnType<typeof mountPipelineReads>>, to: "visible" | "hidden") => {
      state = to;
      await harness.act(async () => void document.dispatchEvent(new Event("visibilitychange")));
      await harness.render({});
    },
    restore: () => void Reflect.deleteProperty(document, "visibilityState"),
  };
}

const ALPHA_PR = { repoPath: "E:/alpha", repo: null, number: 10 };
const BETA_PR = { repoPath: "E:/beta", repo: null, number: 20 };

test("no timer reads any project: an hour passes with no read (#1240)", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    const reads = recordReads();
    const harness = await mountPipelineReads(["E:/alpha", "E:/beta"], [ALPHA_PR, BETA_PR], { open: true, selected: "E:/alpha" });
    try {
      assert.deepEqual(reads(), ["#10", "#20", "E:/alpha", "E:/beta"]);
      harness.act(() => mock.timers.tick(60 * 60_000));
      await harness.render({});
      assert.deepEqual(reads(), []);
    } finally {
      harness.unmount();
    }
  } finally {
    mock.timers.reset();
  }
});

test("a githubChangeSeq bump reads the selected project's tickets and lanes again, and no other project's (#1240)", async () => {
  const reads = recordReads();
  const harness = await mountPipelineReads(["E:/alpha", "E:/beta"], [ALPHA_PR, BETA_PR], { open: false, selected: "e:\\alpha", changeSeq: 4 });
  try {
    reads();
    await harness.render({ changeSeq: 5 });
    assert.deepEqual(reads(), ["#10", "E:/alpha"]);
    await harness.render({});
    assert.deepEqual(reads(), []);
  } finally {
    harness.unmount();
  }
});

test("the pipeline reads GitHub again when the Projects panel opens, and not when it stays open or closes", async () => {
  const reads = recordReads();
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

test("switching to a project reads it and its lanes, and not the one left (#1240)", async () => {
  const reads = recordReads();
  const harness = await mountPipelineReads(["E:/alpha", "E:/beta"], [ALPHA_PR, BETA_PR], { open: true, selected: "E:/alpha" });
  try {
    reads();
    await harness.render({ selected: "E:/beta" });
    assert.deepEqual(reads(), ["#20", "E:/beta"]);
  } finally {
    harness.unmount();
  }
});

test("a project selected while its first read still runs, as at launch, is not read twice (#1240)", async () => {
  let reads = 0;
  fakeInvoke((cmd) => {
    if (cmd === "list_github_issues") reads++;
    return new Promise(() => {});
  });
  const harness = await mountPipelineReads(["E:/alpha"], [], { open: true, selected: "" });
  try {
    const once = reads;
    assert.ok(once > 0);
    await harness.render({ selected: "E:/alpha" });
    assert.equal(reads, once);
  } finally {
    harness.unmount();
  }
});

test("reloadOthers, as after a Merge undo window's merge, reads every project but the selected one (#1240)", async () => {
  const reads = recordReads();
  const harness = await mountPipelineReads(["E:/alpha", "E:/beta"], [ALPHA_PR, BETA_PR], { open: true, selected: "E:/alpha" });
  try {
    reads();
    await harness.act(async () => harness.api.reloadOthers());
    assert.deepEqual(reads(), ["#20", "E:/beta"]);
  } finally {
    harness.unmount();
  }
});

test("a minimized Quay reads only the selected project; what else was never read is read once the window shows (#1240)", async () => {
  const reads = recordReads();
  const quay = fakeVisibility("hidden");
  const harness = await mountPipelineReads(["E:/alpha", "E:/beta"], [ALPHA_PR], { open: true, selected: "E:/alpha" });
  try {
    assert.deepEqual(reads(), ["#10", "E:/alpha"]);
    await harness.render({ pullRequests: [ALPHA_PR, BETA_PR], changeSeq: 1 });
    assert.deepEqual(reads(), ["#10", "E:/alpha"], "a bump and another project's new lane");
    await quay.turn(harness, "visible");
    assert.deepEqual(reads(), ["#20", "E:/beta"]);
    await quay.turn(harness, "hidden");
    await quay.turn(harness, "visible");
    assert.deepEqual(reads(), [], "showing the window again reads nothing that was read before");
  } finally {
    harness.unmount();
    quay.restore();
  }
});

test("reloadOthers while Quay is minimized waits until the window shows, then reads each project once (#1240)", async () => {
  const reads = recordReads();
  const quay = fakeVisibility("visible");
  const harness = await mountPipelineReads(["E:/alpha", "E:/beta"], [ALPHA_PR, BETA_PR], { open: true, selected: "E:/alpha" });
  try {
    reads();
    await quay.turn(harness, "hidden");
    await harness.act(async () => harness.api.reloadOthers());
    // A project added while minimized is due its first read as well, and still is read once.
    await harness.render({ repoPaths: ["E:/alpha", "E:/beta", "E:/gamma"] });
    assert.deepEqual(reads(), [], "a Merge undo window that ends while Quay is minimized");
    await quay.turn(harness, "visible");
    assert.deepEqual(reads(), ["#20", "E:/beta", "E:/gamma"]);
    await quay.turn(harness, "hidden");
    await quay.turn(harness, "visible");
    assert.deepEqual(reads(), [], "the read that waited happens once");
  } finally {
    harness.unmount();
    quay.restore();
  }
});

test("with the Projects panel closed, a project that is not selected waits for it to open for its first read (#1240)", async () => {
  const reads = recordReads();
  const harness = await mountPipelineReads(["E:/alpha", "E:/beta"], [BETA_PR], { open: false, selected: "E:/alpha" });
  try {
    assert.deepEqual(reads(), ["E:/alpha"]);
    await harness.render({ open: true });
    assert.deepEqual(reads(), ["#20", "E:/alpha", "E:/beta"]);
  } finally {
    harness.unmount();
  }
});

test("as polling recovers, the selected project is read again only if its last read failed (#1238, #1240)", async () => {
  let offline = true;
  const reads = recordReads(() => offline);
  const harness = await mountPipelineReads(["E:/alpha", "E:/beta"], [ALPHA_PR], { open: true, selected: "E:/alpha", recoverySeq: 0 });
  try {
    assert.deepEqual(reads(), ["#10", "E:/alpha", "E:/beta"]);
    offline = false;
    await harness.render({ recoverySeq: 1 });
    assert.deepEqual(reads(), ["#10", "E:/alpha"], "beta, which failed too, is not selected");
    await harness.render({ recoverySeq: 2 });
    assert.deepEqual(reads(), [], "a project whose read landed is not read again");

    offline = true;
    await harness.render({ pullRequests: [ALPHA_PR, { ...ALPHA_PR, number: 11 }] });
    assert.deepEqual(reads(), ["#11"], "a new lane is read alone");
    offline = false;
    await harness.render({ recoverySeq: 3 });
    assert.deepEqual(reads(), ["#10", "#11", "E:/alpha"], "a new lane whose read failed");
  } finally {
    harness.unmount();
  }
});

test("a project is checked when its last read finishes, lanes and all; a failed read leaves the time as it was (#1240)", async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  let offline = false;
  let landLane = () => {};
  fakeInvoke(async (cmd, args) => {
    if (offline) throw new Error("gh failed");
    if (cmd === "get_github_viewer") return "you";
    if (cmd === "list_github_issues") return { items: [], endCursor: null, hasNextPage: false };
    await new Promise<void>((resolve) => (landLane = resolve));
    return { number: args.number, state: "OPEN" };
  });
  try {
    const harness = await mountPipelineReads(["E:/alpha"], [ALPHA_PR]);
    try {
      assert.equal(harness.api.checkedAt("E:/alpha"), null, "its lane's pull request is still being read");
      mock.timers.tick(5_000);
      await harness.act(async () => landLane());
      assert.equal(harness.api.checkedAt("e:\\alpha"), NOW + 5_000);

      // Send's re-read moves the time as well, once it has finished.
      mock.timers.tick(60_000);
      await harness.act(async () => {
        const reread = harness.api.rereadRepo("E:/alpha");
        mock.timers.tick(2_000);
        landLane();
        await reread;
      });
      assert.equal(harness.api.checkedAt("E:/alpha"), NOW + 67_000);

      offline = true;
      mock.timers.tick(60_000);
      await harness.act(async () => void (await harness.api.rereadRepo("E:/alpha")));
      assert.equal(harness.api.checkedAt("E:/alpha"), NOW + 67_000);

      await harness.render({ repoPaths: [], pullRequests: [] });
      assert.equal(harness.api.checkedAt("E:/alpha"), null, "a project no longer given keeps no time");
    } finally {
      harness.unmount();
    }
  } finally {
    mock.timers.reset();
  }
});
