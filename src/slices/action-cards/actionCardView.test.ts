/// <reference types="node" />
// Component tests for the Implement ticket action card (#1109, #1115, #1116, #1117) in the real
// `ProjectsPanel`: where it is drawn, its Ready to run chip when it does not start open, its age,
// the confirm row and its focus moves, what a send, a refusal, or a card that changed or no longer
// qualifies at Send shows, and Dismiss with its Undo and the project's "N dismissed" list. The card's ports are in-memory fakes, so the real `sendCard` runs
// and nothing out of process is reached.
import { fakeInvoke, typeInto } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { TerminalInfo } from "../terminal/types.ts";
import type { Project } from "../workspace/types.ts";
import type { ProjectsPipeline } from "../rail/TicketPipeline.tsx";
import { eventText, implementCard, ticket as issue } from "../../test-support/actionCards.ts";
import type { BranchUse, CardPorts, CardReread } from "./sendCard.ts";
import { dismissedCard, type DismissedCard, type ImplementCard } from "./actionCards.ts";

const { ProjectsPanel } = await import("../rail/ProjectsPanel.tsx");

const ALPHA: Project = { path: "E:/alpha", name: "alpha", terminal_ids: [] };

const card = (number: number, over: Partial<ImplementCard> = {}) => implementCard(number, { projectPath: ALPHA.path, readAt: Date.now() - 3 * 60_000, ...over });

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

/** How the fake ports answer. A test may change `fetchFails` between sends. */
interface Fakes {
  branch?: BranchUse;
  fetchFails?: boolean;
  defaultBranchFails?: boolean;
  /** The terminal the terminal read finds; the offered idle terminal when absent. */
  terminal?: TerminalInfo | null;
  /** The card drawn under its row, instead of `card(cardNumber)`. */
  card?: ImplementCard;
  /** What the re-read finds; the card's own ticket, ready for an agent and unchanged, when absent. */
  reread?: CardReread;
  /** The cards the panel draws once the re-read lands, as the pipeline would from the new read; unchanged when absent. */
  afterReread?: readonly ImplementCard[];
  /** What the operator does in the panel while the re-read runs; nothing when absent. */
  duringReread?: (container: HTMLElement) => void;
  /** The project's dismissed cards when the panel is drawn; none when absent. */
  dismissed?: readonly DismissedCard[];
  /** The cards the panel draws once a card is dismissed, as the pipeline would; the others when absent. */
  afterDismiss?: readonly ImplementCard[];
}

/** The idle terminal a card offers, as the backend reports it. */
const SPARE = { id: "t4", name: "claude-4", project_path: "E:/alpha/.worktrees/spare", run_kind: "claude", claude_status: "idle", link: null } as TerminalInfo;
const OFFERED = { id: SPARE.id, name: SPARE.name, folder: SPARE.project_path };

/**
 * Draws the panel with `card(cardNumber)` under its row. `calls` lists each port step, `prompts`
 * each prompt a new terminal got, and `redraw` draws the panel again with `cards` instead.
 */
