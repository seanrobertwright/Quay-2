/// <reference types="node" />
// Component tests for the companion's Ticket view (#641): the header, the status card and its one
// button, the cells and their details, and the switch between the pull request and the ticket.
// GitHub is reached through Tauri's `invoke`, the out-of-process boundary these tests fake.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { LinkRef, LinkSlotName, TerminalInfo, TerminalLink } from "../terminal/types.ts";
import type { IssueChoices, IssuePullRequest, IssueStatus, IssueRef, PullRequestReadiness } from "../github/types.ts";
import type { CompanionShowRequest, CompanionTicket } from "./Companion.tsx";
import { companionPrefs } from "./companionPrefs.ts";
import { memoryStorage, terminalInfo } from "./fixtures/companionFixtures.ts";

const { Companion, COMPANION_VIEWS, viewRequest } = await import("./Companion.tsx");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  fakeInvoke((cmd) => Promise.reject(new Error(`no fake for ${cmd}`)));
  unmount();
});

function unmount() {
  if (!mounted) return;
  const { root, container } = mounted;
  act(() => root.unmount());
  container.remove();
  mounted = null;
}

const issue = (over: Partial<IssueStatus> = {}): IssueStatus => ({
  repo: "o/r",
  number: 5,
  title: "Run canvas: node phases",
  body: "What to build",
  url: "https://github.com/o/r/issues/5",
  state: "OPEN",
  stateReason: null,
  issueType: "Feature",
  author: "you",
  createdAt: "2026-11-13T10:00:00Z",
  viewer: "you",
  assignees: [],
  labels: [{ name: "enhancement", color: "a2eeef" }],
  milestone: null,
  parent: null,
  blockedBy: [],
  openBlockerCount: 0,
  pullRequests: [],
  comments: [],
  commentCount: 0,
  ...over,
});

const ticketOnly: TerminalLink = {
  ticket: { repo: "o/r", number: 5, source: "launch", pinned: false, at: 1 },
  pull_request: null,
  candidates: [],
};

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });

/** A GitHub that answers every read the Ticket view makes, with `over` taking precedence. */
const github =
  (status: Partial<IssueStatus> = {}, over: (cmd: string, args: Record<string, unknown>) => unknown = () => undefined) =>
  (cmd: string, args: Record<string, unknown>) => {
    const answer = over(cmd, args);
    if (answer !== undefined) return answer;
    if (cmd === "get_github_issue_status") return issue(status);
    if (cmd === "get_github_repo_info") return { owner: "o", name: "r", nwo: "o/r", is_authenticated: true };
    return null;
  };

async function render(
  answer: (cmd: string, args: Record<string, unknown>) => unknown,
  { link = ticketOnly, ...given }: { link?: TerminalLink } & Record<string, unknown> = {},
) {
  const calls: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    calls.push([cmd, args]);
    return answer(cmd, args);
  });
  const terminal: TerminalInfo = { ...terminalInfo("a", "E:/alpha"), link };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const prefs = companionPrefs(memoryStorage());
  const draw = (extra: Record<string, unknown>) =>
    act(() =>
      root.render(
        createElement(Companion, {
          selectedTerminal: terminal,
          projects: [{ path: "E:/alpha", name: "Alpha", terminal_ids: [] }],
          projectWorktrees: {},
          views: COMPANION_VIEWS,
          prefs,
          ...extra,
        }),
      ),
    );
  draw(given);
  mounted = { root, container };
  await settle();
  const rerender = async (extra: Record<string, unknown>) => {
    draw({ ...given, ...extra });
    await settle();
  };
  return { container, calls, rerender };
}

const card = (container: HTMLElement) => container.querySelector<HTMLElement>('[aria-label="Status"]');

test("a terminal with only a ticket shows the Ticket view: title, number, state pill, type and who opened it", async () => {
  const { container, calls } = await render(github());
  assert.equal(container.querySelector("[data-companion-view]")?.getAttribute("data-companion-view"), "ticket");
  assert.deepEqual(calls[0], ["get_github_issue_status", { repoPath: "E:/alpha", repo: "o/r", number: 5 }]);
  const header = container.querySelector<HTMLElement>("[data-ticket-header]");
  assert.ok(header, "issue header");
  assert.match(header.querySelector("h2")?.textContent ?? "", /Run canvas: node phases\s*#5/);
  assert.equal(header.querySelector("[data-state-pill]")?.textContent, "Open");
  assert.equal(header.querySelector("[data-issue-type]")?.textContent, "Feature");
  assert.match(header.textContent ?? "", /you opened this/);
  assert.equal(card(container)?.querySelector("h3")?.textContent, "Ready to start");
});

const byName = (container: HTMLElement, role: string, name: string) =>
  [...container.querySelectorAll<HTMLElement>(`[role="${role}"], ${role === "button" ? "button" : role}`)].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() === name,
  );
const click = async (el: HTMLElement | undefined) => {
  assert.ok(el, "element to click");
  act(() => el.click());
  await settle();
};

/** Ticket actions that record what they were asked to start. */
function recordingActions() {
  const started: [string, unknown][] = [];
  const record = (what: string) => (ticket: unknown) => void started.push([what, ticket]);
  return { started, ticketActions: { implement: record("implement"), triage: record("triage"), newWorktree: record("newWorktree") } };
}

