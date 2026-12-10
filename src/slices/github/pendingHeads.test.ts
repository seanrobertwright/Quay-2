// Which head commits the checks probe asks about (#1241): those of the selected project's open pull
// requests with a pending check, from the reads the views already hold, the 5 most recently updated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pullRequest } from "../../test-support/actionCards.ts";
import type { GithubPullRequest, PullRequestReadiness } from "./types.ts";
import { pendingHeads, type LaneRead, type PullRequestListRead } from "./pendingHeads.ts";

const PROJECT = { path: "E:/alpha", repo: "o/alpha" };
const sha = (n: number) => String(n).padStart(40, "0");

/** Pull request `number` as a list reads it, open and with its checks running unless `over` says otherwise. */
const listed = (number: number, over: Partial<GithubPullRequest> = {}): GithubPullRequest => ({
  number,
  title: `Change ${number}`,
  state: "OPEN",
  isDraft: false,
  headRefName: `ticket-${number}`,
  headRefOid: sha(number),
  updatedAt: "2026-12-10T12:00:00Z",
  baseRefName: "master",
  labels: [],
  statusCheckRollup: { state: "PENDING" },
  url: "",
  closingIssues: [],
  ...over,
});
const list = (items: GithubPullRequest[], over: Partial<PullRequestListRead> = {}): PullRequestListRead => ({
  repoPath: PROJECT.path,
  readAt: 1_000,
  complete: true,
  items,
  ...over,
});

const RUNNING = { failing: 0, pending: 1, skipped: 0, passing: 2 };
const DONE = { failing: 0, pending: 0, skipped: 0, passing: 3 };
/** The same pull request as a lane reads it, with its checks running unless `over` says otherwise. */
const lane = (number: number, over: Partial<PullRequestReadiness> = {}, at: Partial<LaneRead["location"]> = {}, readAt = 1_000): LaneRead => ({
  location: { repoPath: PROJECT.path, repo: null, number, ...at },
  readAt,
  read: pullRequest(number, { headRefOid: sha(number), updatedAt: "2026-12-10T12:00:00Z", checks: RUNNING, ...over }),
});

test("a list gives the heads of its open pull requests whose checks are pending, and no others", () => {
  const items = [
    listed(1),
    listed(2, { statusCheckRollup: { state: "EXPECTED" } }),
    listed(3, { statusCheckRollup: { state: "SUCCESS" } }),
    listed(4, { statusCheckRollup: { state: "FAILURE" } }),
    listed(5, { statusCheckRollup: null }),
    listed(6, { state: "MERGED" }),
    listed(7, { headRefOid: "" }),
  ];
  assert.deepEqual(pendingHeads(PROJECT, [list(items)], []).sort(), [sha(1), sha(2)]);
});

test("lanes give the heads of their open pull requests with a pending check", () => {
  const lanes = [lane(1), lane(2, { checks: DONE }), lane(3, { state: "MERGED" })];
  assert.deepEqual(pendingHeads(PROJECT, [null], lanes), [sha(1)]);
});

test("the 5 most recently updated are picked, across lists and lanes, each head once", () => {
  const at = (minute: number) => `2026-12-10T12:0${minute}:00Z`;
  const items = [1, 2, 3, 4, 5].map((n) => listed(n, { updatedAt: at(n) }));
  // Two pull requests of one branch share a head.
  const twin = listed(8, { headRefOid: sha(5), updatedAt: at(8) });
  const picked = pendingHeads(PROJECT, [list([...items, twin])], [lane(6, { updatedAt: at(6) }), lane(7, { updatedAt: at(0) })]);
  assert.deepEqual(picked, [sha(5), sha(6), sha(4), sha(3), sha(2)]);
});

test("the newest list that read a pull request speaks for it, so an old list never keeps a finished check pending", () => {
  const old = list([listed(1), listed(2)], { readAt: 1_000 });
  const done = listed(1, { statusCheckRollup: { state: "SUCCESS" } });
  // #2 is no longer open: a newer list of every open pull request lacks it.
  assert.deepEqual(pendingHeads(PROJECT, [old, list([done], { readAt: 2_000 })], []), []);
  // A newer list that stopped at a page says nothing about #2.
  assert.deepEqual(pendingHeads(PROJECT, [old, list([done], { readAt: 2_000, complete: false })], []), [sha(2)]);
});

test("the newest read of a pull request speaks for it, whether a lane or a list made it", () => {
  const newer = { readAt: 2_000 };
  // A re-run started on GitHub's website, then Source control's Refresh, which reads no lane.
  assert.deepEqual(pendingHeads(PROJECT, [list([listed(1)], newer)], [lane(1, { checks: DONE })]), [sha(1)]);
  assert.deepEqual(pendingHeads(PROJECT, [list([listed(1)])], [lane(1, { checks: DONE }, {}, 2_000)]), []);
  const done = listed(1, { statusCheckRollup: { state: "SUCCESS" } });
  assert.deepEqual(pendingHeads(PROJECT, [list([done], newer)], [lane(1)]), []);
  // A newer list of every open pull request lacks the lane's, so it is no longer open.
  assert.deepEqual(pendingHeads(PROJECT, [list([], newer)], [lane(1)]), []);
  assert.deepEqual(pendingHeads(PROJECT, [list([], { ...newer, complete: false })], [lane(1)]), [sha(1)]);
});

test("a newer list that says a check failed leaves it to the lane whether others still run", () => {
  // GitHub's rollup turns FAILURE at the first failed check, while others still run.
  const failed = (over: Partial<GithubPullRequest> = {}) => [list([listed(1, { statusCheckRollup: { state: "FAILURE" }, ...over })], { readAt: 2_000 })];
  const running = lane(1, { checks: { ...RUNNING, failing: 1 } });
  assert.deepEqual(pendingHeads(PROJECT, failed(), [running]), [sha(1)]);
  assert.deepEqual(pendingHeads(PROJECT, failed(), [lane(1, { checks: { ...DONE, failing: 1 } })]), []);
  assert.deepEqual(pendingHeads(PROJECT, failed({ headRefOid: sha(9) }), [running]), [], "the lane read an earlier push");
  assert.deepEqual(pendingHeads(PROJECT, failed({ state: "CLOSED" }), [running]), [], "it was closed since the lane's read");
});

test("another project's reads, and a lane's pull request in another repository, are left out", () => {
  const elsewhere = [lane(1, {}, { repoPath: "E:/beta" }), lane(2, {}, { repo: "o/other" }), lane(3, {}, { repo: "O/Alpha" })];
  assert.deepEqual(pendingHeads(PROJECT, [list([listed(4)], { repoPath: "E:/beta" })], elsewhere), [sha(3)]);
  assert.deepEqual(pendingHeads({ ...PROJECT, repo: null }, [], elsewhere), [], "a named repository cannot be matched until the project's own is known");
  assert.deepEqual(pendingHeads({ path: "e:\\alpha", repo: null }, [list([listed(4)])], []), [sha(4)]);
});
