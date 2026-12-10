/// <reference types="node" />
// The ticket pipeline's reads as its moves cause them: closing a ticket from a lane or a list
// reports the change to the app, as every GitHub change Quay makes does (#1239), and reads again
// only the project it was in; a row's Refresh restarts a stopped poll (#1238); and each project that
// is not selected says when it was last checked, which an action card's Send moves (#1240). GitHub is
// reached through Tauri's `invoke`, the out-of-process boundary this test fakes.
import { fakeInvoke, mount, unmount } from "../../test-support/dom.ts";
import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import type { Project } from "../workspace/types.ts";
import type { LaneRead } from "../github/pendingHeads.ts";
import type { CompanionLinking } from "../companion/Companion.tsx";
import type { ProjectsPipeline } from "./TicketPipeline.tsx";
import type { PipelineMoves } from "./useProjectsPipeline.ts";
import type { AppCardPorts } from "../action-cards/cardPorts.ts";
import type { TerminalInfo } from "../terminal/types.ts";
import { pullRequest, ticket } from "../../test-support/actionCards.ts";
import { memoryStorage } from "../companion/fixtures/companionFixtures.ts";

const { useProjectsPipeline } = await import("./useProjectsPipeline.ts");
const { useCardStore } = await import("../action-cards/useCardStore.ts");

afterEach(async () => {
  await unmount();
  fakeInvoke((cmd) => Promise.reject(new Error(`no fake for ${cmd}`)));
});

const projects: Project[] = [{ path: "E:/alpha", name: "alpha", terminal_ids: [] }];
const linking: CompanionLinking = { linkOf: () => null, pin: () => {}, unpin: () => {}, choices: () => [], loadChoices: () => {} };

/** Renders the pipeline over one project, with Close answered by `close`, and hands it back with what it reported. */
async function render(close: () => unknown) {
  const acted: unknown[] = [];
  const commands: string[] = [];
  let restarts = 0;
  fakeInvoke(async (cmd) => {
    commands.push(cmd);
    if (cmd === "close_github_issue") return close();
    if (cmd === "get_github_viewer") return "you";
    return { items: [], endCursor: null, hasNextPage: false };
  });
  const moves: PipelineMoves = {
    onOpenTicket: () => {},
    start: {} as PipelineMoves["start"],
    onMore: () => {},
    onMerge: () => {},
    onActed: (at) => acted.push(at),
    onOperatorRefresh: () => void restarts++,
  };
  const storage = memoryStorage();
  const held: { pipeline: ProjectsPipeline | null } = { pipeline: null };
  const Harness = () => {
    const cardStore = useCardStore(storage);
    held.pipeline = useProjectsPipeline([], projects, {}, linking, () => false, moves, cardStore, { open: true }, true).pipeline;
    return null;
  };
  await mount(createElement(Harness));
  return {
    acted,
    commands,
    restarts: () => restarts,
    refresh: () => act(async () => held.pipeline?.onRefresh?.("E:/alpha")),
    close: () => act(async () => held.pipeline?.onClose("E:/alpha", { repo: null, number: 5 }, "COMPLETED")),
  };
}

test("closing a ticket from the pipeline reports the change", async () => {
  const view = await render(() => null);
  await view.close();
  assert.deepEqual(view.acted, [{ repoPath: "E:/alpha", repo: null }]);
});

test("a close GitHub refuses reports nothing", async () => {
  const view = await render(() => {
    throw new Error("no");
  });
  await view.close();
  assert.deepEqual(view.acted, []);
});

test("a row's Refresh reads its project and restarts a stopped poll; a close does not", async () => {
  const view = await render(() => null);
  await view.close();
  assert.equal(view.restarts(), 0);
  const before = view.commands.length;
  await view.refresh();
  assert.equal(view.restarts(), 1);
  assert.ok(view.commands.slice(before).includes("list_github_issues"));
});

const PROJECTS: Project[] = [
  { path: "E:/alpha", name: "alpha", terminal_ids: [] },
  { path: "E:/beta", name: "beta", terminal_ids: [] },
];
const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

/** A terminal in a worktree of beta, which holds ticket #1 and pull request #574. */
const BETA_LANE: TerminalInfo = {
  id: "b1",
  name: "b1",
  project_path: "E:/beta/.wt/feat-1",
  run_kind: "claude",
  permission_mode: "normal",
  live_mode: "normal",
  claude_status: "idle",
  auto_approved_count: 0,
  link: {
    ticket: { repo: null, number: 1, source: "launch", pinned: false, at: NOW },
    pull_request: { repo: null, number: 574, source: "launch", pinned: false, at: NOW },
    candidates: [],
  },
};

/**
 * Renders the pipeline over alpha, which is selected, and beta, whose lane is `BETA_LANE` and which
 * has ticket #7 ready for an agent with the title `title` gives, and a failing check on the lane's
 * pull request once that is "After". `reads` names the projects whose open tickets were read since
 * it was last called.
 */
