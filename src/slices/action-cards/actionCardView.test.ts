/// <reference types="node" />
// Component tests for the Implement ticket action card (#1109) in the real `ProjectsPanel`: where
// it is drawn, the confirm row and its focus moves, and what a send or a refusal shows. The card's
// ports are in-memory fakes, so the real `sendCard` runs and nothing out of process is reached.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { TerminalInfo } from "../terminal/types.ts";
import type { Project } from "../workspace/types.ts";
import type { ProjectsPipeline } from "../rail/TicketPipeline.tsx";
import { implementCard, ticket as issue } from "../../test-support/actionCards.ts";
import type { BranchUse, CardPorts } from "./sendCard.ts";

const { ProjectsPanel } = await import("../rail/ProjectsPanel.tsx");

const ALPHA: Project = { path: "E:/alpha", name: "alpha", terminal_ids: [] };

const card = (number: number) => implementCard(number, { projectPath: ALPHA.path, readAt: Date.now() - 3 * 60_000 });

const TERMINAL = { id: "t9", name: "wt-2-ticket-2" } as TerminalInfo;

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

/** Lets the fake ports' promises settle and React draw what they changed. */
const settle = () => act(async () => {});

async function render(cardNumber: number, fakes: { branch?: BranchUse; fetchFails?: boolean; defaultBranchFails?: boolean } = {}) {
  fakeInvoke(async () => null);
  const calls: string[] = [];
  const ports: CardPorts = {
    defaultBranch: async () => {
      if (fakes.defaultBranchFails) throw new Error("not a git repository");
      return "main";
    },
    repoExists: async () => true,
    branchUse: async () => fakes.branch ?? "free",
    fetchBranch: async (_repo, branch) => {
      calls.push(`fetch ${branch}`);
      if (fakes.fetchFails) throw new Error("Could not resolve host");
    },
    createWorktree: async (_repo, request) => (calls.push(`create ${request.branch} ${request.startPoint}`), TERMINAL),
    linkTicket: (terminal, ticket) => void calls.push(`link ${terminal.id} #${ticket}`),
  };
  const pipeline: ProjectsPipeline = {
    laneOf: () => null,
    listsOf: () => ({
      lists: { ready: { shown: [issue(1), issue(2), issue(3)], more: 6 }, blocked: { shown: [], more: 0 }, mergedToday: 0 },
      complete: true,
    }),
    onMerge: () => {},
    onOpenTicket: () => {},
    onClose: () => {},
    start: { implement: () => {}, triage: () => {}, newWorktree: () => {} },
    onMore: () => {},
    cardsOf: () => [card(cardNumber)],
    cardPorts: ports,
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  act(() =>
    root.render(
      createElement(ProjectsPanel, {
        projects: [ALPHA],
        activeProject: ALPHA.path,
        terminals: [],
        activeTerminalId: null,
        bridgePort: 0,
        projectWorktrees: {},
        onSelectTerminal: () => {},
        onCloseTerminal: () => {},
        onNewTerminal: () => {},
        onSelectProject: () => {},
        onAddProject: () => {},
        onRemoveProject: () => {},
        pipeline,
      }),
    ),
  );
  await settle();
  return { container, calls };
}

const buttonNamed = (scope: HTMLElement, name: string) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);
const cardIn = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-action-card]")!;
/** The text of the label whose `for` is `field`'s id. */
const labelOf = (container: HTMLElement, field: HTMLElement) => container.querySelector(`label[for="${field.id}"]`)?.textContent?.trim();

