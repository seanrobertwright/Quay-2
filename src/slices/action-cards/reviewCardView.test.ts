/// <reference types="node" />
// Component tests for the Review changes action card (#1113, #1114, #1115, #1116, #1117) in the real
// `ProjectsPanel`: where it is drawn, its Review ready chip when it does not start open, what it
// says, the confirm row and its focus moves, Edit prompt, what a send, a refusal, or a card that
// changed or no longer qualifies at Send shows, and Dismiss with its Undo.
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
import { eventText, pullRequest, recordingLinkPorts, reviewCard } from "../../test-support/actionCards.ts";
import type { CardPorts, CardReread } from "./sendCard.ts";
import { dismissedCard, type DismissedCard, type ReviewCard } from "./actionCards.ts";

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
  /** Whether the folder check finds the folder; true when absent. */
  folder?: boolean;
  /** What the re-read finds; the card's own pull request at its head when absent. */
  reread?: CardReread;
  /** The card the panel draws under the lane once the re-read lands, as the pipeline would from the new read; unchanged when absent. */
  afterReread?: ReviewCard | null;
  /** How the lane goes once the re-read lands: its terminal is closed, or loses its ticket slot; it stays when absent. */
  laneGoes?: "closed" | "unlinked";
}

/** Draws the panel with the lane's Review card under it. `calls` lists each port step. */
async function render(fakes: Fakes = {}) {
  fakeInvoke(async () => null);
  const calls: string[] = [];
  /** The card record events, each as `eventText` writes it. */
  const events: string[] = [];
  const ports: CardPorts = {
    rereadRepo: async (read) => {
      if (fakes.afterReread !== undefined) laneCard = fakes.afterReread;
      if (fakes.laneGoes === "closed") terminals = [];
      if (fakes.laneGoes === "unlinked") lane = null;
      act(draw);
      if (fakes.reread) return fakes.reread;
      if (read.type !== "review") throw new Error("not for a ticket");
      return { type: "review", pullRequest: pullRequest(read.number, { headRefOid: read.headSha }) };
    },
    defaultBranch: async () => "main",
    repoExists: async (path) => (calls.push(`folder ${path}`), fakes.folder ?? true),
    branchUse: async () => "free",
    fetchBranch: async (_repo, branch) => void calls.push(`fetch ${branch}`),
    createWorktree: async () => {
      calls.push("create");
      throw new Error("not for a review");
    },
    createTerminal: async (folder, request) => (
      calls.push(`spawn ${folder} ${request.name} ${request.prompt}`),
      { ...LANE_TERMINAL, id: "t8", name: request.name, project_path: folder, link: null }
    ),
    readTerminal: async (id) => (calls.push(`read ${id}`), fakes.terminal === undefined ? { ...LANE_TERMINAL, project_path: FOLDER } : fakes.terminal),
    submitPrompt: async (id, prompt) => void calls.push(`type ${id} ${prompt}`),
    ...recordingLinkPorts(calls),
    recordCardEvent: (event) => void events.push(eventText(event)),
    markSent: () => {},
  };
  let laneCard: ReviewCard | null = fakes.card === undefined ? card() : fakes.card;
  let terminals: TerminalInfo[] = [LANE_TERMINAL];
  let lane: TicketLane | null = LANE;
  // The project's dismissed cards, which Dismiss and Restore change as the pipeline would.
  let dismissed: readonly DismissedCard[] = [];
  const pipeline = (): ProjectsPipeline => ({
    laneOf: (t) => (t.id === LANE_TERMINAL.id ? lane : null),
    listsOf: () => ({ lists: { ready: { shown: [], more: 0 }, blocked: { shown: [], more: 0 }, mergedToday: 0 }, complete: true }),
    onMerge: () => {},
    onOpenTicket: () => {},
    onClose: () => {},
    start: { implement: () => {}, triage: () => {}, newWorktree: () => {} },
    onMore: () => {},
    cardsOf: () => [],
    laneCardOf: (t) => (laneCard && t.id === laneCard.lane.id ? laneCard : null),
    cardPorts: ports,
    dismissedOf: () => dismissed,
    onDismiss: (dismissing) => {
      calls.push(`dismiss #${dismissing.number}`);
      dismissed = [...dismissed, dismissedCard(dismissing)];
      laneCard = null;
      draw();
    },
    onRestore: (restoring) => {
      calls.push(`restore #${restoring.key.number}`);
      dismissed = dismissed.filter((d) => d !== restoring);
      laneCard = card();
      draw();
    },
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
        terminals,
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
  return { container, calls, redraw, events };
}

const cardIn = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-action-card]")!;
const buttonNamed = (root: HTMLElement, name: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === name);
/** Every alert that says something. */
const alertsIn = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[role='alert']")].filter((alert) => alert.textContent !== "");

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

/** The card when its lane terminal can't take the review: its target is a new Claude Code terminal in the lane's folder. */
const IN_FOLDER = card({ target: { kind: "new_terminal_in_folder", because: "claude-3 is waiting on you, so the review starts in a new Claude Code terminal" } });

test("a lane whose terminal can't take the review offers only a new Claude Code terminal in its folder, says why, and Start opens a confirm row", async () => {
  const { container } = await render({ card: IN_FOLDER });
  const section = cardIn(container);
  const select = section.querySelector("select")!;
  assert.equal(select.disabled, false);
  assert.deepEqual([...select.options].map((o) => o.textContent), [`New Claude Code terminal in ${FOLDER}`]);
  assert.equal(document.getElementById(select.getAttribute("aria-describedby")!)?.textContent, "claude-3 is waiting on you, so the review starts in a new Claude Code terminal");
  assert.equal(buttonNamed(section, "Run in claude-3"), undefined);
  const start = buttonNamed(section, "Start in new terminal")!;
  assert.equal(start.disabled, false);
  act(() => start.click());
  assert.equal(
    section.querySelector("[data-card-confirm] p")?.textContent,
    `Checks that ${FOLDER} is still there, starts Claude Code in it with the prompt, links it to #573 and PR #574, and records PR #574 at its head as reviewed.`,
  );
  assert.equal(document.activeElement?.textContent, "Send");
  act(() => buttonNamed(section, "Back")!.click());
  assert.equal(document.activeElement?.textContent, "Start in new terminal");
});

test("Send to a new terminal checks the folder, starts Claude Code there with the prompt, links it to the ticket and the pull request, and records the review", async () => {
  const { container, calls, redraw } = await render({ card: IN_FOLDER });
  act(() => buttonNamed(cardIn(container), "Start in new terminal")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, [`folder ${FOLDER}`, `spawn ${FOLDER} review-574 /code-review 574`, "link t8 #573 PR #574", "reviewed owner/repo#574 aaaaaaa"]);
  await redraw(null);
  assert.equal(container.querySelector("[data-lane='t3'] + div [role='status']")?.textContent, "Sent to review-574");
});

test("a new terminal's folder that is gone refuses with one alert, starts nothing and moves focus to the Send to list", async () => {
  const { container, calls } = await render({ card: IN_FOLDER, folder: false });
  act(() => buttonNamed(cardIn(container), "Start in new terminal")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, [`folder ${FOLDER}`]);
  const section = cardIn(container);
  assert.deepEqual([...section.querySelectorAll("[role='alert']")].map((a) => a.textContent), [`The folder ${FOLDER} is gone, so nothing was sent`]);
  assert.equal(document.activeElement === section.querySelector("select"), true);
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

test("a target that changes while the confirm row is open closes the row and moves focus to the Send to list, keeping the edits", async () => {
  const { container, calls, redraw } = await render();
  editPrompt(cardIn(container), EDITED);
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  await redraw(IN_FOLDER);
  const section = cardIn(container);
  assert.equal(section.querySelector("[data-card-confirm]") === null, true);
  assert.equal(buttonNamed(section, "Send"), undefined);
  assert.equal(document.activeElement === section.querySelector("select"), true);
  assert.equal(section.querySelector("[data-card-prompt]")?.textContent, EDITED);
  assert.deepEqual(calls, []);
});

test("a Review card that no longer qualifies at Send goes, leaving one alert line under the lane that takes focus and fades once the operator moves on", async () => {
  const { container, calls } = await render({ reread: { type: "review", pullRequest: pullRequest(574, { state: "MERGED" }) }, afterReread: null });
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(container.querySelector("[data-action-card]") === null, true);
  const line = container.querySelector<HTMLElement>("[data-card-gone]")!;
  assert.equal(line.getAttribute("role"), "alert");
  assert.equal(line.textContent, "PR #574 was merged, so nothing was sent");
  assert.equal(document.activeElement === line, true);
  act(() => line.blur());
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  assert.equal(container.querySelector("[data-card-gone]")?.textContent, "");
});

test("a Review card that goes while its send is checked, as when its terminal starts working, still says why nothing was sent, in one alert line under the lane that takes focus", async () => {
  const { container, calls } = await render({ terminal: { ...LANE_TERMINAL, project_path: FOLDER, claude_status: "working" }, afterReread: null });
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, ["read t3"]);
  assert.equal(container.querySelector("[data-action-card]") === null, true);
  const line = container.querySelector<HTMLElement>("[data-lane='t3'] + div [role='alert']")!;
  assert.equal(line.textContent, "claude-3 is no longer idle, so nothing was sent");
  assert.equal(document.activeElement === line, true);
});

test("a send whose lane's terminal is closed while it is checked says why nothing was sent in one alert line that takes focus, and fades once the operator moves on", async () => {
  const { container, calls } = await render({ terminal: null, laneGoes: "closed" });
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, ["read t3"]);
  assert.equal(container.querySelector("[data-lane]") === null, true);
  const alerts = alertsIn(container);
  assert.deepEqual(alerts.map((alert) => alert.textContent), ["The terminal claude-3 is gone, so nothing was sent"]);
  assert.equal(document.activeElement === alerts[0], true);
  act(() => alerts[0].blur());
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  assert.deepEqual(alertsIn(container), []);
});

test("a send whose lane goes while it is checked, as when its terminal loses its ticket, says why nothing was sent in one alert line that takes focus", async () => {
  const { container, calls } = await render({ reread: { type: "review", pullRequest: null }, laneGoes: "unlinked" });
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(container.querySelector("[data-lane]") === null, true);
  const alerts = alertsIn(container);
  assert.deepEqual(alerts.map((alert) => alert.textContent), ["PR #574 is no longer on claude-3's lane, so nothing was sent"]);
  assert.equal(document.activeElement === alerts[0], true);
});

test("a Review card that goes although only its pull request's commits stopped the send says what changed, without pointing at a card", async () => {
  const { container, calls } = await render({ reread: { type: "review", pullRequest: pullRequest(574, { headRefOid: "b".repeat(40) }) }, afterReread: null });
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, []);
  assert.deepEqual(alertsIn(container).map((alert) => alert.textContent), ["PR #574 has new commits, so nothing was sent"]);
});

