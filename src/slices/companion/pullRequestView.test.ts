/// <reference types="node" />
// Component tests for the companion's pull request view (#638): the header, the readiness card and
// its cells, the merge split button with its confirm step, and the controls after a merge or close.
// GitHub is reached through Tauri's `invoke`, the out-of-process boundary these tests fake.
import { fakeInvoke } from "../../test-support/dom.ts";
import { installShellLook } from "../../test-support/shellLook.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { TerminalInfo, TerminalLink } from "../terminal/types.ts";
import type {
  PullRequestCheck,
  PullRequestCommit,
  PullRequestFile,
  PullRequestReadiness,
  PullRequestState,
  PullRequestTimeline,
} from "../github/types.ts";
import { companionPrefs } from "./companionPrefs.ts";
import { memoryStorage, terminalInfo } from "./fixtures/companionFixtures.ts";
import type { DiffLensTarget } from "./diffLensTarget.ts";

const { Companion, COMPANION_VIEWS } = await import("./Companion.tsx");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  fakeInvoke((cmd) => Promise.reject(new Error(`no fake for ${cmd}`)));
  unmount();
});

/** Unmounts the rendered companion, so a test can render another. */
function unmount() {
  if (!mounted) return;
  const { root, container } = mounted;
  act(() => root.unmount());
  container.remove();
  mounted = null;
}

const SHA = "0123456789abcdef0123456789abcdef01234567";
const pr = (over: Partial<PullRequestReadiness> = {}): PullRequestReadiness => ({
  repo: "o/r",
  number: 12,
  title: "Add the thing",
  body: "Closes #5",
  url: "https://github.com/o/r/pull/12",
  state: "OPEN",
  isDraft: false,
  baseRefName: "master",
  headRefName: "ticket-5",
  headRefOid: SHA,
  updatedAt: "2026-12-10T12:00:00Z",
  headBranchExists: true,
  isCrossRepository: false,
  additions: 120,
  deletions: 30,
  changedFiles: 3,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  reviewDecision: null,
  checks: { failing: 0, pending: 0, skipped: 0, passing: 4 },
  comments: { total: 2, unresolved: 1 },
  commits: 3,
  ...over,
});

const link: TerminalLink = {
  ticket: null,
  pull_request: { repo: "o/r", number: 12, source: "branch", pinned: false, at: 1 },
  candidates: [],
};

/** Flushes the promise callbacks a fake `invoke` answer queues, inside `act`. */
const settle = () => act(async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
});

async function render(answer: (cmd: string, args: Record<string, unknown>) => unknown, given: Record<string, unknown> = {}) {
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

const byName = (container: HTMLElement, role: string, name: string) =>
  [...container.querySelectorAll<HTMLElement>(`[role="${role}"], ${role === "button" ? "button" : role}`)].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() === name,
  );
const click = async (el: HTMLElement | undefined) => {
  assert.ok(el, "element to click");
  act(() => el.click());
  await settle();
};

// ---- The cells' details (#639) ----

const cellButton = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLButtonElement>(`[data-cell="${id}"] button`) ?? undefined;
const detail = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-cell-detail]");
const description = (container: HTMLElement) => container.querySelector('[aria-label="Description"]');

const checks: PullRequestCheck[] = [
  { checkRunId: 1, name: "build", workflow: "CI", outcome: "passing", description: null, url: null },
  { checkRunId: 2, name: "lint", workflow: "CI", outcome: "skipped", description: null, url: null },
  { checkRunId: 3, name: "test", workflow: "CI", outcome: "failing", description: "2 tests failed", url: "https://github.com/o/r/runs/3" },
  { checkRunId: null, name: "deploy/preview", workflow: null, outcome: "pending", description: "Deploying", url: null },
];

/** A GitHub that answers every read the pull request view makes, with `over` taking precedence. */
const github =
  (over: (cmd: string, args: Record<string, unknown>) => unknown = () => undefined, readiness: Partial<PullRequestReadiness> = {}) =>
  (cmd: string, args: Record<string, unknown>) => {
    const answer = over(cmd, args);
    if (answer !== undefined) return answer;
    switch (cmd) {
      case "get_github_pr_readiness":
        return pr(readiness);
      case "get_github_pr_checks":
        return checks;
      case "get_github_check_log":
        return { text: "error: 2 tests failed", truncated: false };
      case "get_github_pr_timeline":
        return { viewer: "me", items: [], truncated: false };
      case "get_github_pr_files":
        return [];
      case "get_github_pr_commits":
        return [];
      default:
        return null;
    }
  };

