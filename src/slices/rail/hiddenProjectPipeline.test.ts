/// <reference types="node" />
// The ticket pipeline and the action cards with a hidden project (#1188): `useProjectsPipeline`
// makes no GitHub reads for a hidden project and offers no card for it, its cards leave room for
// another project's under the cap, hiding or showing it writes nothing to the card record, and once
// it is shown its reads start again and its cards are worked out from what they read. GitHub is
// reached through Tauri's `invoke`, the out-of-process boundary this test fakes; the card record
// through the card ports' `recordCardEvent`.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GithubIssue } from "../github/types.ts";
import type { LinkSlot, TerminalInfo } from "../terminal/types.ts";
import type { Project } from "../workspace/types.ts";
import type { CompanionLinking } from "../companion/Companion.tsx";
import type { AppCardPorts } from "../action-cards/cardPorts.ts";
import type { CardEvent } from "../action-cards/cardRecord.ts";
import type { ProjectsPipeline } from "./TicketPipeline.tsx";
import type { PipelineMoves } from "./useProjectsPipeline.ts";
import { eventText, pullRequest, ticket } from "../../test-support/actionCards.ts";
import { memoryStorage } from "../companion/fixtures/companionFixtures.ts";
import { readCardStore } from "../action-cards/cardStore.ts";

const { useProjectsPipeline } = await import("./useProjectsPipeline.ts");
const { useCardStore } = await import("../action-cards/useCardStore.ts");

const MIN = 60_000;

/** Project `name` at `E:/<name>`, whose tickets come from `owner/<name>`. */
const project = (name: string, hidden = false): Project => ({ path: `E:/${name}`, name, terminal_ids: [], hidden });

/** The name of the project at `repoPath`, which is also its repository's name under `owner/`. */
const repoName = (repoPath: string) => repoPath.slice("E:/".length);

/** Open ticket `number` in `owner/<repo>`, ready for an agent. */
const ready = (repo: string, number: number): GithubIssue =>
  ticket(number, { labels: [{ name: "ready-for-agent" }], url: `https://github.com/owner/${repo}/issues/${number}` });

const slot = (number: number, at: number): LinkSlot => ({ repo: null, number, source: "launch", pinned: false, at });

/** An idle Claude Code terminal in `folder`, three minutes idle, holding ticket #1 and pull request #574 of its project. */
const laneTerminal = (id: string, folder: string): TerminalInfo => ({
  id,
  name: id,
  project_path: folder,
  run_kind: "claude",
  permission_mode: "normal",
  live_mode: "normal",
  claude_status: "idle",
  status_since: Date.now() - 3 * MIN,
  auto_approved_count: 0,
  link: { ticket: slot(1, Date.now() - 60 * MIN), pull_request: slot(574, Date.now() - 30 * MIN), candidates: [] },
});

const linking: CompanionLinking = {
  linkOf: (terminal) => terminal.link ?? null,
  pin: () => {},
  unpin: () => {},
  choices: () => [],
  loadChoices: () => {},
};

interface Given {
  projects: Project[];
  terminals: TerminalInfo[];
}

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

/** Lets every read in flight land. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  });

/**
 * Renders `useProjectsPipeline` over `given`, with GitHub faked by `tickets` (each repository
 * path's open tickets, which may wait) and pull request #574 read open in each repository. Gives the pipeline as
 * last drawn, every GitHub read made, every card record line written, and `rerender` to change what
 * is given.
 */