test("a Review card whose pull request has new commits by Send redraws at the new head, says so, and asks to be confirmed again", async () => {
  const head = "b".repeat(40);
  const { container, calls } = await render({
    reread: { type: "review", pullRequest: pullRequest(574, { headRefOid: head }) },
    afterReread: card({ headSha: head, why: "PR #574 ready for review · claude-3 idle 4m · +130 −30 in 7 files · checks running" }),
  });
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, []);
  const section = cardIn(container);
  assert.deepEqual([...section.querySelectorAll("[role='alert']")].map((a) => a.textContent), ["PR #574 has new commits, so nothing was sent. Check the card and send again"]);
  assert.match(section.querySelector("[data-card-why]")?.textContent ?? "", /\+130 −30 in 7 files · checks running$/);
  assert.equal(section.querySelector("[data-card-confirm]") === null, true);
  assert.equal(document.activeElement?.textContent, "Run in claude-3");
});

test("a Review card past the cap is a Review ready chip on its lane, a button that opens the card in full under the lane and moves focus to it", async () => {
  const { container, redraw } = await render({ card: card({ open: false }) });
  const lane = container.querySelector<HTMLElement>("[data-lane='t3']")!;
  assert.equal(cardIn(container) === null, true);
  const chip = buttonNamed(lane, "Review ready");
  assert.equal(chip !== undefined, true);
  assert.equal(buttonNamed(container, "Dismiss") === undefined, true, "a chip has no Dismiss");
  assert.equal(chip!.getAttribute("aria-label"), "Review ready: open Review changes #574");
  act(() => chip!.click());
  await settle();
  const section = cardIn(container);
  assert.equal(section !== null, true);
  assert.equal(lane.nextElementSibling?.contains(section), true);
  assert.equal(buttonNamed(lane, "Review ready") === undefined, true);
  assert.equal(document.activeElement === section, true);
  assert.equal(buttonNamed(section, "Run in claude-3") !== undefined, true);
  // The ranking decides only which cards start open: a later read that still ranks it closed keeps it open.
  await redraw(card({ open: false, readAt: Date.now() - 60_000 }));
  assert.equal(cardIn(container) !== null, true);
  assert.equal(buttonNamed(lane, "Review ready") === undefined, true);
});