test("the header shows the title, state pill, base and head branch chips, and diffstat", async () => {
  const { container, calls } = await render(github());
  assert.deepEqual(calls[0], ["get_github_pr_readiness", { repoPath: "E:/alpha", repo: "o/r", number: 12 }]);
  const header = container.querySelector('[data-pr-header]') as HTMLElement;
  assert.ok(header, "pull request header");
  assert.match(header.querySelector("h2")?.textContent ?? "", /Add the thing\s*#12/);
  assert.equal(header.querySelector("[data-state-pill]")?.textContent, "Open");
  assert.deepEqual(
    [...header.querySelectorAll("[data-branch-chip]")].map((c) => [c.getAttribute("title"), c.textContent]),
    [["Base branch", "master"], ["Head branch", "ticket-5"]],
  );
  assert.equal(header.querySelector("[data-diffstat]")?.getAttribute("aria-label"), "120 lines added, 30 deleted, in 3 files");
});

test("the readiness card shows the headline, its reason, and the four cells with counts and bars", async () => {
  const { container } = await render(github());
  const card = container.querySelector('[aria-label="Readiness"]') as HTMLElement;
  assert.equal(card.querySelector("h3")?.textContent, "Ready to merge");
  assert.match(card.textContent ?? "", /All 4 checks passed\./);
  const cells = [...card.querySelectorAll<HTMLElement>("[data-cell]")];
  assert.deepEqual(cells.map((c) => [c.dataset.cell, c.querySelector("[data-count]")?.textContent]), [
    ["checks", "4"],
    ["comments", "2"],
    ["files", "3"],
    ["commits", "3"],
  ]);
  const comments = cells[1].querySelectorAll("[data-segment]");
  assert.deepEqual([...comments].map((s) => s.getAttribute("title")), ["1 unresolved", "1 other"]);
});

test("a ready readiness card glows green; a card that is not ready does not glow", async () => {
  installShellLook("cyber");
  const ready = await render(github());
  const readyCard = getComputedStyle(ready.container.querySelector('[aria-label="Readiness"]') as HTMLElement);
  assert.equal(readyCard.borderColor, "rgba(63, 185, 80, 0.6)", "Quay's ready green, #3fb950, at 60%");
  assert.equal(readyCard.boxShadow, "0 0 12px rgba(63, 185, 80, 0.3)");
  unmount();
  const failing = await render(github(undefined, { mergeStateStatus: "BLOCKED", checks: { failing: 1, pending: 0, skipped: 0, passing: 3 } }));
  assert.equal(getComputedStyle(failing.container.querySelector('[aria-label="Readiness"]') as HTMLElement).boxShadow, "");
});

test("merge is a split button on squash by default, whose menu picks merge commit, squash or rebase", async () => {
  const { container } = await render(github());
  assert.ok(byName(container, "button", "Squash and merge"));
  const toggle = byName(container, "button", "Choose a merge method") as HTMLElement;
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  await click(toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  const options = [...container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  assert.deepEqual(options.map((o) => [o.textContent, o.getAttribute("aria-checked")]), [
    ["Create a merge commit", "false"],
    ["Squash and merge", "true"],
    ["Rebase and merge", "false"],
  ]);
  await click(options[2]);
  assert.equal(container.querySelector('[role="menu"]') === null, true);
  assert.ok(byName(container, "button", "Rebase and merge"));
});

test("the confirm step shows the commit message and Delete branch after merge, ticked, then merges with them", async () => {
  let state: PullRequestState = "OPEN";
  const { container, calls } = await render(
    github((cmd) => {
      if (cmd === "merge_github_pr") {
        state = "MERGED";
        return { branchDeleted: true, branchError: null };
      }
      return cmd === "get_github_pr_readiness" ? pr({ state, headBranchExists: state === "OPEN" }) : undefined;
    }),
  );
  await click(byName(container, "button", "Squash and merge"));
  const title = container.querySelector<HTMLInputElement>('input[aria-label="Commit title"]');
  const message = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Commit message"]');
  assert.equal(title?.value, "Add the thing (#12)");
  assert.equal(message?.value, "Closes #5");
  const del = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
    (box) => box.closest("label")?.textContent?.trim() === "Delete branch after merge",
  );
  assert.equal(del?.checked, true);
  await click(byName(container, "button", "Confirm squash and merge"));
  const merge = calls.find(([cmd]) => cmd === "merge_github_pr");
  assert.deepEqual(merge?.[1], {
    repoPath: "E:/alpha",
    repo: "o/r",
    number: 12,
    method: "squash",
    commitTitle: "Add the thing (#12)",
    commitMessage: "Closes #5",
    headSha: SHA,
    headBranch: "ticket-5",
    deleteBranch: true,
  });
  const card = container.querySelector('[aria-label="Readiness"]') as HTMLElement;
  assert.equal(card.querySelector("h3")?.textContent, "Merged");
  assert.ok(byName(container, "button", "Restore branch"));
});

test("a failed merge says why, and the merge control stays", async () => {
  const { container } = await render(
    github((cmd) => {
      if (cmd === "merge_github_pr") throw "GitHub did not finish the merge within 58 s.";
    }),
  );
  await click(byName(container, "button", "Squash and merge"));
  await click(byName(container, "button", "Confirm squash and merge"));
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /Merge failed: GitHub did not finish the merge within 58 s\./);
  assert.ok(byName(container, "button", "Squash and merge"));
  assert.ok(byName(container, "button", "Confirm squash and merge"), "the confirm step stays open to try again");
});

test("a closed pull request offers Delete branch and Reopen, and each acts on GitHub", async () => {
  let state: PullRequestState = "CLOSED";
  let branch = true;
  const { container, calls } = await render((cmd) => {
    if (cmd === "reopen_github_pr") state = "OPEN";
    if (cmd === "delete_github_branch") branch = false;
    return cmd === "get_github_pr_readiness" ? pr({ state, headBranchExists: branch }) : null;
  });
  assert.equal(container.querySelector('[aria-label="Readiness"] h3')?.textContent, "Closed without merging");
  await click(byName(container, "button", "Delete branch"));
  assert.deepEqual(calls.find(([cmd]) => cmd === "delete_github_branch")?.[1], { repoPath: "E:/alpha", repo: "o/r", branch: "ticket-5" });
  await click(byName(container, "button", "Restore branch"));
  assert.deepEqual(calls.find(([cmd]) => cmd === "restore_github_branch")?.[1], {
    repoPath: "E:/alpha",
    repo: "o/r",
    branch: "ticket-5",
    sha: SHA,
  });
  await click(byName(container, "button", "Reopen"));
  assert.deepEqual(calls.find(([cmd]) => cmd === "reopen_github_pr")?.[1], { repoPath: "E:/alpha", repo: "o/r", number: 12 });
  assert.ok(byName(container, "button", "Squash and merge"));
});

test("a disabled merge stays visible but cannot be pressed", async () => {
  const { container } = await render(
    github(undefined, { mergeStateStatus: "BLOCKED", checks: { failing: 1, pending: 0, skipped: 0, passing: 3 } }),
  );
  assert.equal(container.querySelector('[aria-label="Readiness"] h3')?.textContent, "1 check failing");
  assert.equal((byName(container, "button", "Squash and merge") as HTMLButtonElement).disabled, true);
});

test("clicking a cell opens its detail under the card, clicking it again closes it, and with none open the description shows", async () => {
  const { container } = await render(github(undefined, { comments: { total: 2, unresolved: 0 } }));
  const button = cellButton(container, "checks");
  assert.equal(button?.getAttribute("aria-expanded"), "false");
  assert.equal(detail(container) === null, true);
  assert.ok(description(container), "the description shows with no cell open");
  await click(button);
  assert.equal(button?.getAttribute("aria-expanded"), "true");
  assert.equal(detail(container)?.getAttribute("aria-label"), "Checks");
  assert.equal(detail(container)?.id, button?.getAttribute("aria-controls"));
  assert.equal(description(container) === null, true, "an open cell takes the description's place");
  await click(cellButton(container, "commits"));
  assert.equal(detail(container)?.getAttribute("aria-label"), "Commits");
  assert.equal(button?.getAttribute("aria-expanded"), "false");
  await click(cellButton(container, "commits"));
  assert.equal(detail(container) === null, true);
  assert.ok(description(container));
});

test("on arrival the view opens Checks for a failing check, else Comments on the unresolved threads, else nothing", async () => {
  const failing = await render(github(undefined, { checks: { failing: 1, pending: 1, skipped: 1, passing: 1 } }));
  assert.equal(detail(failing.container)?.getAttribute("aria-label"), "Checks");
  assert.equal(cellButton(failing.container, "checks")?.getAttribute("aria-expanded"), "true");
  unmount();

  const unresolved = await render(github(undefined, { comments: { total: 3, unresolved: 1 } }));
  assert.equal(detail(unresolved.container)?.getAttribute("aria-label"), "Comments");
  const picked = unresolved.container.querySelector<HTMLInputElement>('[data-cell-detail] input[type="radio"]:checked');
  assert.equal(picked?.closest("label")?.textContent, "Unresolved");
  unmount();

  const clean = await render(github(undefined, { comments: { total: 3, unresolved: 0 } }));
  assert.equal(detail(clean.container) === null, true);
  assert.ok(description(clean.container));
});

test("Checks are grouped failing, pending, skipped and successful, with a failing check's log open", async () => {
  const { container, calls } = await render(github(undefined, { checks: { failing: 1, pending: 1, skipped: 1, passing: 1 } }));
  const groups = [...container.querySelectorAll<HTMLElement>("[data-check-group]")];
  assert.deepEqual(
    groups.map((g) => [g.querySelector("h4")?.textContent, [...g.querySelectorAll<HTMLElement>("[data-check]")].map((c) => c.dataset.check)]),
    [
      ["Failing 1", ["test"]],
      ["Pending 1", ["deploy/preview"]],
      ["Skipped 1", ["lint"]],
      ["Successful 1", ["build"]],
    ],
  );
  assert.deepEqual(calls.find(([cmd]) => cmd === "get_github_check_log")?.[1], { repoPath: "E:/alpha", repo: "o/r", checkRunId: 3 });
  const failing = container.querySelector<HTMLElement>('[data-check="test"]') as HTMLElement;
  assert.equal(failing.querySelector("[data-check-log] pre")?.textContent, "error: 2 tests failed");
  const toggle = byName(failing, "button", "Hide log");
  assert.equal(toggle?.getAttribute("aria-expanded"), "true");
  await click(toggle);
  assert.equal(container.querySelectorAll("[data-check-log]").length, 0, "only failing checks have a log, and it closes");
  assert.ok(byName(failing, "button", "Show log"));
});

const timeline: PullRequestTimeline = {
  viewer: "me",
  truncated: false,
  items: [
    { id: "C1", kind: "comment", author: "ann", createdAt: "2026-11-01T10:00:00Z", body: "First", url: null, reviewState: null, path: null, resolved: null, replies: [] },
    { id: "R1", kind: "review", author: "bob", createdAt: "2026-11-02T10:00:00Z", body: "", url: null, reviewState: "CHANGES_REQUESTED", path: null, resolved: null, replies: [] },
    {
      id: "T1",
      kind: "thread",
      author: "bob",
      createdAt: "2026-11-02T10:30:00Z",
      body: "Why?",
      url: null,
      reviewState: null,
      path: "src/a.ts",
      resolved: false,
      replies: [{ id: "TC2", author: "me", createdAt: "2026-11-02T12:00:00Z", body: "Because" }],
    },
    { id: "T2", kind: "thread", author: "ann", createdAt: "2026-11-03T09:00:00Z", body: "Nit", url: null, reviewState: null, path: "src/b.ts", resolved: true, replies: [] },
    { id: "C2", kind: "comment", author: "me", createdAt: "2026-11-04T10:00:00Z", body: "Done", url: null, reviewState: null, path: null, resolved: null, replies: [] },
  ],
};

const shownItems = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-timeline-item]")].map((item) => item.dataset.timelineItem);
const radio = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((r) => r.closest("label")?.textContent === label);
const checkbox = (container: HTMLElement, label: string) =>
  [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((r) => r.closest("label")?.textContent?.trim() === label);

test("Comments shows the whole timeline, filtered All, Unresolved or Mine, oldest first unless Newest first", async () => {
  const { container } = await render(
    github((cmd) => (cmd === "get_github_pr_timeline" ? timeline : undefined), { comments: { total: 5, unresolved: 0 } }),
  );
  await click(cellButton(container, "comments"));
  assert.equal(radio(container, "All")?.checked, true);
  assert.deepEqual(shownItems(container), ["C1", "R1", "T1", "T2", "C2"]);
  await click(radio(container, "Unresolved"));
  assert.deepEqual(shownItems(container), ["T1"]);
  await click(radio(container, "Mine"));
  assert.deepEqual(shownItems(container), ["T1", "C2"], "a thread the viewer replied in is theirs too");
  await click(checkbox(container, "Newest first"));
  assert.deepEqual(shownItems(container), ["C2", "T1"]);
  await click(radio(container, "All"));
  assert.deepEqual(shownItems(container), ["C2", "T2", "T1", "R1", "C1"]);
  const thread = container.querySelector<HTMLElement>('[data-timeline-item="T1"]') as HTMLElement;
  assert.match(thread.textContent ?? "", /src\/a\.ts/);
  assert.equal(thread.querySelector("[data-resolved]")?.textContent, "Unresolved");
  assert.match(thread.textContent ?? "", /Because/);
});

test("each Comments filter says so when it keeps nothing", async () => {
  const onlyOthers: PullRequestTimeline = { ...timeline, items: timeline.items.filter((item) => item.id === "C1") };
  const { container } = await render(
    github((cmd) => (cmd === "get_github_pr_timeline" ? onlyOthers : undefined), { comments: { total: 1, unresolved: 0 } }),
  );
  await click(cellButton(container, "comments"));
  const empty = () => detail(container)?.querySelector("ol")?.previousElementSibling?.textContent;
  await click(radio(container, "Unresolved"));
  assert.equal(empty(), "No unresolved comments.");
  await click(radio(container, "Mine"));
  assert.equal(empty(), "No comments of yours.");
});

/** Types `text` into a React-controlled field. */
const type = (field: HTMLTextAreaElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("the comment box sits above the items, with Close pull request beside Comment, and posting a comment works", async () => {
  let posted: string[] = [];
  const { container, calls } = await render(
    github(
      (cmd, args) => {
        if (cmd === "comment_on_github_pr") {
          posted = [...posted, args.body as string];
          return null;
        }
        if (cmd === "get_github_pr_timeline") {
          const extra = posted.map((body, i) => ({ ...timeline.items[0], id: `N${i}`, author: "me", body, createdAt: "2026-11-05T10:00:00Z" }));
          return { ...timeline, items: [...timeline.items, ...extra] };
        }
        return undefined;
      },
      { comments: { total: 5, unresolved: 0 } },
    ),
  );
  await click(cellButton(container, "comments"));
  const section = detail(container) as HTMLElement;
  const form = section.querySelector('form[aria-label="Add a comment"]') as HTMLFormElement;
  const firstItem = section.querySelector("[data-timeline-item]") as HTMLElement;
  assert.ok(form.compareDocumentPosition(firstItem) & Node.DOCUMENT_POSITION_FOLLOWING, "the box comes before the items");
  assert.deepEqual([...form.querySelectorAll("button")].map((b) => b.textContent), ["Close pull request", "Comment"]);
  const comment = byName(form, "button", "Comment") as HTMLButtonElement;
  assert.equal(comment.disabled, true, "an empty comment cannot be posted");
  const box = form.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]') as HTMLTextAreaElement;
  type(box, "Looks good");
  assert.deepEqual([...form.querySelectorAll("button")].map((b) => b.textContent), ["Close pull request", "Comment"], "typing does not relabel Close");
  await click(comment);
  assert.deepEqual(calls.find(([cmd]) => cmd === "comment_on_github_pr")?.[1], { repoPath: "E:/alpha", repo: "o/r", number: 12, body: "Looks good" });
  assert.equal(box.value, "", "the box empties once the comment is posted");
  assert.ok(shownItems(container).includes("N0"), "the timeline is read again and shows the new comment");
  assert.ok(calls.filter(([cmd]) => cmd === "get_github_pr_readiness").length >= 2, "the card's counts are read again");
});

test("a comment GitHub refuses says why and keeps what was typed", async () => {
  const { container } = await render(
    github((cmd) => {
      if (cmd === "comment_on_github_pr") throw "HTTP 403: Resource not accessible";
    }, { comments: { total: 0, unresolved: 0 } }),
  );
  await click(cellButton(container, "comments"));
  const box = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]') as HTMLTextAreaElement;
  type(box, "Looks good");
  await click(byName(container, "button", "Comment"));
  assert.match(detail(container)?.querySelector('[role="alert"]')?.textContent ?? "", /Comment failed: HTTP 403/);
  assert.equal(box.value, "Looks good");
});

