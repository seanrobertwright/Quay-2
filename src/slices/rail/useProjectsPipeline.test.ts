/// <reference types="node" />
// The ticket pipeline's Close (#1239): closing a ticket from a lane or a list reports the change to
// the app, as every GitHub change Quay makes does, and a row's Refresh restarts a stopped poll (#1238). GitHub is reached through Tauri's `invoke`, the
// out-of-process boundary this test fakes.
import { fakeInvoke, mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import type { Project } from "../workspace/types.ts";
import type { CompanionLinking } from "../companion/Companion.tsx";
import type { ProjectsPipeline } from "./TicketPipeline.tsx";
import type { PipelineMoves } from "./useProjectsPipeline.ts";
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
    held.pipeline = useProjectsPipeline([], projects, {}, linking, () => false, moves, cardStore, true, true).pipeline;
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
