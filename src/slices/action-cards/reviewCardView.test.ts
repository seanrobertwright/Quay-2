/// <reference types="node" />
// Component tests for the Review changes action card (#1113) in the real `ProjectsPanel`: where it
// is drawn, what it says, the confirm row and its focus moves, Edit prompt, and what a send or a
// refusal shows.
// The card's ports are in-memory fakes, so the real `sendCard` runs and nothing out of process is
// reached.
import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { TerminalInfo, TerminalLink } from "../terminal/types.ts";
import type { Project } from "../workspace/types.ts";
import type { ProjectsPipeline } from "../rail/TicketPipeline.tsx";
import type { TicketLane } from "../rail/ticketLane.ts";
import { reviewCard } from "../../test-support/actionCards.ts";
import type { CardPorts } from "./sendCard.ts";
import type { ReviewCard } from "./actionCards.ts";

const { ProjectsPanel } = await import("../rail/ProjectsPanel.tsx");

const ALPHA: Project = { path: "E:/alpha", name: "alpha", terminal_ids: [] };
const FOLDER = "E:/alpha/.worktrees/feat-574";

const LINK: TerminalLink = {
  ticket: { repo: null, number: 573, source: "launch", pinned: false, at: 1 },
  pull_request: { repo: null, number: 574, source: "branch", pinned: false, at: 2 },
  candidates: [],
};

/** The lane's terminal as the backend reports it: idle Claude Code in the pull request's worktree, holding #573 and PR #574. */
const LANE_TERMINAL: TerminalInfo = {
  id: "t3",
  name: "claude-3",
  project_path: ALPHA.path,
  run_kind: "claude",
  permission_mode: "normal",
  live_mode: "normal",
  claude_status: "idle",
  auto_approved_count: 0,
  link: LINK,
};

const LANE: TicketLane = {
  repo: null,
  number: 573,
  title: "Ticket 573",
  steps: [
    { id: "ticket", label: "Ticket", tone: "done" },
    { id: "terminal", label: "Terminal", tone: "done" },
    { id: "pull-request", label: "Pull request", tone: "current" },
    { id: "merged", label: "Merged", tone: "todo" },
  ],
  current: "pull-request",
  stateLine: "PR #574 · checks passing",
  needsYou: null,
  blocker: null,
  assignee: null,
  age: "3m",
  canMerge: false,
};

const card = (over: Partial<ReviewCard> = {}) => reviewCard(574, { readAt: Date.now() - 2 * 60_000, ...over });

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

/** How the fake ports answer. */
interface Fakes {
  /** The terminal the terminal read finds; the lane's terminal, in its folder, when absent. */
  terminal?: TerminalInfo | null;
  /** The card under the lane, instead of `card()`. */
  card?: ReviewCard | null;
}