test("a Review card that starts open shows no chip on its lane and does not take focus", async () => {
  const { container } = await render();
  assert.equal(buttonNamed(container, "Review ready") === undefined, true);
  assert.equal(document.activeElement === cardIn(container), false);
});

test("Dismiss replaces the Review card with \"Dismissed. Undo\" under its lane, says so politely and moves focus to Undo, recording no review", async () => {
  const { container, calls } = await render();
  act(() => buttonNamed(cardIn(container), "Dismiss")!.click());
  await settle();
  assert.deepEqual(calls, ["dismiss #574"], "nothing is sent and no review is recorded");
  const under = container.querySelector<HTMLElement>("[data-lane='t3'] + div")!;
  assert.equal(cardIn(container) === null, true);
  assert.equal(under.querySelector("[data-card-dismissed]")?.textContent, "Dismissed. Undo");
  assert.equal(document.activeElement?.getAttribute("aria-label"), "Undo dismissing Review changes #574");
  assert.equal(under.querySelector("[role='status']")?.getAttribute("aria-live"), "polite");
  assert.equal(under.querySelector("[role='status']")?.textContent, "Review changes #574 dismissed");
  const toggle = buttonNamed(container.querySelector<HTMLElement>("[data-pipeline]")!, "1 dismissed")!;
  act(() => toggle.click());
  assert.deepEqual([...document.getElementById(toggle.getAttribute("aria-controls")!)!.querySelectorAll("li")].map((li) => li.textContent), ["Review changes #574Restore"]);
});

test("Undo deletes the Review card's dismissal, and the card comes back under its lane and takes focus", async () => {
  const { container, calls } = await render();
  act(() => buttonNamed(cardIn(container), "Dismiss")!.click());
  await settle();
  act(() => (document.activeElement as HTMLButtonElement).click());
  await settle();
  assert.deepEqual(calls, ["dismiss #574", "restore #574"]);
  assert.equal(container.querySelector("[data-card-dismissed]") === null, true);
  assert.equal(document.activeElement === cardIn(container), true);
});

test("the card record hears a Review card confirmed for the lane's terminal and sent there", async () => {
  const { container, events } = await render();
  act(() => buttonNamed(cardIn(container), "Run in claude-3")!.click());
  assert.deepEqual(events, ["confirmed review #574 lane_terminal"]);
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(events.slice(1), ["sent review #574 lane_terminal"]);
});
