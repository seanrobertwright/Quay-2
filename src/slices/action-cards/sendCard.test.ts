// Unit tests for the action card send flow (#1109): `sendCard` against in-memory fakes for every
// port, so the order of its steps and what it leaves undone after a refusal are visible.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { TerminalInfo } from "../terminal/types.ts";
import { implementCard } from "../../test-support/actionCards.ts";
import { sendCard, type BranchUse, type NewWorktreeTarget, type SendPorts } from "./sendCard.ts";

const CARD = implementCard(1109, { title: "Tracer", branch: "feat/1109-tracer" });

const TARGET: NewWorktreeTarget = { kind: "new_worktree", projectPath: "E:/alpha", branch: "feat/1109-tracer", base: "master" };

const TERMINAL = { id: "t9", project_path: "E:/alpha/.worktrees/feat-1109-tracer" } as TerminalInfo;

interface Fakes {
  folder?: boolean | Error;
  branch?: BranchUse | Error;
  fetch?: Error;
  create?: Error;
}

/** Ports that record each call, in order, and answer as `fakes` says. */
function ports(fakes: Fakes = {}): { ports: SendPorts; calls: string[] } {
  const calls: string[] = [];
  const answer = <T>(value: T | Error | undefined, fallback: T): Promise<T> =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value === undefined ? fallback : value);
  return {
    calls,
    ports: {
      repoExists: (path) => (calls.push(`folder ${path}`), answer(fakes.folder, true)),
      branchUse: (repoPath, branch) => (calls.push(`branch ${repoPath} ${branch}`), answer(fakes.branch, "free")),
      fetchBranch: (repoPath, branch) => (calls.push(`fetch ${repoPath} ${branch}`), answer(fakes.fetch, undefined)),
      createWorktree: (repoPath, request) => (
        calls.push(`create ${repoPath} ${request.branch} ${request.startPoint} ${request.terminalName} ${request.prompt}`),
        answer(fakes.create, { ...TERMINAL, name: request.terminalName })
      ),
      linkTicket: (terminal, ticket) => void calls.push(`link ${terminal.id} #${ticket}`),
    },
  };
}

test("a send to a new worktree checks the folder and the branch, fetches, creates from origin with a terminal named wt-<branch>, then links the ticket", async () => {
  const { ports: p, calls } = ports();
  const outcome = await sendCard(CARD, TARGET, "the prompt", p);
  assert.deepEqual(outcome, { kind: "sent", target: "wt-feat/1109-tracer" });
  assert.deepEqual(calls, [
    "folder E:/alpha",
    "branch E:/alpha feat/1109-tracer",
    "fetch E:/alpha master",
    "create E:/alpha feat/1109-tracer origin/master wt-feat/1109-tracer the prompt",
    "link t9 #1109",
  ]);
});

test("a taken branch refuses before the fetch: nothing is created or linked, and focus goes to the Branch field", async () => {
  const { ports: p, calls } = ports({ branch: "taken" });
  const outcome = await sendCard(CARD, TARGET, "the prompt", p);
  assert.deepEqual(outcome, {
    kind: "refused",
    reason: "branch_taken",
    message: "The branch feat/1109-tracer is already used by a branch or a worktree, so nothing was sent",
    focus: "branch",
  });
  assert.deepEqual(calls, ["folder E:/alpha", "branch E:/alpha feat/1109-tracer"]);
});

test("a branch name git refuses is refused the same way, with focus on the Branch field", async () => {
  const { ports: p, calls } = ports({ branch: "invalid" });
  const outcome = await sendCard(CARD, { ...TARGET, branch: "feat/a..b" }, "the prompt", p);
  assert.deepEqual(outcome, { kind: "refused", reason: "branch_taken", message: "feat/a..b isn't a valid branch name, so nothing was sent", focus: "branch" });
  assert.equal(calls.length, 2);
});

test("a missing project folder refuses before the branch is checked, with focus on the Send to list", async () => {
  for (const folder of [false, new Error("no such folder")]) {
    const { ports: p, calls } = ports({ folder });
    const outcome = await sendCard(CARD, TARGET, "the prompt", p);
    assert.deepEqual(outcome, { kind: "refused", reason: "target_gone", message: "The project folder E:/alpha is gone, so nothing was sent", focus: "target" });
    assert.deepEqual(calls, ["folder E:/alpha"]);
  }
});

test("a branch that can't be checked refuses without fetching", async () => {
  const { ports: p, calls } = ports({ branch: new Error("git failed") });
  const outcome = await sendCard(CARD, TARGET, "the prompt", p);
  assert.deepEqual(outcome, { kind: "refused", reason: "target_gone", message: "Couldn't check the branch feat/1109-tracer, so nothing was sent", focus: "target" });
  assert.equal(calls.length, 2);
});

test("a failed fetch stops the send: no worktree, no terminal, no link", async () => {
  const { ports: p, calls } = ports({ fetch: new Error("Could not resolve host") });
  const outcome = await sendCard(CARD, TARGET, "the prompt", p);
  assert.deepEqual(outcome, { kind: "refused", reason: "fetch_failed", message: "Couldn't fetch origin, so nothing was sent", focus: "target" });
  assert.deepEqual(calls, ["folder E:/alpha", "branch E:/alpha feat/1109-tracer", "fetch E:/alpha master"]);
});

test("a worktree or terminal that fails to start links nothing and says why", async () => {
  const { ports: p, calls } = ports({ create: new Error("Git worktree add failed: already exists") });
  const outcome = await sendCard(CARD, TARGET, "the prompt", p);
  assert.deepEqual(outcome, {
    kind: "refused",
    reason: "spawn_failed",
    message: "Couldn't create the worktree and start Claude Code (Git worktree add failed: already exists), so nothing was sent",
    focus: "target",
  });
  assert.equal(calls[calls.length - 1], "create E:/alpha feat/1109-tracer origin/master wt-feat/1109-tracer the prompt");
});

test("each run of line breaks in an edited prompt reaches the new terminal as one space, so the prompt is one line", async () => {
  const { ports: p, calls } = ports();
  await sendCard(CARD, TARGET, "Implement it.\nThen stop.\r\n\r\nDo not merge.\r\rDone", p);
  assert.equal(calls[3], "create E:/alpha feat/1109-tracer origin/master wt-feat/1109-tracer Implement it. Then stop. Do not merge. Done");
});