async function render(cardNumber: number, fakes: Fakes = {}) {
  window.localStorage.clear();
  // The Ready to start section starts folded; these tests want it open.
  window.localStorage.setItem("quay_section_collapsed", JSON.stringify({ [ALPHA.path]: { ready: false } }));
  fakeInvoke(async () => null);
  const calls: string[] = [];
  const prompts: string[] = [];
  /** The card record events, each as `eventText` writes it. */
  const events: string[] = [];
  const ports: CardPorts = {
    rereadRepo: async (read) => {
      if (fakes.afterReread) act(() => draw(fakes.afterReread!));
      if (fakes.duringReread) act(() => fakes.duringReread!(container));
      if (fakes.reread) return fakes.reread;
      if (read.type !== "implement") throw new Error("not for a review");
      return { type: "implement", ticket: issue(read.number, { title: read.title, labels: [{ name: "ready-for-agent" }] }), viewer: "you", linkedTo: null };
    },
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
    createWorktree: async (_repo, request) => (calls.push(`create ${request.branch} ${request.startPoint}`), prompts.push(request.prompt), TERMINAL),
    createTerminal: async () => {
      calls.push("spawn");
      throw new Error("not for an Implement card");
    },
    linkTicket: (terminal, ticket) => void calls.push(`link ${terminal.id} #${ticket}`),
    readTerminal: async (id) => (calls.push(`read ${id}`), fakes.terminal === undefined ? SPARE : fakes.terminal),
    submitPrompt: async (id, prompt) => void (calls.push(`type ${id}`), prompts.push(prompt)),
    markReviewed: (pr) => void calls.push(`reviewed #${pr.number}`),
    recordCardEvent: (event) => void events.push(eventText(event)),
    markSent: () => {},
  };
  // The panel's dismissed cards and the cards it draws, which Dismiss and Restore change as the pipeline would.
  let dismissed: readonly DismissedCard[] = fakes.dismissed ?? [];
  let drawn: readonly ImplementCard[] = [];
  const pipelineOf = (cards: readonly ImplementCard[]): ProjectsPipeline => ({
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
    cardsOf: () => cards,
    cardPorts: ports,
    dismissedOf: () => dismissed,
    onDismiss: (dismissing) => {
      calls.push(`dismiss #${dismissing.number}`);
      dismissed = [...dismissed, dismissedCard(dismissing)];
      draw(fakes.afterDismiss ?? drawn.filter((c) => c !== dismissing));
    },
    onRestore: (restoring) => {
      calls.push(`restore #${restoring.key.number}`);
      dismissed = dismissed.filter((d) => d !== restoring);
      draw([card(restoring.key.number)]);
    },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const draw = (cards: readonly ImplementCard[]) => {
    drawn = cards;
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
        pipeline: pipelineOf(cards),
      }),
    );
  };
  act(() => draw([fakes.card ?? card(cardNumber)]));
  await settle();
  const redraw = async (cards: readonly ImplementCard[]) => {
    act(() => draw(cards));
    await settle();
  };
  return { container, calls, prompts, redraw, events };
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