test("the card is a section named by its type and number, drawn in its ticket's row, with its age, why line, labelled fields and prompt preview", async () => {
  const { container } = await render(2);
  const row = container.querySelector<HTMLElement>("[data-ticket='2']")!;
  const section = cardIn(container);
  assert.equal(row.contains(section), true);
  assert.equal(section.tagName, "SECTION");
  assert.equal(document.getElementById(section.getAttribute("aria-labelledby")!)?.textContent, "Implement ticket #2");
  assert.equal(section.querySelector("[data-card-age]")?.textContent, "as of 3 min ago");
  assert.equal(section.querySelector("[data-card-why]")?.textContent, "#2 is next on Ready to start for an agent");
  const select = section.querySelector("select")!;
  const input = section.querySelector("input")!;
  assert.equal(labelOf(container, select), "Send to");
  assert.equal(select.options[0].textContent, "New worktree with Claude Code");
  assert.equal(labelOf(container, input), "Branch");
  assert.equal(input.value, "feat/2-ticket-2");
  assert.equal(section.querySelector("[data-card-base]")?.textContent, "from origin/main, fetched just before sending");
  assert.match(section.querySelector("[data-card-prompt]")?.textContent ?? "", /^Quay hands you ticket #2 in owner\/repo .* You are on branch `feat\/2-ticket-2`, made from `origin\/main`\./);
  assert.notEqual(buttonNamed(section, "Start in new worktree"), undefined);
  const implement = buttonNamed(row, "Implement");
  assert.equal(implement !== undefined && !section.contains(implement), true, "the row keeps its own Implement button, outside the card");
});

test("a card whose ticket is past the three rows shown gets its row after them, before the +N link", async () => {
  const { container } = await render(9);
  const ready = container.querySelector<HTMLElement>("[aria-label='Ready to start']")!;
  assert.deepEqual([...ready.querySelectorAll("[data-ticket]")].map((r) => r.getAttribute("data-ticket")), ["1", "2", "3", "9"]);
  assert.equal(ready.querySelector("[data-ticket='9']")!.contains(cardIn(container)), true);
  assert.equal(ready.lastElementChild?.textContent, "+6");
});

test("Start opens the confirm row with focus on Send, and Back returns focus to Start", async () => {
  const { container } = await render(2);
  const section = cardIn(container);
  act(() => buttonNamed(section, "Start in new worktree")!.click());
  assert.match(section.querySelector("[data-card-confirm]")?.textContent ?? "", /Fetches origin\/main, creates the branch feat\/2-ticket-2, starts Claude Code with the prompt and links it to the ticket\./);
  assert.equal(document.activeElement?.textContent, "Send");
  act(() => buttonNamed(section, "Back")!.click());
  assert.equal(section.querySelector("[data-card-confirm]") === null, true);
  assert.equal(document.activeElement?.textContent, "Start in new worktree");
});

test("Send creates the worktree from origin, links the ticket and says where it sent, politely", async () => {
  const { container, calls } = await render(2);
  act(() => buttonNamed(cardIn(container), "Start in new worktree")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, ["fetch main", "create feat/2-ticket-2 origin/main", "link t9 #2"]);
  const status = container.querySelector<HTMLElement>("[data-pipeline] [role='status']")!;
  assert.equal(status.getAttribute("aria-live"), "polite");
  assert.equal(status.textContent, "Sent to wt-2-ticket-2");
});

test("a failed fetch shows one alert and creates nothing", async () => {
  const { container, calls } = await render(2, { fetchFails: true });
  act(() => buttonNamed(cardIn(container), "Start in new worktree")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, ["fetch main"]);
  const alerts = [...cardIn(container).querySelectorAll("[role='alert']")].map((a) => a.textContent);
  assert.deepEqual(alerts, ["Couldn't fetch origin, so nothing was sent"]);
  assert.equal(document.activeElement?.tagName, "SELECT");
});

test("a taken branch moves focus to the Branch field", async () => {
  const { container, calls } = await render(2, { branch: "taken" });
  act(() => buttonNamed(cardIn(container), "Start in new worktree")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(cardIn(container).querySelector("[role='alert']")?.textContent, "The branch feat/2-ticket-2 is already used by a branch or a worktree, so nothing was sent");
  assert.equal(document.activeElement === cardIn(container).querySelector("input"), true);
});

test("a default branch that can't be read keeps Start disabled and says so, instead of guessing one", async () => {
  const { container } = await render(2, { defaultBranchFails: true });
  const section = cardIn(container);
  assert.equal(section.querySelector("[data-card-base]")?.textContent, "Couldn't read the default branch, so the card can't start");
  assert.equal(section.textContent?.includes("origin/master"), false);
  assert.equal(buttonNamed(section, "Start in new worktree")?.disabled, true);
});