test("Close pull request closes it, and a closed pull request offers no close", async () => {
  let state: PullRequestState = "OPEN";
  const { container, calls } = await render(
    github((cmd) => {
      if (cmd === "close_github_pr") state = "CLOSED";
      return cmd === "get_github_pr_readiness" ? pr({ state, comments: { total: 0, unresolved: 0 } }) : undefined;
    }),
  );
  await click(cellButton(container, "comments"));
  await click(byName(container, "button", "Close pull request"));
  assert.deepEqual(calls.find(([cmd]) => cmd === "close_github_pr")?.[1], { repoPath: "E:/alpha", repo: "o/r", number: 12 });
  assert.equal(calls.some(([cmd]) => cmd === "comment_on_github_pr"), false, "an empty box posts no comment");
  assert.equal(container.querySelector('[aria-label="Readiness"] h3')?.textContent, "Closed without merging");
  assert.equal(byName(container, "button", "Close pull request") === undefined, true);
});

test("Close pull request with text in the box closes it without posting the text", async () => {
  const { container, calls } = await render(github(undefined, { comments: { total: 0, unresolved: 0 } }));
  await click(cellButton(container, "comments"));
  const box = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]') as HTMLTextAreaElement;
  type(box, "Not posted");
  await click(byName(container, "button", "Close pull request"));
  assert.ok(calls.some(([cmd]) => cmd === "close_github_pr"));
  assert.equal(calls.some(([cmd]) => cmd === "comment_on_github_pr"), false);
});