async function renderTwo(title = () => "Ticket 7") {
  let seen: string[] = [];
  fakeInvoke(async (cmd, args) => {
    if (cmd === "close_github_issue") return null;
    if (cmd === "get_github_viewer") return "you";
    if (cmd === "get_github_pr_readiness") return pullRequest(574, { checks: { failing: title() === "After" ? 1 : 0, pending: 0, skipped: 0, passing: 4 } });
    if (args.state !== "open") return { items: [], endCursor: null, hasNextPage: false };
    seen.push(String(args.repoPath));
    const items = args.repoPath === "E:/beta" ? [ticket(7, { title: title(), labels: [{ name: "ready-for-agent" }] })] : [];
    return { items, endCursor: null, hasNextPage: false };
  });
  const moves: PipelineMoves = {
    onOpenTicket: () => {},
    start: {} as PipelineMoves["start"],
    onMore: () => {},
    onMerge: () => {},
    cardPorts: { recordCardEvent: () => {} } as unknown as AppCardPorts,
  };
  const linkingOf: CompanionLinking = { ...linking, linkOf: (terminal) => terminal.link ?? null };
  const storage = memoryStorage();
  const held: { pipeline: ProjectsPipeline | null; reloadOthers: () => void; laneReads: readonly LaneRead[] } = { pipeline: null, reloadOthers: () => {}, laneReads: [] };
  const Harness = ({ selected }: { selected: string }) => {
    const cardStore = useCardStore(storage);
    const state = useProjectsPipeline([BETA_LANE], PROJECTS, {}, linkingOf, () => false, moves, cardStore, { open: true, selected }, true);
    Object.assign(held, state);
    return null;
  };
  const select = (selected: string) => mount(createElement(Harness, { selected }));
  await select("E:/alpha");
  return {
    select,
    pipeline: () => held.pipeline!,
    laneReads: () => held.laneReads,
    reloadOthers: () => act(async () => held.reloadOthers()),
    reads: () => {
      const since = seen.sort();
      seen = [];
      return since;
    },
  };
}

test("each project but the selected one says when it was last checked (#1240)", async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    const view = await renderTwo();
    assert.equal(view.pipeline().checkedAt?.("E:/alpha"), null);
    assert.equal(view.pipeline().checkedAt?.("E:/beta"), NOW);
    mock.timers.tick(60_000);
    await view.select("E:/beta");
    assert.equal(view.pipeline().checkedAt?.("E:/alpha"), NOW);
    assert.equal(view.pipeline().checkedAt?.("E:/beta"), null);
  } finally {
    mock.timers.reset();
  }
});

test("a card's Send reads its project at once, and the answer moves that row's lists, lane and checked time (#1240)", async () => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  try {
    let title = "Before";
    const view = await renderTwo(() => title);
    const card = view.pipeline().cardsOf!("E:/beta").find((c) => c.type === "implement");
    assert.ok(card);
    view.reads();
    assert.notEqual(view.pipeline().laneOf(BETA_LANE)?.needsYou, "Failing");
    title = "After";
    mock.timers.tick(60_000);
    const reread = await act(() => view.pipeline().cardPorts!.rereadRepo(card));
    assert.equal(reread.type === "implement" && reread.ticket?.title, "After", "Send checks the card against this read");
    assert.deepEqual(view.reads(), ["E:/beta"]);
    assert.deepEqual(view.pipeline().listsOf("E:/beta")?.lists.ready.shown.map((t) => t.title), ["After"]);
    assert.equal(view.pipeline().laneOf(BETA_LANE)?.needsYou, "Failing");
    assert.equal(view.pipeline().checkedAt?.("E:/beta"), NOW + 60_000);
  } finally {
    mock.timers.reset();
  }
});

test("closing a ticket in a project that is not selected reads that project again, and no other (#1240)", async () => {
  const view = await renderTwo();
  view.reads();
  // A lane's ticket is closed from its terminal's folder, here a worktree of beta.
  await act(async () => view.pipeline().onClose(BETA_LANE.project_path, { repo: null, number: 1 }, "COMPLETED"));
  assert.deepEqual(view.reads(), ["E:/beta"]);
});

test("after a Merge undo window's merge, the projects that are not selected are read again (#1240)", async () => {
  const view = await renderTwo();
  view.reads();
  await view.reloadOthers();
  assert.deepEqual(view.reads(), ["E:/beta"]);
});

test("what each lane read is given with where its pull request is, for the checks probe (#1241)", async () => {
  const before = Date.now();
  const view = await renderTwo();
  const [{ readAt }] = view.laneReads();
  assert.ok(readAt >= before && readAt <= Date.now());
  assert.deepEqual(
    view.laneReads().map(({ location, read }) => [location.repoPath, location.repo, location.number, read.number, read.checks.passing]),
    [["E:/beta", null, 574, 574, 4]],
  );
});
