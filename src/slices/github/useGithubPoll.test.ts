/// <reference types="node" />
// The shared GitHub poll's wiring, with `probe_github_changes` and the timer faked: trouble backs
// off and shows, a success clears it, and the operator's Refresh restarts a stopped poll.
import { fakeInvoke, mount, setMinimized, unmount } from "../../test-support/dom.ts";
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import type { GithubPoll } from "./useGithubPoll.ts";
import { markerText, type PollHealth } from "./pollModel.ts";

const { useGithubPoll } = await import("./useGithubPoll.ts");

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(async () => {
  await act(async () => setMinimized(false));
  await unmount();
  mock.timers.reset();
  fakeInvoke((cmd) => Promise.reject(new Error(`no fake for ${cmd}`)));
});

/** Mounts the poll for one project, each check answered by `health`, or refused when it is null. */
async function render(health: PollHealth | null) {
  const github = { health, checks: 0, heads: [] as unknown[], hasRemote: true };
  fakeInvoke(async (cmd, args) => {
    if (cmd === "project_has_github_remote") return github.hasRemote;
    assert.equal(cmd, "probe_github_changes");
    github.checks++;
    github.heads.push(args.pendingHeads);
    if (!github.health) throw new Error("no such command");
    return { projectPath: args.repoPath, changed: true, health: github.health };
  });
  const held: { poll: GithubPoll | null } = { poll: null };
  const projectRepo = { current: null };
  const pendingHeads: { current: readonly string[] } = { current: [] };
  const Probe = () => {
    held.poll = useGithubPoll("E:/repo", projectRepo, pendingHeads);
    return null;
  };
  await mount(createElement(Probe));
  const poll = () => {
    assert.ok(held.poll);
    return held.poll;
  };
  return { github, poll, pendingHeads };
}

/** The marker `poll` shows; it fails the test when none shows. */
const shown = ({ marker }: GithubPoll) => {
  assert.ok(marker, "a marker shows");
  return marker;
};

/** Moves the clock on, then lets the check it started answer. */
const pass = (ms: number) =>
  act(async () => {
    mock.timers.tick(ms);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });

test("a refused check backs off, and the next success clears the trouble and counts as a recovery (#1238)", async () => {
  const { github, poll } = await render(null);
  assert.equal(markerText(shown(poll())), "Polling · retrying");
  assert.equal(poll().announcement, "GitHub polling retrying");
  assert.equal(poll().recoverySeq, 0);
  await pass(29_999);
  assert.equal(github.checks, 1);
  github.health = { kind: "healthy" };
  await pass(1);
  assert.equal(github.checks, 2);
  assert.equal(shown(poll()).kind, "checked");
  assert.equal(poll().announcement, "GitHub polling resumed");
  assert.equal(poll().recoverySeq, 1);
  assert.equal(poll().follow.changeSeq, 0, "the first success is the baseline");
});

test("a stopped poll checks nothing until the operator's Refresh (#1238)", async () => {
  const { github, poll } = await render({ kind: "stopped", reason: "Bad credentials" });
  assert.equal(markerText(shown(poll())), "Polling stopped · Bad credentials");
  await pass(60 * 60_000);
  assert.equal(github.checks, 1);
  github.health = { kind: "healthy" };
  await act(async () => poll().follow.onOperatorRefresh());
  await pass(0);
  assert.equal(github.checks, 2);
  assert.equal(shown(poll()).kind, "checked");
});

test("a project with no GitHub remote shows no marker and is not checked again until the operator's Refresh finds one (#1290)", async () => {
  const { github, poll } = await render({ kind: "noRemote" });
  assert.equal(poll().marker, null);
  assert.equal(poll().announcement, "");
  await pass(60 * 60_000);
  assert.equal(github.checks, 1);
  github.health = { kind: "healthy" };
  await act(async () => poll().follow.onOperatorRefresh());
  await pass(0);
  assert.equal(github.checks, 2);
  assert.equal(shown(poll()).kind, "checked");
  assert.equal(poll().announcement, "");
  assert.equal(poll().recoverySeq, 1, "reads that failed for want of a remote are tried again");
});

test("a rate limit's pause hides once a look finds no GitHub remote, and asks GitHub nothing (#1290)", async () => {
  const { github, poll } = await render({ kind: "rateLimited", untilMs: null, reason: null });
  assert.equal(shown(poll()).kind, "paused");
  github.hasRemote = false;
  await act(async () => poll().follow.onOperatorRefresh());
  await pass(0);
  assert.equal(poll().marker, null);
  assert.equal(github.checks, 1);
});

test("each check sends the heads pending as it starts, and none once no check is pending (#1241)", async () => {
  const { github, pendingHeads } = await render({ kind: "healthy" });
  pendingHeads.current = ["a".repeat(40), "b".repeat(40)];
  await pass(15_000);
  pendingHeads.current = [];
  await pass(15_000);
  assert.deepEqual(github.heads, [[], ["a".repeat(40), "b".repeat(40)], []]);
});

test("a check still running its probes when the next comes due is not joined by a second (#1241)", async () => {
  const { github, pendingHeads } = await render({ kind: "healthy" });
  pendingHeads.current = ["a".repeat(40)];
  let answer: (a: unknown) => void = () => {};
  fakeInvoke((_cmd, args) => {
    github.checks++;
    return new Promise((resolve) => {
      answer = () => resolve({ projectPath: args.repoPath, changed: true, health: { kind: "healthy" } });
    });
  });
  await pass(15_000);
  await pass(15_000);
  await pass(15_000);
  assert.equal(github.checks, 2);
  await act(async () => answer(null));
  await pass(15_000);
  assert.equal(github.checks, 3);
});

test("a minimized Quay never checks GitHub, though its page still counts as visible, and checks at once when restored (#1236)", async () => {
  const { github } = await render({ kind: "healthy" });
  assert.equal(github.checks, 1);
  // Minimizing takes the focus as well, which alone would leave a check every 60 s.
  await act(async () => void window.dispatchEvent(new window.Event("blur")));
  await act(async () => setMinimized(true));
  await pass(60 * 60_000);
  assert.equal(document.visibilityState, "visible");
  assert.equal(github.checks, 1);
  await act(async () => setMinimized(false));
  await pass(0);
  assert.equal(github.checks, 2);
});
