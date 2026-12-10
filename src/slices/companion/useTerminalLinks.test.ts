/// <reference types="node" />
// Hook tests for the terminal links' open pull request lists (#1239): a `githubChangeSeq` bump
// lists the selected project's repository again within its 60 s cache, and no other. GitHub is
// reached through Tauri's `invoke`, the out-of-process boundary these tests fake.
import { fakeInvoke, mount, unmount } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import type { TerminalInfo } from "../terminal/types.ts";
import type { Project } from "../workspace/types.ts";
import type { GitWorktree } from "../git/types.ts";
import type { TerminalLinks } from "./useTerminalLinks.ts";
import { terminalInfo } from "./fixtures/companionFixtures.ts";

const { useTerminalLinks } = await import("./useTerminalLinks.ts");

afterEach(async () => {
  await unmount();
  fakeInvoke((cmd) => Promise.reject(new Error(`no fake for ${cmd}`)));
});

const projects: Project[] = [
  { path: "E:/alpha", name: "alpha", terminal_ids: [] },
  { path: "E:/beta", name: "beta", terminal_ids: [] },
];
const alpha = terminalInfo("a", "E:/alpha");
const terminals = [alpha, terminalInfo("b", "E:/beta")];
const worktrees = {
  "E:/alpha": [{ path: "E:/alpha", branch: "fix-it", is_main: true } as GitWorktree],
};
const openPr = (number: number) => ({ number, title: `Change ${number}`, state: "OPEN", headRefName: "fix-it", closingIssues: [] });
const page = (items: unknown[]) => ({ items, endCursor: null, hasNextPage: false });

let links: TerminalLinks | null = null;
const Probe = ({ list, changeSeq }: { list: readonly TerminalInfo[]; changeSeq: number }) => {
  links = useTerminalLinks(list, projects, worktrees, { changeSeq, selectedRepo: "E:/alpha" });
  return null;
};
const draw = (changeSeq: number, list: readonly TerminalInfo[] = terminals) => mount(createElement(Probe, { list, changeSeq }));

/** Fakes GitHub with `prs` answering each repository's pull request list, and records every list read as `kind path`. */
function github(prs: (repoPath: string) => unknown) {
  const reads: string[] = [];
  fakeInvoke(async (cmd, args) => {
    const repoPath = String(args.repoPath);
    if (cmd === "get_github_repo_info") return { owner: "o", name: "r", nwo: `o/${repoPath.slice("E:/".length)}`, is_authenticated: true };
    if (cmd === "list_github_prs") {
      reads.push(`prs ${repoPath}`);
      return prs(repoPath);
    }
    if (cmd === "list_github_issues") {
      reads.push(`issues ${repoPath}`);
      return page([]);
    }
    return null;
  });
  return reads;
}

test("a GitHub change lists only the selected project's pull requests again, and a new one attaches to its terminal", async () => {
  let open: unknown[] = [];
  const reads = github((repoPath) => page(repoPath === "E:/alpha" ? open : []));
  await draw(0);
  assert.deepEqual([...reads].sort(), ["prs E:/alpha", "prs E:/beta"]);
  await draw(0, [...terminals]);
  assert.equal(reads.length, 2, "within 60 s a terminal change reads neither list again");
  assert.equal(links?.linking.linkOf(alpha)?.pull_request ?? null, null);

  open = [openPr(7)];
  await draw(1);
  assert.deepEqual(reads.slice(2), ["prs E:/alpha"]);
  assert.equal(links?.linking.linkOf(alpha)?.pull_request?.number, 7);
});

test("the link picker still reads its tickets only when it opens", async () => {
  const reads = github(() => page([]));
  await draw(0);
  await draw(1);
  assert.deepEqual(reads.filter((r) => r.startsWith("issues")), []);
  await act(async () => links?.linking.loadChoices(alpha));
  assert.deepEqual(reads.filter((r) => r.startsWith("issues")), ["issues E:/alpha"]);
});

test("a list that fails after a GitHub change is read again at the next terminal change, not after 60 s", async () => {
  let failing = false;
  const reads = github(() => {
    if (failing) throw new Error("gh did not answer within 20 s");
    return page([]);
  });
  await draw(0);
  failing = true;
  await draw(1);
  failing = false;
  await draw(1, [...terminals]);
  assert.deepEqual(reads.slice(2), ["prs E:/alpha", "prs E:/alpha"]);
  await draw(1, [...terminals]);
  assert.equal(reads.length, 4, "the read that answered fills the cache again");
});

test("an older list that answers after a newer one never replaces it", async () => {
  const held: ((value: unknown) => void)[] = [];
  github((repoPath) => (repoPath === "E:/alpha" ? new Promise((resolve) => held.push(resolve)) : page([])));
  await draw(0);
  await draw(1);
  assert.equal(held.length, 2);
  await act(async () => held[1](page([openPr(8)])));
  await act(async () => held[0](page([])));
  assert.equal(links?.linking.choices(alpha, "Change").length, 1, "the newer list still answers the picker");
});

test("a repository's owner/name is given once read, and null before or where there is none", async () => {
  github(() => page([]));
  await draw(0);
  assert.equal(links?.repoNameOf("E:/alpha"), "o/alpha");
  assert.equal(links?.repoNameOf("E:/elsewhere"), null);
});

test("a repository's open pull requests are given as last read, and null before (#1241)", async () => {
  let open: unknown[] = [openPr(7)];
  let more = false;
  github(() => ({ ...page(open), hasNextPage: more }));
  await draw(0, [terminals[1]]);
  assert.equal(links?.openPullRequestsOf("E:/alpha"), null);
  const before = Date.now();
  more = true;
  await draw(1, [terminals[1]]);
  const read = links?.openPullRequestsOf("E:/alpha");
  assert.deepEqual([read?.repoPath, read?.complete, read?.items.map((i) => i.number)], ["E:/alpha", false, [7]]);
  assert.ok(read && read.readAt >= before && read.readAt <= Date.now());
  open = [];
  more = false;
  await draw(2, [terminals[1]]);
  assert.deepEqual([links?.openPullRequestsOf("E:/alpha")?.complete, links?.openPullRequestsOf("E:/alpha")?.items], [true, []]);
});