const files: PullRequestFile[] = [
  { path: "src/a.ts", previousPath: null, status: "modified", additions: 2, deletions: 1, patch: "@@ -1 +1,2 @@\n-old\n+new\n+more" },
  { path: "src/b.ts", previousPath: null, status: "modified", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+b" },
  { path: "img/logo.png", previousPath: null, status: "added", additions: 0, deletions: 0, patch: null },
];

test("Files shows one file at a time, with a picker that marks files with comments, and previous and next", async () => {
  const { container } = await render(
    github((cmd) => (cmd === "get_github_pr_files" ? files : cmd === "get_github_pr_timeline" ? timeline : undefined), {
      comments: { total: 5, unresolved: 0 },
    }),
  );
  await click(cellButton(container, "files"));
  const picker = container.querySelector<HTMLSelectElement>('select[aria-label="File"]') as HTMLSelectElement;
  assert.deepEqual([...picker.options].map((o) => o.textContent), ["💬 src/a.ts (1 comment)", "💬 src/b.ts (1 comment)", "img/logo.png"]);
  const shown = () => [...container.querySelectorAll<HTMLElement>("[data-file]")].map((f) => f.dataset.file);
  assert.deepEqual(shown(), ["src/a.ts"]);
  assert.equal(container.querySelector("[data-file] pre")?.textContent, "@@ -1 +1,2 @@-old+new+more");
  const previous = byName(container, "button", "Previous") as HTMLButtonElement;
  const next = byName(container, "button", "Next") as HTMLButtonElement;
  assert.equal(previous.disabled, true);
  await click(next);
  assert.deepEqual(shown(), ["src/b.ts"]);
  await click(next);
  assert.deepEqual(shown(), ["img/logo.png"]);
  assert.equal(next.disabled, true);
  assert.match(container.querySelector("[data-file]")?.textContent ?? "", /No diff to show/);
  act(() => {
    picker.value = "0";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
  assert.deepEqual(shown(), ["src/a.ts"]);
});

test("Commits lists the pull request's commits", async () => {
  const commits: PullRequestCommit[] = [
    { sha: "abc1234def", headline: "Add the thing", author: "ann", authoredAt: "2026-11-01T10:00:00Z", url: null },
    { sha: "def5678abc", headline: "Fix the thing", author: "bob", authoredAt: "2026-11-02T10:00:00Z", url: null },
  ];
  const { container } = await render(
    github((cmd) => (cmd === "get_github_pr_commits" ? commits : undefined), { comments: { total: 0, unresolved: 0 }, commits: 2 }),
  );
  await click(cellButton(container, "commits"));
  const rows = [...container.querySelectorAll<HTMLElement>("[data-commit]")];
  assert.deepEqual(
    rows.map((r) => [r.querySelector("code")?.textContent, (r.textContent ?? "").includes("the thing"), (r.textContent ?? "").includes(r === rows[0] ? "ann" : "bob")]),
    [
      ["abc1234", true, true],
      ["def5678", true, true],
    ],
  );
});

test("line comments, formal reviews, re-running checks and reviewer edits are not offered", async () => {
  const { container } = await render(
    github((cmd) => (cmd === "get_github_pr_files" ? files : cmd === "get_github_pr_timeline" ? timeline : undefined), {
      checks: { failing: 1, pending: 1, skipped: 1, passing: 1 },
      comments: { total: 5, unresolved: 1 },
    }),
  );
  const offered = new Set<string>();
  for (const cell of ["checks", "comments", "files", "commits"]) {
    if (cellButton(container, cell)?.getAttribute("aria-expanded") !== "true") await click(cellButton(container, cell));
    for (const control of container.querySelectorAll<HTMLElement>("[data-cell-detail] button, [data-cell-detail] textarea")) {
      offered.add((control.getAttribute("aria-label") ?? control.textContent ?? "").trim());
    }
  }
  assert.deepEqual([...offered].sort(), ["Close pull request", "Comment", "Hide log", "Next", "Previous"]);
  assert.equal(container.querySelectorAll("[data-file] textarea, [data-file] button").length, 0, "the diff takes no line comments");
});

// ---- The diff lens (#640) ----

/** A lens control that records what the companion asks of it, with `shown` open. */
const lensControl = (shown: DiffLensTarget | null = null) => {
  const asked: (DiffLensTarget | "close")[] = [];
  return { asked, lens: { shown, openDiff: (target: DiffLensTarget) => void asked.push(target), close: () => void asked.push("close") } };
};
const lensOn = (file: string | null): DiffLensTarget => ({ terminalId: "a", repoPath: "E:/alpha", repo: "o/r", number: 12, file });

test("the companion header's Diff lens button opens the lens on the terminal's pull request", async () => {
  const { asked, lens } = lensControl();
  const { container } = await render(github(), { lens });
  const toggle = byName(container, "button", "Diff lens");
  assert.equal(toggle?.getAttribute("aria-pressed"), "false");
  await click(toggle);
  assert.deepEqual(asked, [lensOn(null)]);
});

test("with the lens open, the header button shows pressed and closes it", async () => {
  const { asked, lens } = lensControl(lensOn(null));
  const { container } = await render(github(), { lens });
  const toggle = byName(container, "button", "Diff lens");
  assert.equal(toggle?.getAttribute("aria-pressed"), "true");
  await click(toggle);
  assert.deepEqual(asked, ["close"]);
});

test("the Files detail opens the lens on the file it shows", async () => {
  const { asked, lens } = lensControl();
  const { container } = await render(
    github((cmd) => (cmd === "get_github_pr_files" ? files : cmd === "get_github_pr_timeline" ? timeline : undefined), {
      comments: { total: 5, unresolved: 0 },
    }),
    { lens },
  );
  await click(cellButton(container, "files"));
  await click(byName(container, "button", "Next"));
  await click(byName(container, "button", "Open in the diff lens"));
  assert.deepEqual(asked, [lensOn("src/b.ts")]);
});

test("a click on a readiness cell closes the open lens", async () => {
  const { asked, lens } = lensControl(lensOn(null));
  const { container } = await render(github(undefined, { comments: { total: 0, unresolved: 0 } }), { lens });
  await click(cellButton(container, "commits"));
  assert.deepEqual(asked, ["close"]);
  assert.equal(cellButton(container, "commits")?.getAttribute("aria-expanded"), "true", "the cell still opens its detail");
});

test("with no lens open, a click on a readiness cell asks nothing of the lens", async () => {
  const { asked, lens } = lensControl();
  const { container } = await render(github(undefined, { comments: { total: 0, unresolved: 0 } }), { lens });
  await click(cellButton(container, "commits"));
  assert.deepEqual(asked, []);
});

test("closing the lens with a click on a readiness cell returns keyboard focus to the selected terminal", async () => {
  const { useDiffLens } = await import("./useDiffLens.ts");
  // A stand-in for terminal a's pane: a textarea that takes focus when the pane is asked to.
  const pane = document.createElement("textarea");
  document.body.append(pane);
  const focusPane = (e: Event) => {
    if ((e as CustomEvent<{ terminalId?: string }>).detail?.terminalId === "a") pane.focus();
  };
  window.addEventListener("quay:focus-terminal", focusPane);
  let shown: DiffLensTarget | null = null;
  let opened = false;
  try {
    // The companion's real lens control, opened on the pull request before the companion renders.
    type CompanionProps = Parameters<typeof Companion>[0];
    const Host = (props: CompanionProps) => {
      const lens = useDiffLens("a");
      shown = lens.shown;
      if (!lens.shown && !opened) {
        opened = true;
        lens.openDiff(lensOn(null));
      }
      return createElement(Companion, { ...props, lens });
    };
    fakeInvoke(async (cmd, args) => github(undefined, { comments: { total: 0, unresolved: 0 } })(cmd, args));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        createElement(Host, {
          selectedTerminal: { ...terminalInfo("a", "E:/alpha"), link },
          projects: [{ path: "E:/alpha", name: "Alpha", terminal_ids: [] }],
          projectWorktrees: {},
          views: COMPANION_VIEWS,
          prefs: companionPrefs(memoryStorage()),
        }),
      ),
    );
    mounted = { root, container };
    await settle();
    assert.deepEqual(shown, lensOn(null), "the lens is open");
    cellButton(container, "commits")?.focus();
    assert.ok(document.activeElement !== pane, "focus starts in the companion");
    await click(cellButton(container, "commits"));
    assert.equal(shown, null, "the cell click closed the lens");
    assert.ok(document.activeElement === pane, "focus is back on the terminal");
  } finally {
    window.removeEventListener("quay:focus-terminal", focusPane);
    pane.remove();
  }
});

// ---- The pie over the companion's pull request, and the Merge undo window (#650) ----

/** A show request for terminal a's pull request carrying `ask`, as a pie stroke sends it. */
const ask = (pullRequest: Record<string, unknown>, seq = 1) => ({ showRequest: { terminalId: "a", view: "pull-request", pullRequest, seq } });

test("the pull request view is the pie's companion pull request target", async () => {
  const { piePlaceAt } = await import("../pie/pieTriggers.ts");
  const { container } = await render(github());
  const title = container.querySelector("[data-pr-header] h2");
  assert.ok(title);
  assert.deepEqual(piePlaceAt(title).target, { surface: "companion-pr" });
  const header = container.querySelector('[role="radiogroup"][aria-label="Companion view"]');
  assert.ok(header);
  assert.deepEqual(piePlaceAt(header).target, { surface: "companion" });
});

test("NW's ask opens Checks, even where the view arrived on Comments", async () => {
  const { container } = await render(github(), ask({ kind: "checks" }));
  assert.equal(cellButton(container, "checks")?.getAttribute("aria-expanded"), "true");
  assert.equal(detail(container)?.getAttribute("aria-label"), "Checks");
});

test("SW's ask opens Comments and puts focus in the comment box", async () => {
  const { container } = await render(github(undefined, { comments: { total: 0, unresolved: 0 } }), ask({ kind: "comment" }));
  assert.equal(cellButton(container, "comments")?.getAttribute("aria-expanded"), "true");
  const box = container.querySelector('textarea[aria-label="Comment"]');
  assert.ok(box, "comment box");
  assert.ok(document.activeElement === box, "focus is in the comment box");
});

test("a Merge stroke with the window Off opens the confirm step on the stroke's method", async () => {
  const { container } = await render(github(), ask({ kind: "confirm-merge", method: "rebase" }));
  const form = container.querySelector('form[aria-label="Confirm merge"]');
  assert.ok(form, "confirm step");
  assert.ok(byName(container, "button", "Confirm rebase and merge"));
});

test("an ask is taken once: the view switched away and back does not repeat it", async () => {
  const activity = { events: [], messages: [], waiting: [], answer: async () => {} };
  const { container } = await render(github(undefined, { comments: { total: 0, unresolved: 0 } }), { ...ask({ kind: "checks" }), activity });
  await click(cellButton(container, "checks"));
  assert.equal(detail(container) === null, true, "closed by hand");
  await click(byName(container, "radio", "Activity"));
  await click(byName(container, "radio", "Pull request"));
  assert.equal(detail(container) === null, true, "the ask did not open Checks again");
});

test("the companion shows the Merge undo toast it is handed", async () => {
  const toast = createElement("div", { role: "status" }, "Squash and merge #12 in 5 s");
  const { container } = await render(github(), { toast });
  assert.match(container.querySelector('[role="status"]')?.textContent ?? "", /Squash and merge #12 in 5 s/);
});

test("after the undo window's merge, the merged ask and the bump with it read the pull request once, not twice (#1239)", async () => {
  const { calls, rerender } = await render(github(undefined, { comments: { total: 0, unresolved: 0 } }), { github: { changeSeq: 0, onActed: noop, onOperatorRefresh: noop } });
  await rerender({ ...ask({ kind: "merged" }), github: { changeSeq: 1, onActed: noop, onOperatorRefresh: noop } });
  assert.equal(count(calls, "get_github_pr_readiness"), 2, "read on arrival, then again for the bump");
});

// ---- Following the shared poll (#1239) ----

/** How many times `cmd` was called. */
const count = (calls: [string, Record<string, unknown>][], cmd: string) => calls.filter(([c]) => c === cmd).length;
const noop = () => {};

test("a GitHub change reloads readiness and the open cell in place, keeping a typed comment (#1239)", async () => {
  let readiness = pr({ title: "Before", comments: { total: 1, unresolved: 1 } });
  const { container, calls, rerender } = await render(github((cmd) => (cmd === "get_github_pr_readiness" ? readiness : undefined)), {
    github: { changeSeq: 4, onActed: noop, onOperatorRefresh: noop },
  });
  assert.equal(detail(container)?.getAttribute("aria-label"), "Comments");
  const box = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');
  assert.ok(box);
  type(box, "Half typed");
  box.focus();

  readiness = pr({ title: "After", reviewDecision: "APPROVED", checks: { failing: 1, pending: 0, skipped: 0, passing: 3 } });
  await rerender({ github: { changeSeq: 5, onActed: noop, onOperatorRefresh: noop } });
  assert.match(container.querySelector("[data-pr-header] h2")?.textContent ?? "", /After/);
  assert.equal(count(calls, "get_github_pr_readiness"), 2);
  assert.equal(count(calls, "get_github_pr_timeline"), 2);
  assert.equal(detail(container)?.getAttribute("aria-label"), "Comments", "a new failing check does not move the operator");
  assert.ok(container.querySelector('textarea[aria-label="Comment"]') === box, "the box was not remounted");
  assert.equal(box.value, "Half typed");
  assert.ok(document.activeElement === box);
});

test("a GitHub change reloads whichever cell is open: Checks, Files with its threads, or Commits (#1239)", async () => {
  const { container, calls, rerender } = await render(github(undefined, { comments: { total: 0, unresolved: 0 } }), {
    github: { changeSeq: 0, onActed: noop, onOperatorRefresh: noop },
  });
  let changeSeq = 0;
  for (const [cell, cmds] of [
    ["checks", ["get_github_pr_checks"]],
    ["files", ["get_github_pr_files", "get_github_pr_timeline"]],
    ["commits", ["get_github_pr_commits"]],
  ] as const) {
    await click(cellButton(container, cell));
    const before = cmds.map((cmd) => count(calls, cmd));
    await rerender({ github: { changeSeq: (changeSeq += 1), onActed: noop, onOperatorRefresh: noop } });
    assert.deepEqual(cmds.map((cmd) => count(calls, cmd)), before.map((n) => n + 1), cell);
    assert.equal(cellButton(container, cell)?.getAttribute("aria-expanded"), "true");
  }
});

test("a GitHub change keeps the merge's confirm step and what was typed in it (#1239)", async () => {
  const { container, rerender } = await render(github(), { github: { changeSeq: 0, onActed: noop, onOperatorRefresh: noop } });
  await click(byName(container, "button", "Squash and merge"));
  const message = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Commit message"]');
  assert.ok(message);
  type(message, "My own words");
  await rerender({ github: { changeSeq: 1, onActed: noop, onOperatorRefresh: noop } });
  assert.equal(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Commit message"]')?.value, "My own words");
});

test("an older read that answers after a newer one never replaces it (#1239)", async () => {
  const held: ((value: unknown) => void)[] = [];
  const { container, rerender } = await render(
    github((cmd) => (cmd === "get_github_pr_readiness" ? new Promise((resolve) => held.push(resolve)) : undefined)),
    { github: { changeSeq: 0, onActed: noop, onOperatorRefresh: noop } },
  );
  await act(async () => held[0](pr({ title: "First" })));
  await rerender({ github: { changeSeq: 1, onActed: noop, onOperatorRefresh: noop } });
  await rerender({ github: { changeSeq: 2, onActed: noop, onOperatorRefresh: noop } });
  await act(async () => held[2](pr({ title: "Newest" })));
  await act(async () => held[1](pr({ title: "Older" })));
  await settle();
  assert.match(container.querySelector("[data-pr-header] h2")?.textContent ?? "", /Newest/);
});

/** The companion following a poll, with what it reported in `acted`; `bump` is the app's answer to a report. */
async function renderFollowing(answer: (cmd: string, args: Record<string, unknown>) => unknown) {
  const acted: unknown[] = [];
  const onActed = (at: unknown) => acted.push(at);
  const view = await render(answer, { github: { changeSeq: 0, onActed, onOperatorRefresh: noop } });
  return { ...view, acted, bump: () => view.rerender({ github: { changeSeq: 1, onActed, onOperatorRefresh: noop } }) };
}

test("each of Quay's own pull request actions reports itself, and the view reloads once for it (#1239)", async () => {
  const at = { repoPath: "E:/alpha", repo: "o/r", number: 12 };
  const quiet = { comments: { total: 0, unresolved: 0 } };
  const cases: [string, Partial<PullRequestReadiness>, (container: HTMLElement) => Promise<void>][] = [
    [
      "merge",
      quiet,
      async (c) => {
        await click(byName(c, "button", "Squash and merge"));
        await click(byName(c, "button", "Confirm squash and merge"));
      },
    ],
    ["reopen", { ...quiet, state: "CLOSED" }, (c) => click(byName(c, "button", "Reopen"))],
    ["delete branch", { ...quiet, state: "MERGED" }, (c) => click(byName(c, "button", "Delete branch"))],
    ["restore branch", { ...quiet, state: "MERGED", headBranchExists: false }, (c) => click(byName(c, "button", "Restore branch"))],
    [
      "comment",
      quiet,
      async (c) => {
        await click(cellButton(c, "comments"));
        type(c.querySelector('textarea[aria-label="Comment"]') as HTMLTextAreaElement, "Looks good");
        await click(byName(detail(c)!, "button", "Comment"));
      },
    ],
    [
      "close",
      quiet,
      async (c) => {
        await click(cellButton(c, "comments"));
        await click(byName(c, "button", "Close pull request"));
      },
    ],
  ];
  for (const [name, readiness, run] of cases) {
    const { container, calls, acted, bump } = await renderFollowing(
      github((cmd) => (cmd === "merge_github_pr" ? { branchDeleted: true, branchError: null } : undefined), readiness),
    );
    await run(container);
    assert.deepEqual(acted, [at], name);
    await bump();
    assert.equal(count(calls, "get_github_pr_readiness"), 2, `${name}: one read on arrival, one for the action`);
    if (name === "comment") assert.equal(count(calls, "get_github_pr_timeline"), 2, "the timeline is read again once");
    unmount();
  }
});

test("the confirm step merges the head it was opened on, and asks before it takes in commits pushed since (#1239)", async () => {
  const pushed = "f".repeat(40);
  let readiness = pr();
  const { container, calls, bump } = await renderFollowing(
    github((cmd) => {
      if (cmd === "get_github_pr_readiness") return readiness;
      return cmd === "merge_github_pr" ? { branchDeleted: true, branchError: null } : undefined;
    }),
  );
  await click(byName(container, "button", "Squash and merge"));
  type(container.querySelector('textarea[aria-label="Commit message"]') as HTMLTextAreaElement, "My own words");
  assert.equal(byName(container, "button", "Include the new commits") === undefined, true);

  readiness = pr({ headRefOid: pushed });
  await bump();
  const confirm = byName(container, "button", "Confirm squash and merge") as HTMLButtonElement;
  assert.equal(confirm.disabled, true, "commits nobody looked at are not merged");
  assert.match(container.querySelector('form[aria-label="Confirm merge"] [role="alert"]')?.textContent ?? "", /New commits were pushed/);
  await click(byName(container, "button", "Include the new commits"));
  await click(confirm);
  const sent = calls.find(([cmd]) => cmd === "merge_github_pr")?.[1];
  assert.equal(sent?.headSha, pushed);
  assert.equal(sent?.commitMessage, "My own words");
});

test("a GitHub change that adds a file before the open one keeps the open file (#1239)", async () => {
  let list = files;
  const { container, bump } = await renderFollowing(
    github((cmd) => (cmd === "get_github_pr_files" ? list : undefined), { comments: { total: 0, unresolved: 0 } }),
  );
  await click(cellButton(container, "files"));
  const shown = () => [...container.querySelectorAll<HTMLElement>("[data-file]")].map((f) => f.dataset.file);
  assert.deepEqual(shown(), ["src/a.ts"]);
  list = [{ ...files[0], path: "a-new.ts" }, ...files];
  await bump();
  assert.deepEqual(shown(), ["src/a.ts"], "the first file too, though the operator never picked it");
  assert.equal(container.querySelector<HTMLSelectElement>('select[aria-label="File"]')?.value, "1");
  await click(byName(container, "button", "Previous"));
  assert.deepEqual(shown(), ["a-new.ts"]);
});

test("a comment GitHub refuses reports no action, and the view still reads the pull request again (#1239)", async () => {
  const { container, calls, acted } = await renderFollowing(
    github((cmd) => (cmd === "comment_on_github_pr" ? Promise.reject(new Error("no")) : undefined), { comments: { total: 0, unresolved: 0 } }),
  );
  await click(cellButton(container, "comments"));
  type(container.querySelector('textarea[aria-label="Comment"]') as HTMLTextAreaElement, "Looks good");
  await click(byName(detail(container)!, "button", "Comment"));
  assert.deepEqual(acted, []);
  assert.equal(count(calls, "get_github_pr_readiness"), 2);
  assert.equal(count(calls, "get_github_pr_timeline"), 2);
});

test("a merge GitHub refuses reports no action (#1239)", async () => {
  const { container, acted } = await renderFollowing(github((cmd) => (cmd === "merge_github_pr" ? Promise.reject(new Error("no")) : undefined)));
  await click(byName(container, "button", "Squash and merge"));
  await click(byName(container, "button", "Confirm squash and merge"));
  assert.deepEqual(acted, []);
});

test("the refresh button reloads the pull request and open cell detail without losing a typed comment", async () => {
  let title = "Initial title";
  let commentBody = "First comment";
  let resolveNext: ((v: unknown) => void) | null = null;
  const { container, calls } = await render((cmd) => {
    if (cmd === "get_github_pr_readiness") {
      if (title === "Hold") return new Promise((r) => { resolveNext = r; });
      return pr({ title, comments: { total: 1, unresolved: 1 } });
    }
    if (cmd === "get_github_pr_timeline") {
      return {
        viewer: "me",
        truncated: false,
        items: [{ kind: "comment", id: "c1", author: "rev", body: commentBody, createdAt: "2026-11-01T00:00:00Z", url: null, reviewState: null, path: null, resolved: null, replies: [] }],
      } satisfies PullRequestTimeline;
    }
    throw new Error(`unexpected ${cmd}`);
  });
  const btn = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh pull request"]');
  assert.ok(btn, "refresh button");
  assert.equal(btn.disabled, false);
  assert.equal(btn.getAttribute("aria-busy"), null);

  // Switch Comments filter to All and type a draft comment before refreshing.
  const allRadio = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((i) => i.parentElement?.textContent?.trim() === "All");
  assert.ok(allRadio);
  act(() => allRadio.click());
  const box = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]');
  assert.ok(box);
  const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")?.set;
  act(() => {
    setValue?.call(box, "Draft reply");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });

  title = "Hold";
  commentBody = "Updated comment";
  act(() => btn.click());
  assert.equal(btn.getAttribute("aria-busy"), "true");
  assert.equal(btn.disabled, false);

  act(() => resolveNext?.(pr({ title: "Updated title", comments: { total: 1, unresolved: 1 } })));
  await settle();
  assert.equal(btn.getAttribute("aria-busy"), null);
  assert.match(container.querySelector("[data-pr-header] h2")?.textContent ?? "", /Updated title/);
  assert.match(container.textContent ?? "", /Updated comment/);
  assert.equal(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment"]')?.value, "Draft reply");
  assert.equal(calls.filter(([cmd]) => cmd === "get_github_pr_readiness").length, 2);
  assert.equal(calls.filter(([cmd]) => cmd === "get_github_pr_timeline").length, 2);
});

test("an initial pull request load error offers Retry, which reloads the view", async () => {
  let fail = true;
  const { container } = await render((cmd) => {
    if (cmd === "get_github_pr_readiness") {
      if (fail) throw new Error("network down");
      return pr({ title: "Recovered PR", comments: { total: 0, unresolved: 0 } });
    }
    throw new Error(`unexpected ${cmd}`);
  });
  assert.match(container.textContent ?? "", /Could not read pull request #12: network down/);
  const retry = byName(container, "button", "Retry");
  assert.ok(retry, "Retry button");
  fail = false;
  await click(retry);
  assert.match(container.querySelector("[data-pr-header] h2")?.textContent ?? "", /Recovered PR/);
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

test("the description, comments and replies are drawn as Markdown", async () => {
  const markdown = "## Summary\n\n- one\n- two\n\nUses `paste.ts`.";
  const items: PullRequestTimeline["items"] = [
    { id: "C1", kind: "comment", author: "ann", createdAt: "2026-11-01T10:00:00Z", body: "**Looks** good", url: null, reviewState: null, path: null, resolved: null, replies: [] },
    {
      id: "T1",
      kind: "thread",
      author: "bob",
      createdAt: "2026-11-02T10:30:00Z",
      body: "Why `x`?",
      url: null,
      reviewState: null,
      path: "src/a.ts",
      resolved: false,
      replies: [{ id: "TC2", author: "me", createdAt: "2026-11-02T12:00:00Z", body: "Because *reasons*" }],
    },
  ];
  const { container } = await render(
    github((cmd) => (cmd === "get_github_pr_timeline" ? { viewer: "me", items, truncated: false } : undefined), { body: markdown, comments: { total: 2, unresolved: 0 } }),
  );
  await until(() => description(container)?.querySelector("li") != null, "the description was never drawn as Markdown");
  const body = description(container)!;
  assert.equal(body.querySelector("h1, h2, h3, h4, h5, h6")?.textContent, "Summary");
  assert.equal(body.querySelector("code")?.textContent, "paste.ts");
  assert.doesNotMatch(body.textContent ?? "", /##|`/);
  await click(cellButton(container, "comments"));
  const item = (id: string) => container.querySelector<HTMLElement>(`[data-timeline-item="${id}"]`);
  await until(() => item("T1")?.querySelector("em") != null, "the comments were never drawn as Markdown");
  assert.equal(item("C1")?.querySelector("strong")?.textContent, "Looks");
  assert.ok([...(item("T1")?.querySelectorAll("code") ?? [])].some((code) => code.textContent === "x"), "the code span in a thread is drawn as code");
  assert.equal(item("T1")?.querySelector("em")?.textContent, "reasons");
});

test("the view's Refresh, and Retry after a failed read, restart a stopped poll; a poll's own reload does not (#1238)", async () => {
  let failing = true;
  let restarts = 0;
  const follow = (changeSeq: number) => ({ github: { changeSeq, onActed: noop, onOperatorRefresh: () => void restarts++ } });
  const answer = github();
  const { container, rerender } = await render((cmd, args) => {
    if (failing && cmd === "get_github_pr_readiness") throw new Error("Bad credentials");
    return answer(cmd, args);
  }, follow(0));
  failing = false;
  await click(byName(container, "button", "Retry"));
  assert.equal(restarts, 1);
  await rerender(follow(1));
  assert.equal(restarts, 1);
  await click(byName(container, "button", "Refresh pull request"));
  assert.equal(restarts, 2);
});