test("Ready to start shows an Implement split button whose menu holds Implement, Triage and New worktree", async () => {
  const { started, ticketActions } = recordingActions();
  const { container } = await render(github(), { ticketActions });
  const ticket = { repoPath: "E:/alpha", repo: "o/r", number: 5, title: "Run canvas: node phases" };
  await click(byName(card(container)!, "button", "Implement"));
  assert.deepEqual(started, [["implement", ticket]]);
  const toggle = byName(container, "button", "More ways to start") as HTMLElement;
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  await click(toggle);
  const items = [...container.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  assert.deepEqual(items.map((i) => i.textContent), ["Implement", "Triage", "New worktree"]);
  await click(items[1]);
  assert.equal(container.querySelector('[role="menu"]') === null, true);
  await click(toggle);
  await click([...container.querySelectorAll<HTMLElement>('[role="menuitem"]')][2]);
  assert.deepEqual(started.slice(1), [["triage", ticket], ["newWorktree", ticket]]);
});

test("a ticket in another repository offers no Implement, and says where it lives", async () => {
  const { started, ticketActions } = recordingActions();
  const elsewhere: TerminalLink = { ...ticketOnly, ticket: { ...ticketOnly.ticket!, repo: "other/repo" } };
  const { container } = await render(github({ repo: "other/repo" }), { link: elsewhere, ticketActions });
  assert.equal(byName(card(container)!, "button", "Implement") === undefined, true);
  assert.match(card(container)?.textContent ?? "", /other\/repo is not this terminal's repository/);
  assert.deepEqual(started, []);
});

test("a ticket whose slot names the terminal's own repository, in any case, offers Implement", async () => {
  const { ticketActions } = recordingActions();
  const own: TerminalLink = { ...ticketOnly, ticket: { ...ticketOnly.ticket!, repo: "O/R" } };
  const { container } = await render(github(), { link: own, ticketActions });
  assert.ok(byName(card(container)!, "button", "Implement"));
});

/** Terminal links that hand back `link` and record each pin. */
function recordingLinking(link: TerminalLink) {
  const pins: [string, LinkSlotName, LinkRef][] = [];
  return {
    pins,
    linking: {
      linkOf: () => link,
      pin: (terminalId: string, slot: LinkSlotName, ref: LinkRef) => void pins.push([terminalId, slot, ref]),
      unpin: () => {},
      choices: () => [],
      loadChoices: () => {},
    },
  };
}

const blocker: IssueRef = { repo: "o/r", number: 4, title: "Graph run events", state: "OPEN", url: "https://github.com/o/r/issues/4" };
const openPr: IssuePullRequest = { repo: "o/r", number: 12, title: "Node phases", state: "OPEN", url: "https://github.com/o/r/pull/12", checkState: "FAILURE" };

/** The ticket numbers the view asked GitHub for, in order. */
const ticketReads = (calls: [string, Record<string, unknown>][]) =>
  calls.filter(([cmd]) => cmd === "get_github_issue_status").map(([, args]) => args.number);
/** The Link to control over a viewed ticket or pull request, if one shows. */
const linkTo = (container: HTMLElement) => container.querySelector<HTMLElement>('[role="group"][aria-label="Not linked"]');

test("Blocked shows Show the blocker, which shows the blocker without linking it", async () => {
  const { pins, linking } = recordingLinking(ticketOnly);
  const { container, calls } = await render(github({ blockedBy: [blocker], openBlockerCount: 1 }), { linking });
  assert.equal(card(container)?.querySelector("h3")?.textContent, "Blocked by 1 open ticket");
  assert.equal(byName(card(container)!, "button", "Implement") === undefined, true);
  await click(byName(card(container)!, "button", "Show the blocker"));
  assert.deepEqual(pins, [], "showing the blocker changes no slot of the terminal link");
  assert.deepEqual(ticketReads(calls), [5, 4]);
  assert.match(linkTo(container)?.textContent ?? "", /Ticket o\/r#4 is not linked to term-a\.\s*Link to term-a/);
});

test("Pull request open shows Open pull request #N with its check state, which shows the pull request without linking it", async () => {
  const both: TerminalLink = { ...ticketOnly, pull_request: { repo: "o/r", number: 12, source: "activity", pinned: false, at: 2 } };
  const { pins, linking } = recordingLinking(both);
  const prefs = companionPrefs(memoryStorage({ quay_companion_opens_on: "ticket" }));
  const { container } = await render(github({ pullRequests: [openPr] }), { link: both, linking, prefs });
  assert.equal(card(container)?.querySelector("h3")?.textContent, "Pull request open · checks failing");
  await click(byName(card(container)!, "button", "Open pull request #12"));
  assert.equal(container.querySelector("[data-companion-view]")?.getAttribute("data-companion-view"), "pull-request");
  assert.equal(linkTo(container) === null, true, "the terminal's pull request slot already holds it");
  assert.deepEqual(pins, []);
  unmount();

  const other = recordingLinking(ticketOnly);
  const again = await render(github({ pullRequests: [openPr] }), { linking: other.linking });
  await click(byName(card(again.container)!, "button", "Open pull request #12"));
  assert.deepEqual(other.pins, []);
  assert.equal(again.container.querySelector("[data-companion-view]")?.getAttribute("data-companion-view"), "pull-request");
  assert.match(linkTo(again.container)?.textContent ?? "", /Pull request o\/r#12 is not linked to term-a\./);
});

test("Closed shows Reopen, which reopens the ticket and reads it again", async () => {
  let state: IssueStatus["state"] = "CLOSED";
  const { container, calls } = await render(
    github({}, (cmd) => {
      if (cmd === "reopen_github_issue") state = "OPEN";
      if (cmd === "get_github_issue_status") return issue({ state, stateReason: state === "OPEN" ? "REOPENED" : "NOT_PLANNED" });
    }),
  );
  assert.equal(card(container)?.querySelector("h3")?.textContent, "Closed as not planned");
  await click(byName(card(container)!, "button", "Reopen"));
  assert.deepEqual(calls.find(([cmd]) => cmd === "reopen_github_issue")?.[1], { repoPath: "E:/alpha", repo: "o/r", number: 5 });
  assert.equal(card(container)?.querySelector("h3")?.textContent, "Ready to start");
});

const cellButton = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLButtonElement>(`[data-ticket-cell="${id}"] button`) ?? undefined;
const detail = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-cell-detail]");
const description = (container: HTMLElement) => container.querySelector('[aria-label="Description"]');
const comment = (id: string, author: string, createdAt: string, body = id) => ({
  id,
  author,
  createdAt,
  body,
  url: `https://github.com/o/r/issues/5#${id}`,
});

test("the cells are Blocked by, Comments, Pull request and Details; one opens its detail, a second click closes it", async () => {
  const { container } = await render(github({ commentCount: 2, assignees: ["claude"] }));
  assert.deepEqual(
    [...card(container)!.querySelectorAll<HTMLElement>("[data-ticket-cell]")].map((c) => [c.dataset.ticketCell, c.textContent]),
    [
      ["blocked-by", "Blocked byNone open"],
      ["comments", "Comments2"],
      ["pull-request", "Pull requestNone"],
      ["details", "Detailsclaude · 1 label"],
    ],
  );
  assert.equal(detail(container) === null, true);
  assert.equal(description(container)?.textContent, "What to build");
  const details = cellButton(container, "details");
  assert.equal(details?.getAttribute("aria-expanded"), "false");
  await click(details);
  assert.equal(details?.getAttribute("aria-expanded"), "true");
  assert.equal(detail(container)?.getAttribute("aria-label"), "Details");
  assert.equal(detail(container)?.id, details?.getAttribute("aria-controls"));
  assert.equal(description(container) === null, true);
  await click(cellButton(container, "comments"));
  assert.equal(detail(container)?.getAttribute("aria-label"), "Comments");
  assert.equal(details?.getAttribute("aria-expanded"), "false");
  await click(cellButton(container, "comments"));
  assert.equal(detail(container) === null, true);
  assert.ok(description(container));
});

test("on arrival the view opens an open blocker, else a new comment, else nothing", async () => {
  const fresh = [comment("c1", "claude", "2026-11-14T10:00:00Z")];
  const blocked = await render(github({ blockedBy: [blocker], openBlockerCount: 1, comments: fresh, commentCount: 1 }));
  assert.equal(detail(blocked.container)?.getAttribute("aria-label"), "Blocked by");
  unmount();

  const commented = await render(github({ comments: fresh, commentCount: 1 }));
  assert.equal(detail(commented.container)?.getAttribute("aria-label"), "Comments");
  assert.equal(cellButton(commented.container, "comments")?.getAttribute("aria-expanded"), "true");
  unmount();

  const quiet = await render(github());
  assert.equal(detail(quiet.container) === null, true);
});

const typeInto = (el: HTMLTextAreaElement | null, value: string) => {
  assert.ok(el, "text box");
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

test("Comments shows the comment box above the timeline, oldest first, with new comments marked", async () => {
  const comments = [
    comment("c1", "you", "2026-11-14T09:00:00Z", "Started"),
    comment("c2", "claude", "2026-11-14T10:00:00Z", "One check fails"),
  ];
  const { container } = await render(github({ comments, commentCount: 2 }));
  const d = detail(container)!;
  assert.equal(d.getAttribute("aria-label"), "Comments");
  const box = d.querySelector("form");
  const timeline = d.querySelector("ol");
  assert.ok(box && timeline);
  assert.ok(box.compareDocumentPosition(timeline) & Node.DOCUMENT_POSITION_FOLLOWING, "the box is above the timeline");
  const items = [...timeline.querySelectorAll<HTMLElement>("[data-comment]")];
  assert.deepEqual(items.map((i) => i.dataset.comment), ["c1", "c2"]);
  assert.equal(items[0].querySelector("[data-new]") === null, true);
  assert.equal(items[1].querySelector("[data-new]")?.textContent, "New");
});

test("Comment posts what is typed and reads the ticket again", async () => {
  const { container, calls } = await render(github());
  await click(cellButton(container, "comments"));
  typeInto(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]'), "Looks good");
  await click(byName(detail(container)!, "button", "Comment"));
  assert.deepEqual(calls.find(([cmd]) => cmd === "comment_on_github_issue")?.[1], {
    repoPath: "E:/alpha",
    repo: "o/r",
    number: 5,
    body: "Looks good",
  });
  assert.equal(calls.filter(([cmd]) => cmd === "get_github_issue_status").length, 2);
  assert.equal(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')?.value, "");
});

test("the close split button reads Close as completed, or Close with comment once text is typed, with completed, not planned and duplicate", async () => {
  const { container, calls } = await render(github());
  await click(cellButton(container, "comments"));
  const d = () => detail(container)!;
  assert.ok(byName(d(), "button", "Close as completed"));
  await click(byName(d(), "button", "Choose a close reason"));
  const reasons = [...container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  assert.deepEqual(reasons.map((r) => [r.textContent, r.getAttribute("aria-checked")]), [
    ["Completed", "true"],
    ["Not planned", "false"],
    ["Duplicate", "false"],
  ]);
  await click(reasons[1]);
  await click(byName(d(), "button", "Close as not planned"));
  assert.deepEqual(calls.find(([cmd]) => cmd === "close_github_issue")?.[1], {
    repoPath: "E:/alpha",
    repo: "o/r",
    number: 5,
    reason: "NOT_PLANNED",
    comment: null,
  });
  typeInto(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]'), "Done in #12");
  await click(byName(d(), "button", "Close with comment"));
  assert.deepEqual(calls.filter(([cmd]) => cmd === "close_github_issue")[1]?.[1], {
    repoPath: "E:/alpha",
    repo: "o/r",
    number: 5,
    reason: "NOT_PLANNED",
    comment: "Done in #12",
  });
});

test("a closed ticket's comment box has no close button", async () => {
  const { container } = await render(github({ state: "CLOSED", stateReason: "COMPLETED" }));
  await click(cellButton(container, "comments"));
  assert.ok(byName(detail(container)!, "button", "Comment"));
  assert.equal(byName(detail(container)!, "button", "Choose a close reason") === undefined, true);
});

const choices: IssueChoices = {
  assignees: ["you", "claude"],
  labels: [
    { name: "enhancement", color: "a2eeef" },
    { name: "ready-for-agent", color: "3fb950" },
  ],
  types: ["Bug", "Feature", "Task"],
};

const row = (container: HTMLElement, name: string) => detail(container)?.querySelector<HTMLElement>(`[data-detail-row="${name}"]`);

test("Details lists Assignees, Labels, Type, Milestone, Parent, Blocked by and Development", async () => {
  const { container } = await render(
    github({
      milestone: { title: "v1", url: "https://github.com/o/r/milestone/1" },
      parent: { repo: "o/r", number: 2, title: "Graph runs", state: "OPEN", url: "https://github.com/o/r/issues/2" },
      blockedBy: [{ ...blocker, state: "CLOSED" }],
      pullRequests: [openPr],
    }),
  );
  await click(cellButton(container, "details"));
  assert.deepEqual(
    [...detail(container)!.querySelectorAll<HTMLElement>("[data-detail-row]")].map((r) => r.dataset.detailRow),
    ["Assignees", "Labels", "Type", "Milestone", "Parent", "Blocked by", "Development"],
  );
  const links = (name: string) => [...row(container, name)!.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
  assert.deepEqual(links("Milestone"), [["v1", "https://github.com/o/r/milestone/1"]]);
  assert.deepEqual(links("Parent"), [["Graph runs #2", "https://github.com/o/r/issues/2"]]);
  assert.deepEqual(links("Blocked by"), [["Graph run events #4", "https://github.com/o/r/issues/4"]]);
  assert.deepEqual(links("Development"), [["Node phases #12", "https://github.com/o/r/pull/12"]]);
  for (const name of ["Milestone", "Parent", "Blocked by", "Development"]) {
    assert.equal(row(container, name)?.querySelector("button") === null, true, `${name} is read-only`);
  }
});

test("Assign yourself shows while the ticket is unassigned and assigns the viewer", async () => {
  let assignees: string[] = [];
  const { container, calls } = await render(
    github({}, (cmd, args) => {
      if (cmd === "edit_github_issue_assignees") assignees = args.add as string[];
      if (cmd === "get_github_issue_status") return issue({ assignees });
    }),
  );
  await click(cellButton(container, "details"));
  await click(byName(row(container, "Assignees")!, "button", "Assign yourself"));
  assert.deepEqual(calls.find(([cmd]) => cmd === "edit_github_issue_assignees")?.[1], {
    repoPath: "E:/alpha",
    repo: "o/r",
    number: 5,
    add: ["you"],
    remove: [],
  });
  assert.equal(byName(row(container, "Assignees")!, "button", "Assign yourself") === undefined, true);
  assert.match(row(container, "Assignees")?.textContent ?? "", /you/);
});

test("the Assignees, Labels and Type Edit pickers offer the repository's choices and change the ticket", async () => {
  const { container, calls } = await render(
    github({ assignees: ["claude"] }, (cmd) => (cmd === "get_github_issue_choices" ? choices : undefined)),
  );
  await click(cellButton(container, "details"));

  const editAssignees = byName(row(container, "Assignees")!, "button", "Edit assignees");
  assert.equal(editAssignees?.getAttribute("aria-expanded"), "false");
  await click(editAssignees);
  assert.equal(editAssignees?.getAttribute("aria-expanded"), "true");
  assert.deepEqual(calls.find(([cmd]) => cmd === "get_github_issue_choices")?.[1], { repoPath: "E:/alpha", repo: "o/r" });
  const people = [...row(container, "Assignees")!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  assert.deepEqual(people.map((p) => [p.closest("label")?.textContent, p.checked]), [["you", false], ["claude", true]]);
  await click(people[1]);
  assert.deepEqual(calls.find(([cmd]) => cmd === "edit_github_issue_assignees")?.[1], {
    repoPath: "E:/alpha",
    repo: "o/r",
    number: 5,
    add: [],
    remove: ["claude"],
  });

  await click(byName(row(container, "Labels")!, "button", "Edit labels"));
  const labels = [...row(container, "Labels")!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  assert.deepEqual(labels.map((l) => [l.closest("label")?.textContent, l.checked]), [["enhancement", true], ["ready-for-agent", false]]);
  await click(labels[1]);
  assert.deepEqual(calls.find(([cmd]) => cmd === "edit_github_issue_labels")?.[1], {
    repoPath: "E:/alpha",
    repo: "o/r",
    number: 5,
    add: ["ready-for-agent"],
    remove: [],
  });

  await click(byName(row(container, "Type")!, "button", "Edit type"));
  const types = [...row(container, "Type")!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  assert.deepEqual(types.map((t) => [t.closest("label")?.textContent, t.checked]), [
    ["No type", false],
    ["Bug", false],
    ["Feature", true],
    ["Task", false],
  ]);
  await click(types[1]);
  assert.deepEqual(calls.find(([cmd]) => cmd === "set_github_issue_type")?.[1], {
    repoPath: "E:/alpha",
    repo: "o/r",
    number: 5,
    issueType: "Bug",
  });
});

test("Blocked by lists each blocker and the parent, and Show opens one in the companion without linking it", async () => {
  const { pins, linking } = recordingLinking(ticketOnly);
  const parent: IssueRef = { repo: "o/p", number: 2, title: "Graph runs", state: "OPEN", url: "https://github.com/o/p/issues/2" };
  const { container, calls } = await render(
    github({ blockedBy: [blocker, { ...blocker, number: 3, title: "Old", state: "CLOSED" }], openBlockerCount: 1, parent }),
    { linking },
  );
  const items = [...detail(container)!.querySelectorAll<HTMLElement>("[data-ref]")];
  assert.deepEqual(items.map((i) => i.dataset.ref), ["o/r#4", "o/r#3", "o/p#2"]);
  assert.match(items[0].textContent ?? "", /Graph run events #4.*Open/);
  assert.match(items[1].textContent ?? "", /Closed/);
  await click(byName(items[2], "button", "Show Graph runs #2"));
  assert.deepEqual(pins, []);
  assert.deepEqual(calls.filter(([cmd]) => cmd === "get_github_issue_status").at(-1)?.[1], { repoPath: "E:/alpha", repo: "o/p", number: 2 });
  assert.match(linkTo(container)?.textContent ?? "", /Ticket o\/p#2 is not linked to term-a\./);
});

test("Pull request lists the pull requests that will close the ticket, and Show opens one in the companion", async () => {
  const { pins, linking } = recordingLinking(ticketOnly);
  const merged: IssuePullRequest = { ...openPr, number: 9, title: "Earlier try", state: "MERGED", checkState: "SUCCESS" };
  const { container } = await render(github({ pullRequests: [openPr, merged] }), { linking });
  await click(cellButton(container, "pull-request"));
  const items = [...detail(container)!.querySelectorAll<HTMLElement>("[data-ref]")];
  assert.deepEqual(items.map((i) => i.dataset.ref), ["o/r#12", "o/r#9"]);
  assert.match(items[0].textContent ?? "", /Node phases #12.*Open · checks failing/);
  assert.match(items[1].textContent ?? "", /Merged/);
  await click(byName(items[0], "button", "Show Node phases #12"));
  assert.deepEqual(pins, []);
  assert.equal(container.querySelector("[data-companion-view]")?.getAttribute("data-companion-view"), "pull-request");
  unmount();

  const none = await render(github());
  await click(cellButton(none.container, "pull-request"));
  assert.match(detail(none.container)?.textContent ?? "", /No pull request will close this ticket yet\./);
});

const readiness = (): PullRequestReadiness => ({
  repo: "o/r",
  number: 12,
  title: "Node phases",
  body: "",
  url: "https://github.com/o/r/pull/12",
  state: "OPEN",
  isDraft: false,
  baseRefName: "master",
  headRefName: "ticket-5",
  headRefOid: "0123456789abcdef0123456789abcdef01234567",
  updatedAt: "2026-12-10T12:00:00Z",
  headBranchExists: true,
  isCrossRepository: false,
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  reviewDecision: null,
  checks: { failing: 0, pending: 0, skipped: 0, passing: 1 },
  comments: { total: 0, unresolved: 0 },
  commits: 1,
});

const slotSwitch = (container: HTMLElement) => container.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Linked to this terminal"]');
const shownView = (container: HTMLElement) => container.querySelector("[data-companion-view]")?.getAttribute("data-companion-view");
const viewSwitchLabels = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Companion view"] [role="radio"]')].map((r) => r.textContent);

test("with both slots filled the pull request shows first, and a switch naming each slot's source reaches the ticket", async () => {
  const both: TerminalLink = { ...ticketOnly, pull_request: { repo: "o/r", number: 12, source: "activity", pinned: false, at: 2 } };
  const { container } = await render(github({}, (cmd) => (cmd === "get_github_pr_readiness" ? readiness() : undefined)), { link: both });
  assert.equal(shownView(container), "pull-request");
  const radios = () => [...slotSwitch(container)!.querySelectorAll<HTMLElement>('[role="radio"]')];
  assert.deepEqual(
    radios().map((r) => [r.textContent, r.getAttribute("aria-checked")]),
    [
      ["Pull request o/r#12 from agent activity", "true"],
      ["Ticket o/r#5 from its launch", "false"],
    ],
  );
  assert.deepEqual(viewSwitchLabels(container), ["Pull request", "Repository"], "the slot switch, not the view switch, reaches the ticket");
  await click(radios()[1]);
  assert.equal(shownView(container), "ticket");
  assert.deepEqual(radios().map((r) => r.getAttribute("aria-checked")), ["false", "true"]);
  await click(radios()[0]);
  assert.equal(shownView(container), "pull-request");
});

test("the slot switch shows only when both slots are filled", async () => {
  const ticket = await render(github());
  assert.equal(slotSwitch(ticket.container) === null, true);
  assert.deepEqual(viewSwitchLabels(ticket.container), ["Ticket", "Repository"]);
  unmount();

  const prOnly: TerminalLink = { ticket: null, pull_request: { repo: "o/r", number: 12, source: "branch", pinned: false, at: 2 }, candidates: [] };
  const pr = await render(() => readiness(), { link: prOnly });
  assert.equal(shownView(pr.container), "pull-request");
  assert.equal(slotSwitch(pr.container) === null, true);
});

test("a ticket handed to the companion shows in the Ticket view over the terminal's views, and Show the blocker opens the blocker there", async () => {
  const shown: LinkRef[] = [];
  const blocker: IssueRef = { repo: "o/r", number: 4, title: "Blocker", state: "OPEN", url: "" };
  const { container, calls } = await render(github({ number: 9, blockedBy: [blocker], openBlockerCount: 1 }), {
    link: { ticket: null, pull_request: null, candidates: [] },
    ticket: { repoPath: "E:/alpha", repo: null, number: 9, seq: 1 },
    onShowTicket: (ref: LinkRef) => shown.push(ref),
  });
  assert.equal(container.querySelector("[data-companion-view]")?.getAttribute("data-companion-view"), "ticket");
  assert.deepEqual(calls[0], ["get_github_issue_status", { repoPath: "E:/alpha", repo: null, number: 9 }]);
  const show = [...container.querySelectorAll("button")].find((b) => b.textContent === "Show the blocker");
  assert.ok(show);
  act(() => show.click());
  assert.deepEqual(shown, [{ repo: "o/r", number: 4 }]);
});

test("a ticket handed to the companion shows with no terminal selected, and Back leaves it", async () => {
  const { container } = await render(github({ number: 9 }), {
    selectedTerminal: null,
    ticket: { repoPath: "E:/alpha", repo: null, number: 9, seq: 1 },
  });
  assert.equal(card(container)?.querySelector("h3")?.textContent, "Ready to start");
  const back = container.querySelector<HTMLButtonElement>('button[aria-label="Close this ticket"]');
  assert.ok(back);
  act(() => back.click());
  assert.equal(container.querySelector("[data-companion-view]") === null, true);
});

test("a ticket handed to the companion gives way once another terminal is selected", async () => {
  const props = {
    projects: [{ path: "E:/alpha", name: "Alpha", terminal_ids: [] }],
    projectWorktrees: {},
    views: COMPANION_VIEWS,
    prefs: companionPrefs(memoryStorage()),
    ticket: { repoPath: "E:/alpha", repo: null, number: 9, seq: 1 },
  };
  const { container } = await render(github({ number: 9 }), { link: { ticket: null, pull_request: null, candidates: [] }, ticket: props.ticket });
  assert.ok(container.querySelector('button[aria-label="Close this ticket"]'));
  const other: TerminalInfo = { ...terminalInfo("b", "E:/alpha"), link: { ticket: null, pull_request: null, candidates: [] } };
  act(() => mounted!.root.render(createElement(Companion, { ...props, selectedTerminal: other })));
  await settle();
  assert.equal(container.querySelector('button[aria-label="Close this ticket"]') === null, true);
  assert.equal(container.querySelector("[data-companion-view]")?.getAttribute("data-companion-view"), "repository");
});

/** The companion on one terminal with no link, and a ticket handed to it over that terminal's views. */
async function renderUnderTicket() {
  const props = {
    selectedTerminal: { ...terminalInfo("a", "E:/alpha"), link: { ticket: null, pull_request: null, candidates: [] } },
    projects: [{ path: "E:/alpha", name: "Alpha", terminal_ids: [] }],
    projectWorktrees: {},
    views: COMPANION_VIEWS,
    prefs: companionPrefs(memoryStorage()),
    ticket: { repoPath: "E:/alpha", repo: null, number: 9, seq: 1 } as CompanionTicket | null,
  };
  const { container } = await render(github({ number: 9 }), { link: props.selectedTerminal.link, ticket: props.ticket });
  return {
    ticketOver: () => container.querySelector('button[aria-label="Close this ticket"]') !== null,
    shown: () => container.querySelector("[data-companion-view]")?.getAttribute("data-companion-view"),
    rerender: async (over: { showRequest?: CompanionShowRequest; ticket?: CompanionTicket | null }) => {
      act(() => mounted!.root.render(createElement(Companion, { ...props, ...over })));
      await settle();
    },
  };
}
const repositoryAsk: CompanionShowRequest = { terminalId: "a", view: "repository", seq: 1 };

test("a ticket handed to the companion gives way to a view asked for over it, and stays away", async () => {
  const { ticketOver, shown, rerender } = await renderUnderTicket();
  assert.ok(ticketOver());
  await rerender({ showRequest: repositoryAsk });
  assert.ok(!ticketOver());
  assert.equal(shown(), "repository");
  await rerender({ showRequest: repositoryAsk, ticket: { repoPath: "E:/alpha", repo: null, number: 10, seq: 2 } });
  assert.ok(ticketOver(), "a ticket picked after the request shows over the view");
});

test("a ticket handed to the companion stays when a view is asked for on another terminal, or a merge brings up the pull request", async () => {
  const { ticketOver, rerender } = await renderUnderTicket();
  await rerender({ showRequest: { ...repositoryAsk, terminalId: "b" } });
  assert.ok(ticketOver());
  await rerender({ showRequest: { terminalId: "a", view: "pull-request", pullRequest: { kind: "merged" }, seq: 2 } });
  assert.ok(ticketOver());
});

test("a ticket handed over after the last one was withdrawn shows, though it carries the same seq", async () => {
  const { ticketOver, rerender } = await renderUnderTicket();
  await rerender({ showRequest: repositoryAsk });
  await rerender({ showRequest: repositoryAsk, ticket: null });
  await rerender({ showRequest: repositoryAsk, ticket: { repoPath: "E:/alpha", repo: null, number: 11, seq: 1 } });
  assert.ok(ticketOver());
});

test("the refresh button reloads the ticket and open Details choices, and works on loose tickets", async () => {
  let title = "Initial ticket";
  let holdNext = false;
  let resolveNext: ((v: unknown) => void) | null = null;
  let choices: IssueChoices = { labels: [{ name: "bug", color: "d73a4a" }], assignees: ["alice"], types: ["Feature"] };
  const { container, calls } = await render(
    github({}, (cmd) => {
      if (cmd === "get_github_issue_status") {
        if (holdNext) return new Promise((r) => { resolveNext = r; });
        return issue({ title });
      }
      if (cmd === "get_github_issue_choices") return choices;
      return undefined;
    }),
  );
  // Open Details and Labels editor so get_github_issue_choices is mounted.
  const detailsBtn = container.querySelector<HTMLButtonElement>('[data-ticket-cell="details"] button');
  assert.ok(detailsBtn);
  act(() => detailsBtn.click());
  await settle();
  const editLabels = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === "Edit labels");
  assert.ok(editLabels);
  act(() => editLabels.click());
  await settle();
  assert.equal(calls.filter(([cmd]) => cmd === "get_github_issue_choices").length, 1);

  const btn = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh ticket"]');
  assert.ok(btn, "refresh button");
  assert.equal(btn.getAttribute("aria-busy"), null);
  assert.equal(btn.disabled, false);

  holdNext = true;
  title = "Updated ticket";
  choices = {
    labels: [
      { name: "bug", color: "d73a4a" },
      { name: "urgent", color: "ff0000" },
    ],
    assignees: ["alice"],
    types: ["Feature"],
  };
  act(() => btn.click());
  assert.equal(btn.getAttribute("aria-busy"), "true");
  assert.equal(btn.disabled, false);

  act(() => resolveNext?.(issue({ title })));
  await settle();
  assert.equal(btn.getAttribute("aria-busy"), null);
  assert.match(container.querySelector("[data-ticket-header] h2")?.textContent ?? "", /Updated ticket/);
  assert.equal(calls.filter(([cmd]) => cmd === "get_github_issue_choices").length, 2);
  assert.match(container.textContent ?? "", /urgent/);

  // Loose tickets opened over the companion also carry the refresh button.
  unmount();
  holdNext = false;
  const loose = await render(
    github({ number: 9, title: "Loose ticket" }),
    {
      link: { ticket: null, pull_request: null, candidates: [] },
      ticket: { repoPath: "E:/alpha", repo: null, number: 9, seq: 1 } satisfies CompanionTicket,
    },
  );
  const looseBtn = loose.container.querySelector<HTMLButtonElement>('button[aria-label="Refresh ticket"]');
  assert.ok(looseBtn, "loose ticket refresh button");
  act(() => looseBtn.click());
  await settle();
  assert.equal(loose.calls.filter(([cmd]) => cmd === "get_github_issue_status").length, 2);
});

test("an initial ticket load error offers Retry, which reloads the ticket", async () => {
  let fail = true;
  const { container } = await render(
    github({}, (cmd) => {
      if (cmd === "get_github_issue_status") {
        if (fail) throw new Error("gh timed out");
        return issue({ title: "Recovered ticket" });
      }
      return undefined;
    }),
  );
  assert.match(container.textContent ?? "", /Could not read ticket #5: gh timed out/);
  const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Retry");
  assert.ok(retry, "Retry button");
  fail = false;
  act(() => retry.click());
  await settle();
  assert.match(container.querySelector("[data-ticket-header] h2")?.textContent ?? "", /Recovered ticket/);
});

/** Settles renders until `ready` holds, as the Markdown module loads with import(). */
async function until(ready: () => boolean, what: string) {
  for (let i = 0; i < 200 && !ready(); i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  assert.ok(ready(), what);
}

const MARKDOWN = "## What happens\n\n- one\n- two\n\nIt is *slow* in `paste.ts`.";

test("the description and comments are drawn as Markdown, not as the text they are written in", async () => {
  const { container } = await render(github({ body: MARKDOWN }));
  await until(() => description(container)?.querySelector("li") != null, "the description was never drawn as Markdown");
  const body = description(container)!;
  assert.equal(body.querySelector("h1, h2, h3, h4, h5, h6")?.textContent, "What happens");
  assert.deepEqual([...body.querySelectorAll("li")].map((li) => li.textContent), ["one", "two"]);
  assert.equal(body.querySelector("em")?.textContent, "slow");
  assert.equal(body.querySelector("code")?.textContent, "paste.ts");
  assert.doesNotMatch(body.textContent ?? "", /##|\*slow\*|`/);
  unmount();

  const commented = await render(github({ comments: [comment("c1", "ann", "2026-11-13T11:00:00Z", MARKDOWN)], commentCount: 1 }));
  if (detail(commented.container)?.getAttribute("aria-label") !== "Comments") await click(cellButton(commented.container, "comments"));
  const posted = () => commented.container.querySelector<HTMLElement>('[data-comment="c1"]');
  await until(() => posted()?.querySelector("li") != null, "the comment was never drawn as Markdown");
  assert.equal(posted()?.querySelector("em")?.textContent, "slow");
});

test("a link or image in a ticket opens and reads nothing: a link is its label, an image is not shown", async () => {
  const { container, calls } = await render(github({ body: "See [the file](C:/Windows/win.ini) and ![shot](https://e.com/a.png) or ![local](notes.png)." }));
  await until(() => description(container)?.querySelector("[data-image-refused]") != null, "the description was never drawn as Markdown");
  const body = description(container)!;
  assert.equal(body.querySelector("a, button, [role='link']") === null, true);
  assert.equal(body.querySelector("img") === null, true);
  assert.match(body.textContent ?? "", /See the file and/);
  assert.equal(calls.some(([cmd]) => cmd === "surface_image" || cmd === "surface_show_file"), false);
});

// ---- Following the shared poll (#1239) ----

/** How many times `cmd` was called. */
const count = (calls: [string, Record<string, unknown>][], cmd: string) => calls.filter(([c]) => c === cmd).length;
const noop = () => {};

test("a GitHub change reloads the ticket in place, keeping the open cell and a typed comment (#1239)", async () => {
  let title = "Before";
  const { container, calls, rerender } = await render(github({}, (cmd) => (cmd === "get_github_issue_status" ? issue({ title }) : undefined)), {
    github: { changeSeq: 3, onActed: noop, onOperatorRefresh: noop },
  });
  await click(cellButton(container, "comments"));
  const box = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');
  assert.ok(box);
  typeInto(box, "Half typed");
  title = "After";
  await rerender({ github: { changeSeq: 4, onActed: noop, onOperatorRefresh: noop } });
  assert.match(container.querySelector("[data-ticket-header] h2")?.textContent ?? "", /After/);
  assert.equal(count(calls, "get_github_issue_status"), 2);
  assert.ok(container.querySelector('textarea[aria-label="Comment"]') === box, "the box was not remounted");
  assert.equal(box.value, "Half typed");
});

test("a GitHub change reloads an open picker's choices and leaves it open (#1239)", async () => {
  let labels = [{ name: "bug", color: "d73a4a" }];
  const { container, calls, rerender } = await render(
    github({}, (cmd) => (cmd === "get_github_issue_choices" ? ({ labels, assignees: [], types: [] } satisfies IssueChoices) : undefined)),
    { github: { changeSeq: 0, onActed: noop, onOperatorRefresh: noop } },
  );
  await click(cellButton(container, "details"));
  await click(byName(container, "button", "Edit labels"));
  labels = [...labels, { name: "urgent", color: "ff0000" }];
  await rerender({ github: { changeSeq: 1, onActed: noop, onOperatorRefresh: noop } });
  assert.equal(count(calls, "get_github_issue_choices"), 2);
  assert.match(container.querySelector("fieldset")?.textContent ?? "", /urgent/);
});

test("a ticket handed to the companion follows GitHub changes too (#1239)", async () => {
  const { calls, rerender } = await render(github({ number: 9 }), {
    link: { ticket: null, pull_request: null, candidates: [] },
    ticket: { repoPath: "E:/alpha", repo: null, number: 9, seq: 1 } satisfies CompanionTicket,
    github: { changeSeq: 0, onActed: noop, onOperatorRefresh: noop },
  });
  await rerender({ github: { changeSeq: 1, onActed: noop, onOperatorRefresh: noop } });
  assert.equal(count(calls, "get_github_issue_status"), 2);
});

test("each of Quay's own ticket actions reports itself, and the view reloads once for it (#1239)", async () => {
  const at = { repoPath: "E:/alpha", repo: "o/r", number: 5 };
  const choices: IssueChoices = { labels: [{ name: "bug", color: "d73a4a" }], assignees: ["alice"], types: ["Bug", "Feature"] };
  const pick = async (c: HTMLElement, picker: string, choice: string) => {
    await click(cellButton(c, "details"));
    await click(byName(c, "button", `Edit ${picker}`));
    const option = [...c.querySelectorAll("fieldset label")].find((l) => l.textContent?.trim() === choice);
    await click(option?.querySelector("input") ?? undefined);
  };
  const cases: [string, Partial<IssueStatus>, (container: HTMLElement) => Promise<void>][] = [
    [
      "comment",
      {},
      async (c) => {
        await click(cellButton(c, "comments"));
        typeInto(c.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]'), "Looks good");
        await click(byName(detail(c)!, "button", "Comment"));
      },
    ],
    [
      "close",
      {},
      async (c) => {
        await click(cellButton(c, "comments"));
        await click(byName(c, "button", "Close as completed"));
      },
    ],
    ["reopen", { state: "CLOSED", stateReason: "COMPLETED" }, (c) => click(byName(c, "button", "Reopen"))],
    ["assign", {}, (c) => pick(c, "assignees", "alice")],
    ["label", {}, (c) => pick(c, "labels", "bug")],
    ["type", {}, (c) => pick(c, "type", "Bug")],
  ];
  for (const [name, status, run] of cases) {
    const acted: unknown[] = [];
    const onActed = (where: unknown) => acted.push(where);
    const view = await render(github(status, (cmd) => (cmd === "get_github_issue_choices" ? choices : undefined)), { github: { changeSeq: 0, onActed, onOperatorRefresh: noop } });
    await run(view.container);
    assert.deepEqual(acted, [at], name);
    // The app answers a report with a bump, which is what reloads the view.
    await view.rerender({ github: { changeSeq: 1, onActed, onOperatorRefresh: noop } });
    assert.equal(count(view.calls, "get_github_issue_status"), 2, `${name}: one read on arrival, one for the action`);
    unmount();
  }
});

test("a ticket comment GitHub refuses reports no action, and the view still reads the ticket again (#1239)", async () => {
  const acted: unknown[] = [];
  const { container, calls } = await render(
    github({}, (cmd) => (cmd === "comment_on_github_issue" ? Promise.reject(new Error("no")) : undefined)),
    { github: { changeSeq: 0, onActed: (at: unknown) => acted.push(at), onOperatorRefresh: noop } },
  );
  await click(cellButton(container, "comments"));
  typeInto(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]'), "Looks good");
  await click(byName(detail(container)!, "button", "Comment"));
  assert.deepEqual(acted, []);
  assert.equal(count(calls, "get_github_issue_status"), 2);
});

test("the view's Refresh, and Retry after a failed read, restart a stopped poll; a poll's own reload does not (#1238)", async () => {
  let failing = true;
  let restarts = 0;
  const follow = (changeSeq: number) => ({ github: { changeSeq, onActed: noop, onOperatorRefresh: () => void restarts++ } });
  const { container, rerender } = await render(
    github({}, (cmd) => {
      if (failing && cmd === "get_github_issue_status") throw new Error("Bad credentials");
      return undefined;
    }),
    follow(0),
  );
  failing = false;
  await click(byName(container, "button", "Retry"));
  assert.equal(restarts, 1);
  await rerender(follow(1));
  assert.equal(restarts, 1);
  await click(byName(container, "button", "Refresh ticket"));
  assert.equal(restarts, 2);
});

/** Terminal links whose pins land in the link `linkOf` hands back, as `useTerminalLinks` does. */
function pinningLinking(start: TerminalLink) {
  const pins: [string, LinkSlotName, LinkRef][] = [];
  let link = start;
  return {
    pins,
    linking: {
      linkOf: () => link,
      pin: (terminalId: string, slot: LinkSlotName, ref: LinkRef) => {
        pins.push([terminalId, slot, ref]);
        link = { ...link, [slot]: { ...ref, source: "pin", pinned: true, at: 9 } };
      },
      unpin: () => {},
      choices: () => [],
      loadChoices: () => {},
      ownRepoOf: () => "o/r",
    },
  };
}

const empty: TerminalLink = { ticket: null, pull_request: null, candidates: [] };

test("a Source control pick of a ticket shows it for a terminal with no link, links nothing, and Link to pins it (#1433)", async () => {
  const { pins, linking } = pinningLinking(empty);
  const { container, calls, rerender } = await render(github({ number: 7 }), { link: empty, linking });
  assert.equal(shownView(container), "repository");
  await rerender({ showRequest: viewRequest("a", "ticket", { repo: "o/r", number: 7 }, 1) });
  assert.equal(shownView(container), "ticket");
  assert.deepEqual(calls.filter(([cmd]) => cmd === "get_github_issue_status").at(-1)?.[1], { repoPath: "E:/alpha", repo: "o/r", number: 7 });
  assert.deepEqual(pins, [], "a pick makes no pin");
  assert.equal(container.querySelector('[aria-label="Terminal link"]') === null, true, "the link bar still shows nothing linked");

  await click(byName(linkTo(container)!, "button", "Link to term-a"));
  assert.deepEqual(pins, [["a", "ticket", { repo: "o/r", number: 7 }]]);
  await rerender({});
  assert.equal(linkTo(container) === null, true, "the control goes once the slot holds the ticket");
  assert.equal(shownView(container), "ticket");
});

test("a Source control pick of a pull request shows it for the terminal, links nothing, and Link to pins it (#1433)", async () => {
  const { pins, linking } = pinningLinking(ticketOnly);
  const { container, calls, rerender } = await render(github({}, (cmd) => (cmd === "get_github_pr_readiness" ? readiness() : undefined)), { linking });
  await rerender({ showRequest: viewRequest("a", "pull_request", { repo: "o/r", number: 12 }, 1) });
  assert.equal(shownView(container), "pull-request");
  assert.deepEqual(calls.filter(([cmd]) => cmd === "get_github_pr_readiness").at(-1)?.[1], { repoPath: "E:/alpha", repo: "o/r", number: 12 });
  assert.deepEqual(pins, []);
  await click(byName(linkTo(container)!, "button", "Link to term-a"));
  assert.deepEqual(pins, [["a", "pull_request", { repo: "o/r", number: 12 }]]);
  await rerender({});
  assert.equal(linkTo(container) === null, true);
});

test("a pick of what the slot already holds shows the link's own, with no Link to (#1433)", async () => {
  const { pins, linking } = pinningLinking(ticketOnly);
  const { container, rerender } = await render(github(), { linking, showRequest: null });
  await rerender({ showRequest: viewRequest("a", "ticket", { repo: null, number: 5 }, 1) });
  assert.equal(shownView(container), "ticket");
  assert.equal(linkTo(container) === null, true);
  assert.deepEqual(pins, []);
});

test("the viewed ticket goes when another terminal is selected, and the terminal's own link shows on coming back (#1433)", async () => {
  const linking = { ...recordingLinking(ticketOnly).linking, linkOf: (terminal: TerminalInfo) => terminal.link ?? null };
  const { container, calls, rerender } = await render(github(), { linking });
  await rerender({ showRequest: viewRequest("a", "ticket", { repo: "o/r", number: 7 }, 1) });
  assert.ok(linkTo(container));
  const other: TerminalInfo = { ...terminalInfo("b", "E:/alpha"), link: empty };
  await rerender({ selectedTerminal: other });
  assert.equal(shownView(container), "repository");
  await rerender({ selectedTerminal: { ...terminalInfo("a", "E:/alpha"), link: ticketOnly } });
  assert.equal(shownView(container), "ticket");
  assert.equal(linkTo(container) === null, true);
  assert.deepEqual(ticketReads(calls).at(-1), 5, "the link's own ticket");
});

test("with both slots filled, a viewed ticket checks no slot, and the slot switch's Ticket shows the link's own (#1433)", async () => {
  const both: TerminalLink = { ...ticketOnly, pull_request: { repo: "o/r", number: 12, source: "activity", pinned: false, at: 2 } };
  const { container, calls, rerender } = await render(github({}, (cmd) => (cmd === "get_github_pr_readiness" ? readiness() : undefined)), { link: both });
  await rerender({ showRequest: viewRequest("a", "ticket", { repo: "o/r", number: 7 }, 1) });
  assert.equal(shownView(container), "ticket");
  const radios = () => [...slotSwitch(container)!.querySelectorAll<HTMLElement>('[role="radio"]')];
  assert.deepEqual(radios().map((r) => r.getAttribute("aria-checked")), ["false", "false"]);
  await click(radios()[1]);
  assert.equal(shownView(container), "ticket");
  assert.equal(linkTo(container) === null, true);
  assert.deepEqual(radios().map((r) => r.getAttribute("aria-checked")), ["false", "true"]);
  assert.deepEqual(ticketReads(calls).at(-1), 5);
});

test("Implement on a viewed ticket starts work on that ticket and pins nothing (#1433)", async () => {
  const { started, ticketActions } = recordingActions();
  const { pins, linking } = pinningLinking(empty);
  const { container, rerender } = await render(github({ number: 7 }), { link: empty, linking, ticketActions });
  await rerender({ showRequest: viewRequest("a", "ticket", { repo: null, number: 7 }, 1) });
  await click(byName(card(container)!, "button", "Implement"));
  assert.deepEqual(started, [["implement", { repoPath: "E:/alpha", repo: null, number: 7, title: "Run canvas: node phases" }]]);
  assert.deepEqual(pins, []);
});

test("a viewed ref without a repository is in the terminal's own, and one in another repository is not the slot's (#1433)", async () => {
  const own: TerminalLink = { ...ticketOnly, ticket: { repo: null, number: 7, source: "launch", pinned: false, at: 1 } };
  const { pins, linking } = pinningLinking(own);
  const { container, calls, rerender } = await render(github({ number: 7 }), { link: own, linking });
  await rerender({ showRequest: viewRequest("a", "ticket", { repo: "O/R", number: 7 }, 1) });
  assert.equal(linkTo(container) === null, true, "o/r is the terminal's own repository, in any case");
  await rerender({ showRequest: viewRequest("a", "ticket", { repo: "other/x", number: 7 }, 2) });
  assert.deepEqual(calls.filter(([cmd]) => cmd === "get_github_issue_status").at(-1)?.[1], { repoPath: "E:/alpha", repo: "other/x", number: 7 });
  assert.match(linkTo(container)?.textContent ?? "", /Ticket other\/x#7 is not linked to term-a\./);
  assert.deepEqual(pins, []);
  unmount();

  // While the terminal's own repository is not known, a named ref is not one without a repository
  const unknown = { ...pinningLinking(own).linking, ownRepoOf: () => null };
  const again = await render(github({ number: 7 }), { link: own, linking: unknown });
  await again.rerender({ showRequest: viewRequest("a", "ticket", { repo: "o/r", number: 7 }, 1) });
  assert.ok(linkTo(again.container));
});