/** Draws the panel with the lane's Review card under it. `calls` lists each port step. */
async function render(fakes: Fakes = {}) {
  fakeInvoke(async () => null);
  const calls: string[] = [];
  const ports: CardPorts = {
    defaultBranch: async () => "main",
    repoExists: async () => true,
    branchUse: async () => "free",
    fetchBranch: async (_repo, branch) => void calls.push(`fetch ${branch}`),
    createWorktree: async () => {
      calls.push("create");
      throw new Error("not for a review");
    },
    linkTicket: (terminal, ticket) => void calls.push(`link ${terminal.id} #${ticket}`),
    readTerminal: async (id) => (calls.push(`read ${id}`), fakes.terminal === undefined ? { ...LANE_TERMINAL, project_path: FOLDER } : fakes.terminal),
    submitPrompt: async (id, prompt) => void calls.push(`type ${id} ${prompt}`),
    markReviewed: (pr) => void calls.push(`reviewed ${pr.repo}#${pr.number} ${pr.headSha.slice(0, 7)}`),
  };
  let laneCard: ReviewCard | null = fakes.card === undefined ? card() : fakes.card;
  const pipeline = (): ProjectsPipeline => ({
    laneOf: (t) => (t.id === LANE_TERMINAL.id ? LANE : null),
    listsOf: () => ({ lists: { ready: { shown: [], more: 0 }, blocked: { shown: [], more: 0 }, mergedToday: 0 }, complete: true }),
    onMerge: () => {},
    onOpenTicket: () => {},
    onClose: () => {},
    start: { implement: () => {}, triage: () => {}, newWorktree: () => {} },
    onMore: () => {},
    cardsOf: () => [],
    laneCardOf: (t) => (laneCard && t.id === laneCard.lane.id ? laneCard : null),
    cardPorts: ports,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const draw = () =>
    root.render(
      createElement(ProjectsPanel, {
        projects: [ALPHA],
        activeProject: ALPHA.path,
        terminals: [LANE_TERMINAL],
        activeTerminalId: null,
        bridgePort: 0,
        projectWorktrees: {},
        onSelectTerminal: () => {},
        onCloseTerminal: () => {},
        onNewTerminal: () => {},
        onSelectProject: () => {},
        onAddProject: () => {},
        onRemoveProject: () => {},
        pipeline: pipeline(),
      }),
    );
  act(draw);
  await settle();
  /** Draws the panel again with `next` under the lane, as after the review was recorded. */
  const redraw = async (next: ReviewCard | null) => {
    laneCard = next;
    act(draw);
    await settle();
  };
  return { container, calls, redraw };
}

const cardIn = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-action-card]")!;
const buttonNamed = (root: HTMLElement, name: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === name);

test("the Review card is drawn directly under its lane, named by its type and number, with why it appeared and a link to the pull request", async () => {
  const { container } = await render();
  const lane = container.querySelector("[data-lane='t3']")!;
  const section = cardIn(container);
  assert.equal(lane.nextElementSibling?.contains(section), true);
  assert.equal(section.tagName, "SECTION");
  const heading = document.getElementById(section.getAttribute("aria-labelledby")!);
  assert.equal(heading?.textContent, "Review changes #574");
  assert.equal(section.querySelector("[data-card-age]")?.textContent, "as of 2 min ago");
  assert.equal(section.querySelector("[data-card-why]")?.textContent?.startsWith("PR #574 ready for review · claude-3 idle 3m"), true);
  const link = section.querySelector("a");
  assert.equal(link?.getAttribute("href"), "https://github.com/owner/repo/pull/574");
  assert.equal(link?.textContent, "Open PR #574");
  assert.equal(section.querySelector("[data-card-prompt]")?.textContent, "/code-review 574");
});

test("the Send to list offers the lane's own terminal, and Run in it opens a confirm row that says what will happen, focus on Send and back on Run", async () => {
  const { container } = await render();
  const section = cardIn(container);
  const select = section.querySelector("select")!;
  assert.equal(section.querySelector(`label[for='${select.id}']`)?.textContent, "Send to");
  assert.deepEqual([...select.options].map((o) => o.textContent), [`claude-3 in ${FOLDER}`]);
  act(() => buttonNamed(section, "Run in claude-3")!.click());
  assert.equal(
    section.querySelector("[data-card-confirm] p")?.textContent,
    `Checks that claude-3 is still idle in ${FOLDER} and holds #573 and PR #574, types /clear then the prompt, and records PR #574 at its head as reviewed.`,
  );
  assert.equal(document.activeElement?.textContent, "Send");
  act(() => buttonNamed(section, "Back")!.click());
  assert.equal(document.activeElement?.textContent, "Run in claude-3");
});

test("Send re-reads the lane's terminal, types /clear then the prompt, records the review and says where it sent, creating and linking nothing", async () => {
  const { container, calls, redraw } = await render();
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, ["read t3", "type t3 /clear", "type t3 /code-review 574", "reviewed owner/repo#574 aaaaaaa"]);
  await redraw(null);
  assert.equal(container.querySelector("[data-action-card]") === null, true);
  assert.equal(container.querySelector("[data-lane='t3'] + div [role='status']")?.textContent, "Sent to claude-3");
});