async function renderPipeline(given: Given, tickets: (repoPath: string) => GithubIssue[] | Promise<GithubIssue[]>) {
  const reads: string[] = [];
  const events: CardEvent[] = [];
  fakeInvoke(async (cmd, args) => {
    const repoPath = String(args.repoPath);
    if (cmd === "get_github_viewer") return "you";
    if (cmd === "list_github_issues") {
      reads.push(`${cmd} ${repoPath} ${String(args.state)}`);
      return { items: args.state === "open" ? await tickets(repoPath) : [], endCursor: null, hasNextPage: false };
    }
    if (cmd === "get_github_pr_readiness") {
      reads.push(`${cmd} ${repoPath} #${String(args.number)}`);
      const repo = `owner/${repoName(repoPath)}`;
      return pullRequest(Number(args.number), { repo, url: `https://github.com/${repo}/pull/${String(args.number)}` });
    }
    throw new Error(`unexpected ${cmd}`);
  });
  const moves = {
    onOpenTicket: () => {},
    start: {} as PipelineMoves["start"],
    onMore: () => {},
    onMerge: () => {},
    cardPorts: { recordCardEvent: (event: CardEvent) => void events.push(event) } as unknown as AppCardPorts,
  } satisfies PipelineMoves;
  const storage = memoryStorage();
  let current = given;
  let pipeline: ProjectsPipeline | null = null;
  const Harness = () => {
    const cardStore = useCardStore(storage);
    pipeline = useProjectsPipeline(current.terminals, current.projects, {}, linking, () => false, moves, cardStore, { open: true }, true).pipeline;
    return null;
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  act(() => root.render(createElement(Harness)));
  await settle();
  return {
    reads,
    events,
    storage,
    pipeline: () => pipeline!,
    rerender: async (next: Given) => {
      current = next;
      act(() => root.render(createElement(Harness)));
      await settle();
    },
  };
}

test("the ticket pipeline makes no GitHub reads for a hidden project, and reads again once it is shown", async () => {
  const alpha = project("alpha");
  const hidden = project("hidden", true);
  const terminals = [laneTerminal("h1", "E:/hidden/.worktrees/feat-1")];
  const view = await renderPipeline({ projects: [alpha, hidden], terminals }, () => []);

  assert.deepEqual(view.reads.filter((r) => r.includes("E:/hidden")), [], "no read of the hidden project's tickets or its lanes' pull requests");
  assert.ok(view.reads.includes("list_github_issues E:/alpha open"));

  view.reads.length = 0;
  await view.rerender({ projects: [alpha, { ...hidden, hidden: false }], terminals });
  assert.deepEqual(
    view.reads.filter((r) => r.includes("E:/hidden")).sort(),
    ["get_github_pr_readiness E:/hidden #574", "list_github_issues E:/hidden closed", "list_github_issues E:/hidden open"],
  );
});

test("action cards offer no card for a hidden project or its worktrees, even after it was read while visible", async () => {
  const alpha = project("alpha");
  const beta = project("beta");
  const terminals = [laneTerminal("b1", "E:/beta/.worktrees/feat-1")];
  const view = await renderPipeline({ projects: [alpha, beta], terminals }, (repoPath) => [ready(repoName(repoPath), 7)]);
  const drawn = () => {
    const pipeline = view.pipeline();
    return [...pipeline.cardsOf!("E:/alpha"), ...pipeline.cardsOf!("E:/beta")].map((card) => `${card.projectPath} ${card.type} #${card.number}`).sort();
  };
  assert.deepEqual(drawn(), ["E:/alpha implement #7", "E:/beta implement #7", "E:/beta review #574"]);

  await view.rerender({ projects: [alpha, { ...beta, hidden: true }], terminals });
  assert.deepEqual(drawn(), ["E:/alpha implement #7"]);
  assert.equal(view.pipeline().laneCardOf!(terminals[0]), null, "no Review card on the hidden project's worktree lane");
});

test("a hidden project's cards do not count toward the limit of 10 open cards, so they free room for another project's", async () => {
  const names = Array.from({ length: 11 }, (_, i) => `p${String(i).padStart(2, "0")}`);
  const view = await renderPipeline({ projects: names.map((name) => project(name)), terminals: [] }, (repoPath) => [ready(repoName(repoPath), 7)]);
  const drawn = () => names.flatMap((name) => view.pipeline().cardsOf!(`E:/${name}`)).map((card) => `${card.projectPath} ${card.open ? "open" : "chip"}`);
  // Eleven cards: the first ten in project order start open, the eleventh as a chip.
  assert.deepEqual(drawn(), [...names.slice(0, 10).map((name) => `E:/${name} open`), "E:/p10 chip"]);

  // Hiding the first project, read while it was visible, leaves its slot to the eleventh.
  await view.rerender({ projects: names.map((name, i) => project(name, i === 0)), terminals: [] });
  assert.deepEqual(drawn(), names.slice(1).map((name) => `E:/${name} open`));
});

test("hiding or showing a project writes no card record line, and its open cards are not judged gone", async () => {
  const alpha = project("alpha");
  const beta = project("beta");
  const terminals = [laneTerminal("b1", "E:/beta/.worktrees/feat-1")];
  const view = await renderPipeline({ projects: [alpha, beta], terminals }, (repoPath) => [ready(repoName(repoPath), 7)]);
  assert.deepEqual(view.events.map(eventText).sort(), ["shown implement #7", "shown implement #7", "shown review #574"]);
  const shownBefore = readCardStore(view.storage).shown;
  const idsBefore = view.pipeline().cardsOf!("E:/beta").map((card) => card.cardId);
  view.events.length = 0;

  await view.rerender({ projects: [alpha, { ...beta, hidden: true }], terminals });
  assert.deepEqual(view.events.map(eventText), [], "hiding writes nothing to the card record");
  assert.deepEqual(readCardStore(view.storage).shown, shownBefore, "the hidden project's cards keep their shown records");

  await view.rerender({ projects: [alpha, beta], terminals });
  assert.deepEqual(view.events.map(eventText), [], "showing writes nothing to the card record");
  assert.deepEqual(view.pipeline().cardsOf!("E:/beta").map((card) => card.cardId), idsBefore, "the same cards come back, under their card_ids");
});

test("once a hidden project is shown, its cards are worked out from what a new read finds, not from the read before it was hidden", async () => {
  const alpha = project("alpha");
  const beta = project("beta");
  let betaTickets = [ready("beta", 7)];
  let betaRead: Promise<void> = Promise.resolve();
  const view = await renderPipeline({ projects: [alpha, beta], terminals: [] }, async (repoPath) => {
    if (repoPath !== "E:/beta") return [ready("alpha", 3)];
    await betaRead;
    return betaTickets;
  });
  const betaCards = () => view.pipeline().cardsOf!("E:/beta").map((card) => `${card.type} #${card.number}`);
  assert.deepEqual(betaCards(), ["implement #7"]);

  await view.rerender({ projects: [alpha, { ...beta, hidden: true }], terminals: [] });
  // While beta is hidden, #7 is taken and #8 becomes the next ticket for an agent.
  betaTickets = [ready("beta", 8)];
  let land = () => {};
  betaRead = new Promise((resolve) => (land = resolve));

  await view.rerender({ projects: [alpha, beta], terminals: [] });
  assert.deepEqual(betaCards(), [], "no card from the read made before beta was hidden");
  assert.equal(view.pipeline().listsOf("E:/beta"), null, "beta's lists wait for the new read too");

  land();
  await settle();
  assert.deepEqual(betaCards(), ["implement #8"]);
});
