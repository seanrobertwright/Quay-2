/// <reference types="node" />
// Component tests for the Source control panel (#642): its pull request and issue lists with their
// filters and paging, picking a row for the companion, and the tools it opens. GitHub is reached
// through Tauri's `invoke`, the out-of-process boundary these tests fake.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GithubIssue, GithubPullRequest } from "./types.ts";
import type { GithubPage } from "./paging.ts";
import type { PullRequestListRead } from "./pendingHeads.ts";
import { formatShortClock } from "../../lib/dates.ts";

const { SourceControlPanel, REPO_SETTLE_MS } = await import("./SourceControlPanel.tsx");

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  fakeInvoke((cmd) => Promise.reject(new Error(`no fake for ${cmd}`)));
  if (mounted) {
    const { root, container } = mounted;
    act(() => root.unmount());
    container.remove();
    mounted = null;
  }
});

const pr = (number: number, title: string, over: Partial<GithubPullRequest> = {}): GithubPullRequest => ({
  number,
  title,
  state: "OPEN",
  isDraft: false,
  headRefName: `ticket-${number}`,
  headRefOid: String(number).padStart(40, "0"),
  updatedAt: "2026-12-10T12:00:00Z",
  baseRefName: "master",
  labels: [],
  author: { login: "you" },
  mergeable: "MERGEABLE",
  url: `https://github.com/o/r/pull/${number}`,
  closingIssues: [],
  ...over,
});

const issue = (number: number, title: string, over: Partial<GithubIssue> = {}): GithubIssue => ({
  number,
  title,
  state: "OPEN",
  author: { login: "you" },
  labels: [],
  assignees: [],
  updatedAt: "2026-11-14T10:00:00Z",
  url: `https://github.com/o/r/issues/${number}`,
  blockedBy: [],
  openBlockerCount: 0,
  ...over,
});

const page = <T>(items: T[], endCursor: string | null = null): GithubPage<T> => ({ items, endCursor, hasNextPage: endCursor !== null });

type Answer = (cmd: string, args: Record<string, unknown>) => unknown;

/** A GitHub with the pull requests and issues given, every list on one page, and `over` first. */
const github =
  (prs: GithubPullRequest[], issues: GithubIssue[], over: Answer = () => undefined): Answer =>
  (cmd, args) => {
    const answer = over(cmd, args);
    if (answer !== undefined) return answer;
    if (cmd === "get_github_repo_info") return { owner: "o", name: "r", nwo: "o/r", is_authenticated: true };
    if (cmd === "list_github_prs") return page(prs);
    if (cmd === "list_github_issues") return page(issues);
    return null;
  };

const settle = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });

interface Calls {
  calls: unknown[][];
}

async function render(answer: Answer, props: Record<string, unknown> = {}) {
  const calls: Calls["calls"] = [];
  const invoked: [string, Record<string, unknown>][] = [];
  fakeInvoke(async (cmd, args) => {
    invoked.push([cmd, args]);
    return answer(cmd, args);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  const element = (extra: Record<string, unknown>) =>
    createElement(SourceControlPanel, {
      isOpen: true,
      repoPath: "E:/repo",
      repoName: "repo",
      pickTarget: "agent",
      onPick: (...args: unknown[]) => calls.push(["pick", ...args]),
      onOpenTopos: () => calls.push(["topos"]),
      onOpenDiffs: () => calls.push(["diffs"]),
      onOpenPrePrAudit: () => calls.push(["audit"]),
      ...props,
      ...extra,
    });
  act(() => root.render(element({})));
  await settle();
  return { container, calls, invoked, rerender: (extra: Record<string, unknown>) => act(() => root.render(element(extra))) };
}

const rows = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLButtonElement>('[aria-label="Pull requests"] button[data-row], [aria-label="Issues"] button[data-row]')];
const button = (container: HTMLElement, name: string) => {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name,
  );
  assert.ok(found, `no button ${name}`);
  return found;
};

test("the panel lists the repository's open pull requests, and picking one opens it in the companion", async () => {
  const { container, calls, invoked } = await render(github([pr(12, "Source control panel"), pr(11, "Ticket view")], []));
  assert.deepEqual(
    rows(container).map((r) => r.textContent?.includes("#12") ? "12" : r.textContent?.includes("#11") ? "11" : "?"),
    ["12", "11"],
  );
  const prList = invoked.find(([cmd]) => cmd === "list_github_prs");
  assert.equal(prList?.[1].repoPath, "E:/repo");
  assert.equal(prList?.[1].state, "open");
  act(() => rows(container)[0].click());
  assert.deepEqual(calls, [["pick", "pull_request", { repo: "o/r", number: 12 }]]);
});