test("a card whose data is stale draws its age in the warning colour, and a fresh one does not", async () => {
  const fresh = await render(2);
  assert.equal(cardIn(fresh.container).querySelector("[data-card-age]")?.hasAttribute("data-stale"), false);
  await fresh.redraw([card(2, { readAt: Date.now() - 11.5 * 60_000, stale: true })]);
  const age = cardIn(fresh.container).querySelector<HTMLElement>("[data-card-age]")!;
  assert.equal(age.textContent, "as of 11 min ago");
  assert.equal(age.hasAttribute("data-stale"), true);
  assert.equal(age.classList.contains("text-[#d29922]"), true);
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

/** The card's Edit prompt toggle. */
const editToggle = (section: HTMLElement) => buttonNamed(section, "Edit prompt")!;

/** Opens the card's prompt editor, types `text` into it and closes it again. */
function editPrompt(section: HTMLElement, text: string) {
  act(() => editToggle(section).click());
  act(() => typeInto(section.querySelector("textarea")!, text));
  act(() => editToggle(section).click());
}

/** Clicks Start in new worktree, then Send, and lets the send settle. */
async function startAndSend(container: HTMLElement) {
  act(() => buttonNamed(cardIn(container), "Start in new worktree")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
}

const EDITED = "Implement #2.\n\nKeep the diff small.\r\nDo not merge.";

test("Edit prompt is a toggle that opens a labelled, resizable editor in place, with the prompt in it and \"Sent as one line.\" under it", async () => {
  const { container } = await render(2);
  const section = cardIn(container);
  const built = section.querySelector("[data-card-prompt]")!.textContent;
  const toggle = editToggle(section);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(section.querySelector("textarea") === null, true);
  act(() => toggle.click());
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  const editor = section.querySelector("textarea")!;
  assert.equal(toggle.getAttribute("aria-controls"), editor.id);
  assert.equal(labelOf(container, editor), "Prompt");
  assert.equal(editor.value, built);
  assert.equal(editor.classList.contains("resize-y"), true);
  assert.equal(document.getElementById(editor.getAttribute("aria-describedby")!)?.textContent, "Sent as one line.");
  assert.equal(document.activeElement === editor, true, "focus moves into the editor");
  act(() => toggle.click());
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(section.querySelector("textarea") === null, true);
  assert.equal(document.getElementById(toggle.getAttribute("aria-controls")!)?.hasAttribute("data-card-prompt"), true);
});

test("the preview shows the edited prompt, and Send sends it with each run of line breaks as one space", async () => {
  const { container, prompts } = await render(2);
  editPrompt(cardIn(container), EDITED);
  assert.equal(cardIn(container).querySelector("[data-card-prompt]")?.textContent, EDITED);
  await startAndSend(container);
  assert.deepEqual(prompts, ["Implement #2. Keep the diff small. Do not merge."]);
});

test("a failed check keeps the edits, and the next Send sends them without retyping", async () => {
  const fakes: Fakes = { fetchFails: true };
  const { container, prompts } = await render(2, fakes);
  editPrompt(cardIn(container), EDITED);
  await startAndSend(container);
  assert.equal(cardIn(container).querySelector("[role='alert']")?.textContent, "Couldn't fetch origin, so nothing was sent");
  assert.equal(cardIn(container).querySelector("[data-card-prompt]")?.textContent, EDITED);
  fakes.fetchFails = false;
  await startAndSend(container);
  assert.deepEqual(prompts, ["Implement #2. Keep the diff small. Do not merge."]);
});

test("a later read of the same card keeps the edits", async () => {
  const { container, redraw } = await render(2);
  editPrompt(cardIn(container), EDITED);
  await redraw([card(2)]);
  assert.equal(cardIn(container).querySelector("[data-card-prompt]")?.textContent, EDITED);
});

test("a card that redraws with changed data, or goes away and comes back, drops its edits, and nothing about them is stored", async () => {
  const storage = window.localStorage;
  const stored = () => Array.from({ length: storage.length }, (_, i) => storage.key(i)!).sort().map((k) => `${k}=${storage.getItem(k)}`);
  const before = stored();
  const { container, redraw } = await render(2);
  editPrompt(cardIn(container), EDITED);
  assert.equal(stored().some((entry) => entry.includes("Keep the diff small")), false);
  await redraw([card(2, { title: "Ticket 2, renamed" })]);
  assert.match(cardIn(container).querySelector("[data-card-prompt]")?.textContent ?? "", /^Quay hands you ticket #2 .*titled "Ticket 2, renamed"/);
  editPrompt(cardIn(container), EDITED);
  await redraw([]);
  assert.equal(container.querySelector("[data-action-card]") === null, true);
  await redraw([card(2)]);
  assert.match(cardIn(container).querySelector("[data-card-prompt]")?.textContent ?? "", /^Quay hands you ticket #2 /);
  assert.deepEqual(stored(), before);
});

/** Picks the Send to option whose value is `value`, as the operator would. */
function chooseTarget(section: HTMLElement, value: string) {
  const select = section.querySelector("select")!;
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

test("the Send to list shows the new worktree first, then each offered terminal by name and folder, with the new worktree chosen", async () => {
  const other = { id: "t5", name: "codex-main", folder: "E:/alpha" };
  const { container } = await render(2, { card: card(2, { idleTerminals: [OFFERED, other] }) });
  const select = cardIn(container).querySelector("select")!;
  assert.deepEqual(
    [...select.options].map((o) => o.textContent),
    ["New worktree with Claude Code", "claude-4 in E:/alpha/.worktrees/spare", "codex-main in E:/alpha"],
  );
  assert.equal(select.selectedIndex, 0);
  assert.notEqual(buttonNamed(cardIn(container), "Start in new worktree"), undefined);
});

test("choosing an existing terminal labels the action Run in it, keeps the Branch field, and the prompt tells the agent to create the branch", async () => {
  const { container } = await render(2, { card: card(2, { idleTerminals: [OFFERED] }) });
  const section = cardIn(container);
  chooseTarget(section, "t4");
  assert.equal(buttonNamed(section, "Start in new worktree"), undefined);
  assert.notEqual(buttonNamed(section, "Run in claude-4"), undefined);
  assert.equal(section.querySelector("input")?.value, "feat/2-ticket-2");
  assert.equal(section.querySelector("[data-card-base]")?.textContent, "from origin/main, which the agent fetches before it starts");
  assert.match(section.querySelector("[data-card-prompt]")?.textContent ?? "", /Fetch `origin\/main` and create branch `feat\/2-ticket-2` from it before you start\./);
  act(() => buttonNamed(section, "Run in claude-4")!.click());
  assert.equal(
    section.querySelector("[data-card-confirm] p")?.textContent,
    "Checks that claude-4 is still idle in E:/alpha/.worktrees/spare and holds no ticket or pull request, and that no branch or worktree uses feat/2-ticket-2, then types the prompt and links it to the ticket.",
  );
  assert.equal(document.activeElement?.textContent, "Send");
  act(() => buttonNamed(section, "Back")!.click());
  assert.equal(document.activeElement?.textContent, "Run in claude-4");
});

test("Send to an existing terminal types the prompt, links the ticket and says where it sent, creating and fetching nothing", async () => {
  const { container, calls, prompts } = await render(2, { card: card(2, { idleTerminals: [OFFERED] }) });
  chooseTarget(cardIn(container), "t4");
  act(() => buttonNamed(cardIn(container), "Run in claude-4")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, ["read t4", "type t4", "link t4 #2"]);
  assert.match(prompts[0], /Fetch `origin\/main` and create branch `feat\/2-ticket-2` from it before you start\./);
  assert.equal(container.querySelector("[data-pipeline] [role='status']")?.textContent, "Sent to claude-4");
});

test("a terminal that went busy refuses with one alert, works out the default target again and moves focus to the Send to list", async () => {
  const { container, calls } = await render(2, { card: card(2, { idleTerminals: [OFFERED] }), terminal: { ...SPARE, claude_status: "working" } });
  chooseTarget(cardIn(container), "t4");
  act(() => buttonNamed(cardIn(container), "Run in claude-4")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, ["read t4"]);
  const section = cardIn(container);
  assert.deepEqual([...section.querySelectorAll("[role='alert']")].map((a) => a.textContent), ["claude-4 is no longer idle, so nothing was sent"]);
  assert.equal(section.querySelector("select")?.selectedIndex, 0);
  assert.notEqual(buttonNamed(section, "Start in new worktree"), undefined);
  assert.equal(document.activeElement === section.querySelector("select"), true);
});

test("a taken branch for an existing terminal moves focus to the Branch field and keeps the prompt edits", async () => {
  const { container, calls } = await render(2, { card: card(2, { idleTerminals: [OFFERED] }), branch: "taken" });
  chooseTarget(cardIn(container), "t4");
  editPrompt(cardIn(container), EDITED);
  act(() => buttonNamed(cardIn(container), "Run in claude-4")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, ["read t4"]);
  const section = cardIn(container);
  assert.equal(section.querySelector("[role='alert']")?.textContent, "The branch feat/2-ticket-2 is already used by a branch or a worktree, so nothing was sent");
  assert.equal(section.querySelector("select")?.selectedIndex, 0);
  assert.equal(document.activeElement === section.querySelector("input"), true);
  assert.equal(section.querySelector("[data-card-prompt]")?.textContent, EDITED);
});

test("a chosen terminal that leaves the offer falls back to the new worktree, and the card remembers no choice", async () => {
  const { container, redraw } = await render(2, { card: card(2, { idleTerminals: [OFFERED] }) });
  chooseTarget(cardIn(container), "t4");
  await redraw([card(2)]);
  assert.equal(cardIn(container).querySelector("select")?.selectedIndex, 0);
  assert.notEqual(buttonNamed(cardIn(container), "Start in new worktree"), undefined);
  await redraw([card(2, { idleTerminals: [OFFERED] })]);
  assert.equal(cardIn(container).querySelector("select")?.selectedIndex, 0);
});

test("a chosen terminal that leaves the offer while the confirm row is open closes the row, so Send can't go to the new worktree unconfirmed", async () => {
  const { container, calls, redraw } = await render(2, { card: card(2, { idleTerminals: [OFFERED] }) });
  chooseTarget(cardIn(container), "t4");
  act(() => buttonNamed(cardIn(container), "Run in claude-4")!.click());
  assert.equal(document.activeElement?.textContent, "Send");
  await redraw([card(2)]);
  const section = cardIn(container);
  assert.equal(section.querySelector("[data-card-confirm]") === null, true);
  assert.equal(buttonNamed(section, "Send"), undefined);
  assert.notEqual(buttonNamed(section, "Start in new worktree"), undefined);
  assert.equal(document.activeElement === section.querySelector("select"), true);
  assert.deepEqual(calls, []);
});

test("a card that goes while its send is checked, as when a lower ticket takes the project's card, still says why nothing was sent, in one alert line that takes focus", async () => {
  const { container, calls } = await render(2, { branch: "taken", afterReread: [card(1)] });
  act(() => buttonNamed(cardIn(container), "Start in new worktree")!.click());
  act(() => buttonNamed(cardIn(container), "Send")!.click());
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(cardIn(container).dataset.actionCard, "1");
  const alerts = [...container.querySelectorAll<HTMLElement>("[role='alert']")].filter((alert) => alert.textContent !== "");
  assert.deepEqual(
    alerts.map((alert) => alert.textContent),
    ["The branch feat/2-ticket-2 is already used by a branch or a worktree, so nothing was sent"],
  );
  assert.equal(document.activeElement === alerts[0], true);
});

test("a send whose project is collapsed while it is checked says why nothing was sent in one alert line that takes focus", async () => {
  const { container, calls } = await render(2, { branch: "taken", duringReread: (panel) => panel.querySelector<HTMLElement>("[title='Collapse project']")!.click() });
  await startAndSend(container);
  assert.deepEqual(calls, []);
  assert.equal(container.querySelector("[data-pipeline]") === null, true);
  const alerts = [...container.querySelectorAll<HTMLElement>("[role='alert']")].filter((alert) => alert.textContent !== "");
  assert.deepEqual(
    alerts.map((alert) => alert.textContent),
    ["The branch feat/2-ticket-2 is already used by a branch or a worktree, so nothing was sent"],
  );
  assert.equal(document.activeElement === alerts[0], true);
});

test("a renamed ticket whose card went to another ticket says what changed, without pointing at a card", async () => {
  const { container, calls } = await render(2, {
    reread: { type: "implement", ticket: issue(2, { title: "Ticket 2, renamed", labels: [{ name: "ready-for-agent" }] }), viewer: "you", linkedTo: null },
    afterReread: [card(1)],
  });
  await startAndSend(container);
  assert.deepEqual(calls, []);
  assert.equal(container.querySelector("[data-pipeline] [data-card-gone]")?.textContent, "#2's title changed, so nothing was sent");
});

test("a card that no longer qualifies at Send goes, leaving one alert line in its place that takes focus and fades once the operator moves on", async () => {
  const { container, calls } = await render(2, {
    reread: { type: "implement", ticket: issue(2, { state: "CLOSED", labels: [{ name: "ready-for-agent" }] }), viewer: "you", linkedTo: null },
    afterReread: [],
  });
  await startAndSend(container);
  assert.deepEqual(calls, []);
  assert.equal(container.querySelector("[data-action-card]") === null, true);
  const line = container.querySelector<HTMLElement>("[data-pipeline] [data-card-gone]")!;
  assert.equal(line.getAttribute("role"), "alert");
  assert.equal(line.textContent, "#2 was closed, so nothing was sent");
  assert.equal(document.activeElement === line, true, "focus goes to the line, not to the page");
  act(() => line.blur());
  assert.equal(line.hasAttribute("data-fading"), true);
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  assert.equal(container.querySelector("[data-pipeline] [data-card-gone]")?.textContent, "");
});

test("a card whose ticket was renamed by Send redraws from the new read, says what changed, and asks to be confirmed again", async () => {
  const renamed = card(2, { title: "Ticket 2, renamed" });
  const { container, calls } = await render(2, {
    reread: { type: "implement", ticket: issue(2, { title: "Ticket 2, renamed", labels: [{ name: "ready-for-agent" }] }), viewer: "you", linkedTo: null },
    afterReread: [renamed],
  });
  editPrompt(cardIn(container), EDITED);
  await startAndSend(container);
  assert.deepEqual(calls, []);
  const section = cardIn(container);
  assert.deepEqual([...section.querySelectorAll("[role='alert']")].map((a) => a.textContent), ["#2's title changed, so nothing was sent. Check the card and send again"]);
  assert.match(section.querySelector("[data-card-prompt]")?.textContent ?? "", /titled "Ticket 2, renamed"/);
  assert.equal(section.querySelector("[data-card-confirm]") === null, true);
  assert.equal(document.activeElement?.textContent, "Start in new worktree");
});

test("a card past the cap is a Ready to run chip on its row, a button that opens the card in full and moves focus to it", async () => {
  const { container, redraw } = await render(2, { card: card(2, { open: false }) });
  const row = container.querySelector<HTMLElement>("[data-ticket='2']")!;
  assert.equal(container.querySelector("[data-action-card]") === null, true);
  const chip = buttonNamed(row, "Ready to run")!;
  assert.equal(chip !== undefined, true);
  assert.equal(buttonNamed(row, "Dismiss") === undefined, true, "a chip has no Dismiss");
  assert.equal(chip.getAttribute("aria-label"), "Ready to run: open Implement ticket #2");
  assert.equal(buttonNamed(row, "Implement") !== undefined, true, "the row keeps its own Implement button");
  assert.equal(buttonNamed(container.querySelector<HTMLElement>("[data-ticket='1']")!, "Ready to run") === undefined, true);
  act(() => chip.click());
  await settle();
  const section = cardIn(container);
  assert.equal(row.contains(section), true);
  assert.equal(buttonNamed(row, "Ready to run") === undefined, true);
  assert.equal(document.activeElement === section, true);
  assert.equal(buttonNamed(section, "Start in new worktree") !== undefined, true);
  // The ranking decides only which cards start open: a later read that still ranks it closed keeps it open.
  await redraw([card(2, { open: false, readAt: Date.now() - 60_000 })]);
  assert.equal(row.contains(cardIn(container)), true);
  assert.equal(buttonNamed(row, "Ready to run") === undefined, true);
});

test("a card that starts open shows no chip and does not take focus", async () => {
  const { container } = await render(2);
  assert.equal(buttonNamed(container, "Ready to run") === undefined, true);
  assert.equal(document.activeElement === cardIn(container), false);
});

/** A dismissed Implement ticket card for `ticket(number)`, as the pipeline lists it. */
const dismissedTicket = (number: number): DismissedCard => dismissedCard(card(number));
/** The project's polite line. */
const politeLine = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-pipeline] [role='status']")!;

test("Dismiss replaces the card with \"Dismissed. Undo\" on its row, says so politely and moves focus to Undo, and the next ticket gets the card", async () => {
  const { container, calls } = await render(2, { afterDismiss: [card(3)] });
  const row = container.querySelector<HTMLElement>("[data-ticket='2']")!;
  act(() => buttonNamed(cardIn(container), "Dismiss")!.click());
  await settle();
  assert.deepEqual(calls, ["dismiss #2"], "nothing is sent and no review is recorded");
  assert.equal(row.querySelector("[data-action-card]") === null, true);
  assert.equal(row.querySelector("[data-card-dismissed]")?.textContent, "Dismissed. Undo");
  assert.equal(document.activeElement?.textContent, "Undo");
  assert.equal(document.activeElement?.getAttribute("aria-label"), "Undo dismissing Implement ticket #2");
  assert.equal(politeLine(container).getAttribute("aria-live"), "polite");
  assert.equal(politeLine(container).textContent, "Implement ticket #2 dismissed");
  assert.equal(container.querySelector("[data-ticket='3']")!.contains(cardIn(container)), true);
});

test("Undo deletes the dismissal, and the card comes back under its row and takes focus", async () => {
  const { container, calls } = await render(2, { afterDismiss: [card(3)] });
  act(() => buttonNamed(cardIn(container), "Dismiss")!.click());
  await settle();
  act(() => (document.activeElement as HTMLButtonElement).click());
  await settle();
  assert.deepEqual(calls, ["dismiss #2", "restore #2"]);
  const row = container.querySelector<HTMLElement>("[data-ticket='2']")!;
  assert.equal(row.querySelector("[data-card-dismissed]") === null, true);
  assert.equal(row.contains(cardIn(container)), true);
  assert.equal(document.activeElement === cardIn(container), true);
});

test("a dismissed ticket past the three rows shown keeps its row while its Undo stands", async () => {
  const { container } = await render(9, { afterDismiss: [] });
  act(() => buttonNamed(cardIn(container), "Dismiss")!.click());
  await settle();
  const ready = container.querySelector<HTMLElement>("[aria-label='Ready to start']")!;
  assert.deepEqual([...ready.querySelectorAll("[data-ticket]")].map((r) => r.getAttribute("data-ticket")), ["1", "2", "3", "9"]);
  assert.equal(ready.querySelector("[data-ticket='9'] [data-card-dismissed]")?.textContent, "Dismissed. Undo");
  act(() => (document.activeElement as HTMLButtonElement).click());
  await settle();
  assert.equal(ready.querySelector("[data-ticket='9']")!.contains(cardIn(container)), true);
  assert.equal(document.activeElement === cardIn(container), true, "Undo moves focus to the card it brings back");
});

test("a project with dismissals shows an \"N dismissed\" toggle at the end of its pipeline that lists each with Restore", async () => {
  const { container, calls } = await render(5, { dismissed: [dismissedTicket(2), dismissedTicket(3)] });
  const pipeline = container.querySelector<HTMLElement>("[data-pipeline]")!;
  const toggle = buttonNamed(pipeline, "2 dismissed")!;
  assert.equal(toggle !== undefined, true);
  const blocked = pipeline.querySelector("[aria-label='Blocked']")!;
  assert.equal(blocked.compareDocumentPosition(toggle) === Node.DOCUMENT_POSITION_FOLLOWING, true, "after the lists");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  const list = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  assert.equal(list.hidden, true);
  act(() => toggle.click());
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(list.hidden, false);
  assert.deepEqual([...list.querySelectorAll("li")].map((li) => li.textContent), ["Implement ticket #2 Ticket 2Restore", "Implement ticket #3 Ticket 3Restore"]);
  const restore = [...list.querySelectorAll("button")];
  assert.deepEqual(restore.map((b) => b.getAttribute("aria-label")), ["Restore Implement ticket #2", "Restore Implement ticket #3"]);
  act(() => restore[0].click());
  await settle();
  assert.deepEqual(calls, ["restore #2"]);
  assert.equal(toggle.textContent, "1 dismissed");
  assert.equal(document.activeElement === toggle, true);
  assert.equal(politeLine(container).textContent, "Implement ticket #2 restored");
  act(() => list.querySelector("button")!.click());
  await settle();
  assert.equal(buttonNamed(pipeline, "0 dismissed") === undefined && !toggle.isConnected, true, "no toggle without dismissals");
  assert.equal(document.activeElement === politeLine(container), true);
  assert.equal(politeLine(container).textContent, "Implement ticket #3 restored");
});

test("a project without dismissals shows no toggle", async () => {
  const { container } = await render(2);
  assert.equal([...container.querySelectorAll("button")].some((b) => /dismissed$/.test(b.textContent ?? "")), false);
});

test("the card record hears each thing the operator does with a card: confirmed on Start, edited when the editor closes with changes, and sent", async () => {
  const { container, events } = await render(2);
  const section = cardIn(container);
  act(() => editToggle(section).click());
  act(() => editToggle(section).click());
  assert.deepEqual(events, [], "an editor closed with no changes is no edit");
  editPrompt(section, EDITED);
  assert.deepEqual(events, ["edited implement #2"]);
  act(() => buttonNamed(section, "Start in new worktree")!.click());
  assert.deepEqual(events, ["edited implement #2", "confirmed implement #2 new_worktree"]);
  act(() => buttonNamed(section, "Send")!.click());
  await settle();
  assert.deepEqual(events.slice(2), ["sent implement #2 new_worktree"]);
});

test("the card record hears a chip opened", async () => {
  const { container, events } = await render(2, { card: card(2, { open: false }) });
  act(() => buttonNamed(container, "Ready to run")!.click());
  await settle();
  assert.deepEqual(events, ["opened implement #2"]);
});

test("the card record hears a dismissal and its Undo", async () => {
  const { container, events } = await render(2, { afterDismiss: [card(3)] });
  act(() => buttonNamed(cardIn(container), "Dismiss")!.click());
  await settle();
  act(() => (document.activeElement as HTMLButtonElement).click());
  await settle();
  assert.deepEqual(events, ["dismissed implement #2", "undone implement #2"]);
});

test("the card record hears a Restore, and a card dismissed before Quay kept its card_id writes no line", async () => {
  const { container, events } = await render(5, { dismissed: [dismissedTicket(2), { ...dismissedTicket(3), cardId: null }] });
  act(() => buttonNamed(container, "2 dismissed")!.click());
  for (const restore of [...container.querySelectorAll<HTMLButtonElement>("[data-card-dismissals] li button")]) act(() => restore.click());
  await settle();
  assert.deepEqual(events, ["restored implement #2"]);
});