test("a lane terminal that went busy refuses with one alert, sends nothing and moves focus to the Send to list", async () => {
  const { container, calls } = await render({ terminal: { ...LANE_TERMINAL, project_path: FOLDER, claude_status: "working" } });
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, ["read t3"]);
  const section = cardIn(container);
  assert.deepEqual([...section.querySelectorAll("[role='alert']")].map((a) => a.textContent), ["claude-3 is no longer idle, so nothing was sent"]);
  assert.equal(document.activeElement === section.querySelector("select"), true);
  assert.notEqual(buttonNamed(section, "Run in claude-3"), undefined);
});

test("a lane whose terminal can't take the review shows the card with no terminal, says why, and can't run", async () => {
  const noTarget = "claude-3 is waiting on you, so the review has no terminal to run in yet";
  const { container } = await render({ card: card({ noTarget }) });
  const section = cardIn(container);
  const select = section.querySelector("select")!;
  assert.equal(select.disabled, true);
  assert.deepEqual([...select.options].map((o) => o.textContent), ["No terminal yet"]);
  assert.equal(section.querySelector("[data-card-no-target]")?.textContent, noTarget);
  const run = buttonNamed(section, "Run in claude-3")!;
  assert.equal(run.disabled, true);
  assert.equal(document.getElementById(run.getAttribute("aria-describedby")!)?.textContent, noTarget);
});

/** The card's Edit prompt toggle. */
const editToggle = (section: HTMLElement) => buttonNamed(section, "Edit prompt")!;

/** Opens the card's prompt editor, types `text` into it and closes it again. */
function editPrompt(section: HTMLElement, text: string) {
  act(() => editToggle(section).click());
  act(() => typeInto(section.querySelector("textarea")!, text));
  act(() => editToggle(section).click());
}

const EDITED = "/code-review 574\n\n--comment";

test("Edit prompt is a toggle that opens a labelled, resizable editor in place, with the prompt in it and \"Sent as one line.\" under it", async () => {
  const { container } = await render();
  const section = cardIn(container);
  const toggle = editToggle(section);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(section.querySelector("textarea") === null, true);
  act(() => toggle.click());
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  const editor = section.querySelector("textarea")!;
  assert.equal(toggle.getAttribute("aria-controls"), editor.id);
  assert.equal(section.querySelector(`label[for="${editor.id}"]`)?.textContent, "Prompt");
  assert.equal(editor.value, "/code-review 574");
  assert.equal(editor.classList.contains("resize-y"), true);
  assert.equal(document.getElementById(editor.getAttribute("aria-describedby")!)?.textContent, "Sent as one line.");
  assert.equal(document.activeElement === editor, true, "focus moves into the editor");
  act(() => toggle.click());
  assert.equal(section.querySelector("textarea") === null, true);
  assert.equal(document.getElementById(toggle.getAttribute("aria-controls")!)?.hasAttribute("data-card-prompt"), true);
});

test("Send types /clear, then the edited prompt with each run of line breaks as one space", async () => {
  const { container, calls } = await render();
  editPrompt(cardIn(container), EDITED);
  assert.equal(cardIn(container).querySelector("[data-card-prompt]")?.textContent, EDITED);
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, ["read t3", "type t3 /clear", "type t3 /code-review 574 --comment", "reviewed owner/repo#574 aaaaaaa"]);
});

test("a later read of the same card keeps the edits, and a card drawn at a new head drops them", async () => {
  const { container, redraw } = await render();
  editPrompt(cardIn(container), EDITED);
  await redraw(card({ why: "PR #574 ready for review · claude-3 idle 4m · +120 −30 in 6 files · checks passing" }));
  assert.equal(cardIn(container).querySelector("[data-card-prompt]")?.textContent, EDITED);
  await redraw(card({ headSha: "b".repeat(40) }));
  assert.equal(cardIn(container).querySelector("[data-card-prompt]")?.textContent, "/code-review 574");
});

test("a card with no terminal yet can still have its prompt edited, but can't run", async () => {
  const { container } = await render({ card: card({ noTarget: "claude-3 has exited, so the review has no terminal to run in yet" }) });
  const section = cardIn(container);
  assert.equal(editToggle(section).disabled, false);
  assert.equal(buttonNamed(section, "Run in claude-3")?.disabled, true);
});