const radio = (container: HTMLElement, group: string, name: string) => {
  const found = [...container.querySelectorAll<HTMLButtonElement>(`[role="radiogroup"][aria-label="${group}"] [role="radio"]`)].find(
    (r) => r.textContent?.trim().startsWith(name),
  );
  assert.ok(found, `no ${name} in ${group}`);
  return found;
};

test("the Issues choice lists open issues, and picking one opens it as the terminal's ticket", async () => {
  const { container, calls } = await render(github([pr(12, "Source control panel")], [issue(642, "Source control panel"), issue(643, "Agents panel")]));
  const issues = radio(container, "List", "Issues");
  act(() => issues.click());
  assert.equal(issues.getAttribute("aria-checked"), "true");
  assert.equal(rows(container).length, 2);
  assert.match(rows(container)[1].textContent ?? "", /#643.*Agents panel/);
  act(() => rows(container)[0].click());
  assert.deepEqual(calls, [["pick", "ticket", { repo: "o/r", number: 642 }]]);
});

test("the state filter lists all pull requests, closed ones too, and each list keeps its own", async () => {
  const merged = pr(9, "Old work", { state: "MERGED" });
  const { container, invoked } = await render(
    github([pr(12, "Source control panel")], [issue(642, "Source control panel")], (cmd, args) =>
      cmd === "list_github_prs" && args.state === "all" ? page([pr(12, "Source control panel"), merged]) : undefined,
    ),
  );
  act(() => radio(container, "State", "All").click());
  await settle();
  assert.equal(invoked.filter(([cmd, args]) => cmd === "list_github_prs" && args.state === "all").length, 1);
  assert.equal(rows(container).length, 2);
  assert.match(rows(container)[1].textContent ?? "", /Merged/);
  act(() => radio(container, "List", "Issues").click());
  assert.equal(radio(container, "State", "Open").getAttribute("aria-checked"), "true");
  assert.equal(invoked.filter(([cmd, args]) => cmd === "list_github_issues" && args.state === "all").length, 0);
});

/** Types `value` into the labelled field, as React sees typing. */
function type(field: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = field instanceof window.HTMLSelectElement ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
  act(() => {
    field.dispatchEvent(new window.Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }) as unknown as Event);
  });
}
const field = <T extends HTMLElement>(container: HTMLElement, label: string) => {
  const found = container.querySelector<T>(`[aria-label="${label}"]`);
  assert.ok(found, `no field ${label}`);
  return found;
};

test("the search narrows pull requests by number, title or head branch, and issues by label too", async () => {
  const bug = { name: "bug", color: "d73a4a" };
  const { container } = await render(
    github(
      [pr(12, "Source control panel"), pr(11, "Ticket view", { headRefName: "feat/issue-641" })],
      [issue(642, "Source control panel", { labels: [bug] }), issue(643, "Agents panel")],
    ),
  );
  const search = field<HTMLInputElement>(container, "Filter by title, number, branch or label");
  type(search, "issue-641");
  assert.deepEqual(rows(container).map((r) => /#(\d+)/.exec(r.textContent ?? "")?.[1]), ["11"]);
  type(search, "12");
  assert.deepEqual(rows(container).map((r) => /#(\d+)/.exec(r.textContent ?? "")?.[1]), ["12"]);
  act(() => radio(container, "List", "Issues").click());
  type(search, "bug");
  assert.deepEqual(rows(container).map((r) => /#(\d+)/.exec(r.textContent ?? "")?.[1]), ["642"]);
  type(search, "");
  const label = field<HTMLSelectElement>(container, "Label");
  assert.deepEqual([...label.options].map((o) => o.textContent), ["All labels", "bug"]);
  type(label, "bug");
  assert.deepEqual(rows(container).map((r) => /#(\d+)/.exec(r.textContent ?? "")?.[1]), ["642"]);
});

test("a long list says how much is loaded, and stops paging at 500 rows", async () => {
  const many = Array.from({ length: 500 }, (_, i) => pr(1000 - i, `Change ${i}`));
  const { container, invoked } = await render(
    github([], [issue(1, "One")], (cmd, args) => {
      if (cmd === "list_github_prs") return page(many, "next");
      if (cmd === "list_github_issues") return args.after ? page([issue(2, "Two")]) : page([issue(1, "One")], "more");
      return undefined;
    }),
  );
  const status = () => container.querySelector('[role="status"]')?.textContent?.trim();
  assert.equal(rows(container).length, 500);
  assert.match(status() ?? "", /First 500 shown; filter to narrow the list/);
  assert.equal(invoked.filter(([cmd, args]) => cmd === "list_github_prs" && args.after).length, 0);
  act(() => radio(container, "List", "Issues").click());
  assert.match(status() ?? "", /1 loaded/);
});

test("the panel opens Topos, the repo-wide Diffs and the Pre-PR Audit", async () => {
  const { container, calls } = await render(github([], []));
  for (const name of ["Topos", "Diffs", "Pre-PR Audit"]) act(() => button(container, name).click());
  assert.deepEqual(calls, [["topos"], ["diffs"], ["audit"]]);
});

test("with no terminal selected a row cannot be picked, and the panel says why", async () => {
  const { container, calls, rerender } = await render(github([pr(12, "Source control panel")], []), { pickTarget: null });
  assert.equal(rows(container)[0].disabled, true);
  assert.match(container.textContent ?? "", /Select a terminal to open a pull request or issue in the companion/);
  act(() => rows(container)[0].click());
  assert.deepEqual(calls, []);
  rerender({ pickTarget: "agent" });
  assert.equal(rows(container)[0].disabled, false);
  assert.match(container.textContent ?? "", /Opens in the companion for agent/);
});

/** A GitHub whose answers wait until `release(cmd)` is called; each answer is per repository. */
function heldGithub(byRepo: Record<string, { nwo: string; prs: GithubPullRequest[]; issues: GithubIssue[] }>) {
  const held: { cmd: string; repoPath: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  const answer: Answer = (cmd, args) =>
    new Promise((resolve, reject) => held.push({ cmd, repoPath: String(args.repoPath), resolve, reject }));
  const release = async (repoPath: string, cmd?: string) => {
    for (const h of held.filter((h) => h.repoPath === repoPath && (!cmd || h.cmd === cmd))) {
      held.splice(held.indexOf(h), 1);
      const repo = byRepo[repoPath];
      if (h.cmd === "get_github_repo_info") h.resolve({ owner: "o", name: "r", nwo: repo.nwo, is_authenticated: true });
      else if (h.cmd === "list_github_prs") h.resolve(page(repo.prs));
      else if (h.cmd === "list_github_issues") h.resolve(page(repo.issues));
      else h.resolve(null);
    }
    await settle();
  };
  const fail = async (repoPath: string, cmd: string, message: string) => {
    for (const h of held.filter((h) => h.repoPath === repoPath && h.cmd === cmd)) {
      held.splice(held.indexOf(h), 1);
      h.reject(new Error(message));
    }
    await settle();
  };
  return { answer, release, fail, held };
}

const header = (container: HTMLElement) => container.querySelector("h2")?.parentElement?.textContent ?? "";
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

test("a repository switch clears the old lists, name and error at once and says what is loading (#845)", async () => {
  const gh = heldGithub({
    "E:/a": { nwo: "o/alpha", prs: [pr(1, "Alpha change")], issues: [] },
    "E:/b": { nwo: "o/beta", prs: [pr(2, "Beta change")], issues: [] },
  });
  const { container, rerender } = await render(gh.answer, { repoPath: "E:/a", repoName: "alpha-folder" });
  await gh.release("E:/a");
  assert.match(header(container), /o\/alpha/);
  assert.equal(rows(container).length, 1);

  rerender({ repoPath: "E:/b", repoName: "beta-folder" });
  assert.equal(rows(container).length, 0, "the old repository's rows are gone at once");
  assert.doesNotMatch(container.textContent ?? "", /o\/alpha|Alpha change/);
  assert.match(header(container), /beta-folder/, "the header names the project until GitHub answers");
  assert.match(container.textContent ?? "", /Loading pull requests for beta-folder/);

  // A late answer for the old repository is dropped.
  await gh.release("E:/a");
  assert.equal(rows(container).length, 0);
  await gh.release("E:/b");
  assert.match(header(container), /o\/beta/);
  assert.match(rows(container)[0].textContent ?? "", /Beta change/);
  assert.doesNotMatch(container.textContent ?? "", /Loading pull requests/);
});

test("an old repository's error does not show under the new one, and a new failure names the project (#845)", async () => {
  const gh = heldGithub({
    "E:/a": { nwo: "o/alpha", prs: [], issues: [] },
    "E:/b": { nwo: "o/beta", prs: [], issues: [] },
  });
  const { container, rerender } = await render(gh.answer, { repoPath: "E:/a", repoName: "alpha-folder" });
  await gh.fail("E:/a", "list_github_prs", "gh exploded");
  assert.match(container.textContent ?? "", /Couldn.t read GitHub for alpha-folder/);
  rerender({ repoPath: "E:/b", repoName: "beta-folder" });
  assert.doesNotMatch(container.textContent ?? "", /gh exploded|Couldn.t read GitHub/);
  await gh.fail("E:/b", "list_github_prs", "not signed in");
  assert.match(container.textContent ?? "", /Couldn.t read GitHub for beta-folder/);
});

test("a switch clears the search and label but keeps the list and state choices (#845)", async () => {
  const bug = { name: "bug", color: "d73a4a" };
  const { container, rerender } = await render(
    github([pr(1, "One")], [issue(5, "Five", { labels: [bug] })]),
    { repoPath: "E:/a", repoName: "a" },
  );
  act(() => radio(container, "List", "Issues").click());
  act(() => radio(container, "State", "All").click());
  await settle();
  type(field<HTMLInputElement>(container, "Filter by title, number, branch or label"), "five");
  type(field<HTMLSelectElement>(container, "Label"), "bug");
  rerender({ repoPath: "E:/b", repoName: "b" });
  await settle();
  assert.equal(field<HTMLInputElement>(container, "Filter by title, number, branch or label").value, "");
  assert.equal(field<HTMLSelectElement>(container, "Label").value, "");
  assert.equal(radio(container, "List", "Issues").getAttribute("aria-checked"), "true");
  assert.equal(radio(container, "State", "All").getAttribute("aria-checked"), "true");
});

test("while closed, the panel loads a new repository once it has stayed for the settle time (#845)", async () => {
  const { container, invoked, rerender } = await render(github([pr(1, "One")], []), {
    isOpen: false,
    repoPath: "E:/a",
    repoName: "a",
  });
  await wait(REPO_SETTLE_MS + 50);
  const loadsOf = (repoPath: string) => invoked.filter(([, args]) => args.repoPath === repoPath).map(([cmd]) => cmd).sort();
  assert.deepEqual(loadsOf("E:/a"), ["get_github_repo_info", "list_github_issues", "list_github_prs"]);

  // Passing through b on the way to c never loads b.
  rerender({ repoPath: "E:/b", repoName: "b" });
  await wait(REPO_SETTLE_MS / 3);
  rerender({ repoPath: "E:/c", repoName: "c" });
  await wait(REPO_SETTLE_MS + 50);
  assert.deepEqual(loadsOf("E:/b"), []);
  assert.equal(loadsOf("E:/c").length, 3);
  assert.match(rows(container)[0].textContent ?? "", /One/);

  // Closing the panel again does not reload what is loaded.
  rerender({ isOpen: true });
  await settle();
  const afterOpen = loadsOf("E:/c").length;
  rerender({ isOpen: false });
  await wait(REPO_SETTLE_MS + 50);
  assert.equal(loadsOf("E:/c").length, afterOpen);
});

test("opening the panel during the settle time loads at once (#845)", async () => {
  const { invoked, rerender } = await render(github([], []), { isOpen: false, repoPath: "E:/a", repoName: "a" });
  rerender({ isOpen: true });
  await settle();
  assert.equal(invoked.filter(([, args]) => args.repoPath === "E:/a").length, 3);
  await wait(REPO_SETTLE_MS + 50);
  assert.equal(invoked.filter(([, args]) => args.repoPath === "E:/a").length, 3, "the pending settle load was cancelled");
});

test("a repository visited before shows its GitHub name at once (#845)", async () => {
  const gh = heldGithub({
    "E:/remembered-a": { nwo: "o/alpha", prs: [], issues: [] },
    "E:/remembered-b": { nwo: "o/beta", prs: [], issues: [] },
  });
  const { container, rerender } = await render(gh.answer, { repoPath: "E:/remembered-a", repoName: "alpha-folder" });
  await gh.release("E:/remembered-a");
  rerender({ repoPath: "E:/remembered-b", repoName: "beta-folder" });
  await gh.release("E:/remembered-b");
  rerender({ repoPath: "E:/remembered-a", repoName: "alpha-folder" });
  assert.match(header(container), /o\/alpha/);
  assert.doesNotMatch(header(container), /o\/beta/);
});

/** What the list area says: its status line, or else its list's text. */
const listArea = (container: HTMLElement) =>
  container.querySelector('[role="status"], [aria-label="Pull requests"], [aria-label="Issues"]')?.textContent?.trim() ?? "";

test("an empty Open list says the project has no open pull requests, or no open issues (#851)", async () => {
  const { container } = await render(github([], []));
  assert.equal(listArea(container), "No open pull requests in repo");
  act(() => radio(container, "List", "Issues").click());
  assert.equal(listArea(container), "No open issues in repo");
});

test("an empty All list drops the word open, and says it only once All has loaded (#851)", async () => {
  const gh = heldGithub({ "E:/repo": { nwo: "o/r", prs: [], issues: [] } });
  const { container } = await render(gh.answer);
  await gh.release("E:/repo");
  assert.equal(listArea(container), "No open pull requests in repo");

  act(() => radio(container, "State", "All").click());
  await settle();
  assert.doesNotMatch(container.textContent ?? "", /No (open )?pull requests in repo/, "the Open answer does not speak for All");
  assert.match(container.textContent ?? "", /Loading pull requests for repo/);

  await gh.release("E:/repo");
  assert.equal(listArea(container), "No pull requests in repo");
  assert.doesNotMatch(container.textContent ?? "", /Loading pull requests/);
});

test("an empty All list of issues says the project has no issues (#851)", async () => {
  const { container } = await render(github([], []));
  act(() => radio(container, "List", "Issues").click());
  act(() => radio(container, "State", "All").click());
  await settle();
  assert.equal(listArea(container), "No issues in repo");
});

test("an empty list whose project has no name says only what is empty (#851)", async () => {
  const { container } = await render(github([], []), { repoName: "" });
  assert.equal(listArea(container), "No open pull requests");
});

test("an empty list whose change of state fails shows the error, not the old answer (#851)", async () => {
  const { container } = await render(
    github([], [], (cmd, args) => (cmd === "list_github_prs" && args.state === "all" ? Promise.reject(new Error("gh exploded")) : undefined)),
  );
  assert.equal(listArea(container), "No open pull requests in repo");
  act(() => radio(container, "State", "All").click());
  await settle();
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /Couldn.t read GitHub for repo.*gh exploded/);
  assert.doesNotMatch(container.textContent ?? "", /No (open )?pull requests in repo/);
});

test("a search that hides every row says no row matches, not that the list is empty (#851)", async () => {
  const { container } = await render(github([pr(12, "Source control panel")], []));
  type(field<HTMLInputElement>(container, "Filter by title, number, branch or label"), "zzz");
  assert.equal(listArea(container), "No pull request matches the filter");
});

test("the refresh button reports busy while loading, stays enabled, and notifies onRefresh", async () => {
  const gh = heldGithub({ "E:/repo": { nwo: "o/r", prs: [pr(1, "One")], issues: [] } });
  let refreshed = 0;
  const { container } = await render(gh.answer, { onRefresh: () => { refreshed++; } });
  const btn = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh pull requests and issues"]');
  assert.ok(btn);
  assert.equal(btn.getAttribute("aria-busy"), "true");
  assert.equal(btn.disabled, false);

  await gh.release("E:/repo");
  assert.equal(btn.getAttribute("aria-busy"), null);

  act(() => btn.click());
  assert.equal(refreshed, 1);
  assert.equal(btn.getAttribute("aria-busy"), "true");
  assert.equal(btn.disabled, false);

  await gh.release("E:/repo");
  assert.equal(btn.getAttribute("aria-busy"), null);
});

test("a GitHub change reloads the lists and repository info in place, keeping the filters and search (#1237)", async () => {
  let prs = [pr(12, "Source control panel"), pr(11, "Ticket view")];
  const { container, invoked, rerender } = await render(github([], [], (cmd) => (cmd === "list_github_prs" ? page(prs) : undefined)), {
    changeSeq: 0,
  });
  act(() => radio(container, "State", "All").click());
  await settle();
  type(field<HTMLInputElement>(container, "Filter by title, number, branch or label"), "panel");
  const before = invoked.length;

  prs = [pr(13, "New panel"), ...prs];
  rerender({ changeSeq: 1 });
  await settle();
  const reloaded = invoked.slice(before).map(([cmd, args]) => [cmd, args.state ?? null]).sort();
  assert.deepEqual(reloaded, [["get_github_repo_info", null], ["list_github_issues", "open"], ["list_github_prs", "all"]]);
  assert.deepEqual(rows(container).map((r) => /#(\d+)/.exec(r.textContent ?? "")?.[1]), ["13", "12"]);
  assert.equal(field<HTMLInputElement>(container, "Filter by title, number, branch or label").value, "panel");
  assert.equal(radio(container, "State", "All").getAttribute("aria-checked"), "true");
});

test("each pull request list read is handed on, whichever repository and page it is (#1241)", async () => {
  const reads: PullRequestListRead[] = [];
  const onPullRequestsRead = (read: PullRequestListRead) => reads.push(read);
  const before = Date.now();
  const { rerender, invoked } = await render(
    github([], [], (cmd, args) => (cmd === "list_github_prs" ? (args.repoPath === "E:/repo" ? page([pr(12, "Twelve")]) : page([pr(3, "Three")], "more")) : undefined)),
    { onPullRequestsRead, changeSeq: 0 },
  );
  const said = () => reads.map((r) => [r.repoPath, r.complete, r.items.map((i) => i.number)]);
  assert.deepEqual(said(), [["E:/repo", true, [12]]]);
  assert.ok(reads[0].readAt >= before && reads[0].readAt <= Date.now());
  rerender({ changeSeq: 1 });
  await settle();
  assert.equal(reads.length, 2, "a reload is handed on too");
  rerender({ repoPath: "E:/other", repoName: "other", changeSeq: 1 });
  await settle();
  assert.deepEqual(said().slice(2), [["E:/other", false, [3]]]);
  assert.equal(invoked.filter(([cmd]) => cmd === "list_github_prs").length, 3, "handing it on reads nothing more");
});

test("a GitHub change while the panel is closed reads nothing until it opens, and opening reads once (#1237)", async () => {
  const { invoked, rerender } = await render(github([pr(1, "One")], []), { changeSeq: 0 });
  rerender({ isOpen: false });
  await settle();
  const before = invoked.length;
  rerender({ isOpen: false, changeSeq: 1 });
  await settle();
  assert.equal(invoked.length, before);
  rerender({ isOpen: true, changeSeq: 1 });
  await settle();
  assert.equal(invoked.length, before + 3);
});

test("the Polling marker sits left of Refresh and reads checking, then the checked time (#1237)", async () => {
  const { container, rerender } = await render(github([], []), { pollMarker: { kind: "checking" } });
  const marker = container.querySelector<HTMLElement>("[data-poll-marker]");
  assert.ok(marker);
  assert.equal(marker.textContent, "Polling · checking…");
  assert.equal(marker.title, "Checks GitHub every 15 s while Quay is in front, every 60 s otherwise, paused while minimized.");
  assert.equal(marker.getAttribute("aria-live"), null);
  assert.equal(marker.querySelector("[aria-hidden='true']")?.className.includes("animate"), false);
  assert.equal(marker.nextElementSibling === button(container, "Refresh pull requests and issues"), true);
  rerender({ pollMarker: { kind: "checked", at: 1_000_000 } });
  assert.equal(marker.textContent, `Polling · checked ${formatShortClock(1_000_000)}`);
});

test("no Polling marker shows for a project with no GitHub remote, and Refresh stays at the right (#1290)", async () => {
  const { container, rerender } = await render(github([], []), { pollMarker: { kind: "checked", at: 1_000_000 } });
  const refresh = button(container, "Refresh pull requests and issues");
  assert.doesNotMatch(refresh.className, /\bml-auto\b/);
  rerender({ pollMarker: null });
  assert.ok(container.querySelector("[data-poll-marker]") === null);
  assert.match(refresh.className, /\bml-auto\b/);
});

test("a reload after a GitHub change that fails keeps the list and name, and shows no error (#1237)", async () => {
  let failing = false;
  const { container, rerender } = await render(
    github([pr(12, "Source control panel")], [], () => (failing ? Promise.reject(new Error("gh did not answer within 20 s")) : undefined)),
    { changeSeq: 0 },
  );
  failing = true;
  rerender({ changeSeq: 1 });
  await settle();
  assert.equal(container.querySelector('[role="alert"]') === null, true);
  assert.deepEqual(rows(container).map((r) => /#(\d+)/.exec(r.textContent ?? "")?.[1]), ["12"]);
  assert.equal(container.querySelector("h2")?.nextElementSibling?.textContent, "o/r");
});

// ---- A change past page one (#1239) ----

/** Reports every watched last row as scrolled into view, so each list asks for its next page. */
let scrollToEnd: () => void = () => {};
const realObserver = globalThis.IntersectionObserver;
const watchScroll = () => {
  const seen = new Set<() => void>();
  scrollToEnd = () => [...seen].forEach((report) => report());
  globalThis.IntersectionObserver = class {
    report: () => void;
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      this.report = () => callback([{ isIntersecting: true }]);
    }
    observe() {
      seen.add(this.report);
    }
    disconnect() {
      seen.delete(this.report);
    }
  } as unknown as typeof IntersectionObserver;
};
afterEach(() => {
  globalThis.IntersectionObserver = realObserver;
});

const NOTE = "Updated on GitHub · Refresh";
const note = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === NOTE) ?? null;
const announced = (container: HTMLElement) => container.querySelector("[data-list-updated]")?.textContent;
const numbers = (container: HTMLElement) => rows(container).map((r) => /#(\d+)/.exec(r.textContent ?? "")?.[1]);

/** The panel with two pages of pull requests and one of issues loaded; page one then holds #13 and #12. */
async function pastPageOne(props: Record<string, unknown> = {}) {
  watchScroll();
  const state = { first: [pr(12, "Twelve"), pr(11, "Eleven")], failing: false };
  const view = await render(
    github([], [issue(5, "Five")], (cmd, args) => {
      if (cmd !== "list_github_prs") return undefined;
      if (state.failing) return Promise.reject(new Error("gh exploded"));
      return args.after ? page([pr(10, "Ten")], "p3") : page(state.first, "p2");
    }),
    { changeSeq: 0, ...props },
  );
  act(() => scrollToEnd());
  await settle();
  assert.deepEqual(numbers(view.container), ["12", "11", "10"]);
  state.first = [pr(13, "Thirteen"), pr(12, "Twelve")];
  const reads = (cmd: string) => view.invoked.filter(([c]) => c === cmd).length;
  return { ...view, state, reads };
}

test("with more pages loaded, a GitHub change shows the note instead of reloading the list, and the other list still reloads (#1239)", async () => {
  const { container, rerender, reads } = await pastPageOne();
  assert.equal(note(container) === null, true);
  assert.equal(announced(container), "", "the live region is there before it has something to say");
  const before = { prs: reads("list_github_prs"), issues: reads("list_github_issues") };
  rerender({ changeSeq: 1 });
  await settle();
  assert.equal(reads("list_github_prs"), before.prs);
  assert.equal(reads("list_github_issues"), before.issues + 1);
  assert.deepEqual(numbers(container), ["12", "11", "10"]);
  const shown = note(container);
  assert.ok(shown, "the note");
  assert.equal(shown.type, "button");
  assert.ok(shown.compareDocumentPosition(rows(container)[0]) & Node.DOCUMENT_POSITION_FOLLOWING, "it is above the list");
  const region = container.querySelector("[data-list-updated]");
  assert.equal(region?.getAttribute("aria-live"), "polite");
  assert.equal(region?.contains(shown), false);
  assert.equal(announced(container), "Updated on GitHub");
  assert.ok(document.activeElement === document.body, "focus did not move");

  rerender({ changeSeq: 2 });
  await settle();
  assert.equal(note(container) === shown, true, "a second change keeps the same note");
  act(() => radio(container, "List", "Issues").click());
  assert.equal(note(container) === null, true, "the issues are up to date");
});

test("pressing the note reloads from page one and focuses the first item (#1239)", async () => {
  const { container, rerender } = await pastPageOne();
  rerender({ changeSeq: 1 });
  await settle();
  const shown = note(container);
  assert.ok(shown);
  act(() => {
    shown.focus();
    shown.click();
  });
  await settle();
  assert.deepEqual(numbers(container), ["13", "12"]);
  assert.equal(note(container) === null, true);
  assert.ok(document.activeElement === rows(container)[0], "focus is on the first item");
  rerender({ changeSeq: 2 });
  await settle();
  assert.equal(note(container) === null, true, "with page one alone loaded again, a change reloads it silently");
});

test("with no terminal selected, pressing the note focuses the first item though it cannot be picked (#1239)", async () => {
  const { container, rerender } = await pastPageOne({ pickTarget: null });
  rerender({ changeSeq: 1 });
  await settle();
  act(() => note(container)?.click());
  await settle();
  assert.ok(document.activeElement === rows(container)[0].closest("li"));
});

test("focus the operator moved while the note's reload ran stays where they put it (#1239)", async () => {
  const { container, rerender } = await pastPageOne();
  rerender({ changeSeq: 1 });
  await settle();
  const search = field<HTMLInputElement>(container, "Filter by title, number, branch or label");
  act(() => {
    note(container)?.focus();
    note(container)?.click();
    search.focus();
  });
  await settle();
  assert.deepEqual(numbers(container), ["13", "12"]);
  assert.ok(document.activeElement === search);
});

test("a note whose reload fails stays, and a later Refresh does not move focus (#1239)", async () => {
  const { container, rerender, state } = await pastPageOne();
  rerender({ changeSeq: 1 });
  await settle();
  state.failing = true;
  act(() => note(container)?.click());
  await settle();
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /gh exploded/);
  assert.ok(note(container), "the list still is not up to date");
  state.failing = false;
  act(() => button(container, "Refresh pull requests and issues").click());
  await settle();
  assert.deepEqual(numbers(container), ["13", "12"]);
  assert.equal(note(container) === null, true);
  assert.ok(document.activeElement === document.body, "Refresh leaves focus alone");
});

test("Refresh clears the note and leaves focus on Refresh (#1239)", async () => {
  const { container, rerender } = await pastPageOne();
  rerender({ changeSeq: 1 });
  await settle();
  const refresh = button(container, "Refresh pull requests and issues");
  act(() => {
    refresh.focus();
    refresh.click();
  });
  await settle();
  assert.equal(note(container) === null, true);
  assert.deepEqual(numbers(container), ["13", "12"]);
  assert.ok(document.activeElement === refresh);
});

test("a GitHub change after a failed read clears the error once the list is read (#1239)", async () => {
  let failing = true;
  const { container, rerender } = await render(
    github([pr(12, "Twelve")], [], (cmd) => (failing && cmd === "list_github_prs" ? Promise.reject(new Error("gh exploded")) : undefined)),
    { changeSeq: 0 },
  );
  assert.ok(container.querySelector('[role="alert"]'));
  failing = false;
  rerender({ changeSeq: 1 });
  await settle();
  assert.equal(container.querySelector('[role="alert"]') === null, true);
  assert.deepEqual(numbers(container), ["12"]);
});

// ---- Polling in trouble (#1238) ----

test("the Polling marker turns amber or red, and its tooltip carries the reason and the last checked time (#1238)", async () => {
  const { container, rerender } = await render(github([pr(12, "Twelve")], []), { pollMarker: { kind: "checked", at: 1_000_000 } });
  const marker = container.querySelector<HTMLElement>("[data-poll-marker]");
  assert.ok(marker);
  const dot = () => marker.querySelector("[aria-hidden='true']")?.className ?? "";
  assert.match(dot(), /bg-\[#3fb950\]/);
  const time = formatShortClock(1_000_000);
  rerender({ pollMarker: { kind: "retrying", checkedAt: 1_000_000, reason: null } });
  assert.equal(marker.textContent, `Polling · checked ${time} · retrying`);
  assert.equal(marker.title, `The last check failed or timed out. Last checked ${time}.`);
  assert.match(dot(), /bg-\[#d29922\]/);
  rerender({ pollMarker: { kind: "paused", until: 2_000_000, stated: true, checkedAt: 1_000_000, reason: "API rate limit exceeded." } });
  assert.match(dot(), /bg-\[#d29922\]/);
  rerender({ pollMarker: { kind: "stopped", checkedAt: 1_000_000, reason: "Bad credentials" } });
  assert.equal(marker.textContent, "Polling stopped · Bad credentials");
  assert.equal(marker.title, `Bad credentials. Last checked ${time}.`);
  assert.match(dot(), /bg-\[#f85149\]/);
  assert.equal(dot().includes("animate"), false);
  assert.deepEqual(numbers(container), ["12"], "the list stays");
});

test("a Refresh that fails says so above the list, which stays (#1238)", async () => {
  let failing = false;
  const { container } = await render(
    github([pr(12, "Twelve")], [], (cmd) => (failing && cmd === "list_github_prs" ? Promise.reject(new Error("gh exploded")) : undefined)),
  );
  failing = true;
  act(() => button(container, "Refresh pull requests and issues").click());
  await settle();
  const alert = container.querySelector('[role="alert"]');
  assert.match(alert?.textContent ?? "", /gh exploded/);
  assert.deepEqual(numbers(container), ["12"]);
  assert.ok(alert && alert.compareDocumentPosition(rows(container)[0]) & Node.DOCUMENT_POSITION_FOLLOWING, "it is above the list");
  failing = false;
  act(() => button(container, "Retry").click());
  await settle();
  assert.equal(container.querySelector('[role="alert"]') === null, true);
  assert.deepEqual(numbers(container), ["12"]);
});

test("Retry and the Updated on GitHub note report a refresh, as the Refresh button does (#1238)", async () => {
  let refreshed = 0;
  const { container, rerender, state } = await pastPageOne({ onRefresh: () => void refreshed++ });
  rerender({ changeSeq: 1 });
  await settle();
  state.failing = true;
  act(() => note(container)?.click());
  await settle();
  assert.equal(refreshed, 1);
  act(() => button(container, "Retry").click());
  await settle();
  assert.equal(refreshed, 2);
});
