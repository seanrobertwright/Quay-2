// Unit tests for the action card send flow (#1109): `sendCard` against in-memory fakes for every
// port, so the order of its steps and what it leaves undone after a refusal are visible.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { TerminalInfo } from "../terminal/types.ts";
import { implementCard } from "../../test-support/actionCards.ts";
import { sendCard, type BranchUse, type IdleTerminalTarget, type NewWorktreeTarget, type SendPorts } from "./sendCard.ts";

const CARD = implementCard(1109, { title: "Tracer", branch: "feat/1109-tracer" });

const TARGET: NewWorktreeTarget = { kind: "new_worktree", projectPath: "E:/alpha", branch: "feat/1109-tracer", base: "master" };

const TERMINAL = { id: "t9", project_path: "E:/alpha/.worktrees/feat-1109-tracer" } as TerminalInfo;

/** An idle Claude Code terminal in a worktree of the project, with an empty link: what an idle terminal target names. */
const IDLE = { id: "t4", name: "claude-4", project_path: "E:/alpha/.worktrees/spare", run_kind: "claude", claude_status: "idle", link: null } as TerminalInfo;

interface Fakes {
  folder?: boolean | Error;
  branch?: BranchUse | Error;
  fetch?: Error;
  create?: Error;
  /** The terminal the terminal read finds, null when it finds none, or the read's error. */
  terminal?: TerminalInfo | null | Error;
  submit?: Error;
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
      readTerminal: (id) => (calls.push(`read ${id}`), answer(fakes.terminal, IDLE)),
      submitPrompt: (terminalId, prompt) => (calls.push(`type ${terminalId} ${prompt}`), answer(fakes.submit, undefined)),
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

const AT_IDLE: IdleTerminalTarget = { kind: "idle_terminal", terminalId: "t4", name: "claude-4", folder: "E:/alpha/.worktrees/spare", branch: "feat/1109-tracer", base: "master" };

test("a send to an idle terminal re-reads it, checks the branch in its folder, types the prompt as one line, then links the ticket, creating and fetching nothing", async () => {
  const { ports: p, calls } = ports();
  const outcome = await sendCard(CARD, AT_IDLE, "Implement it.\r\n\nDo not merge.", p);
  assert.deepEqual(outcome, { kind: "sent", target: "claude-4" });
  assert.deepEqual(calls, ["read t4", "branch E:/alpha/.worktrees/spare feat/1109-tracer", "type t4 Implement it. Do not merge.", "link t4 #1109"]);
});

/** The calls a refused send to `AT_IDLE` may make: the re-check reads, never a fetch, a worktree, a prompt or a link. */
const ONLY_CHECKS = /^(read|branch) /;

test("a terminal that is gone, or terminals that can't be read, refuse after the read, with focus on the Send to list", async () => {
  for (const terminal of [null, new Error("backend gone")]) {
    const { ports: p, calls } = ports({ terminal });
    const outcome = await sendCard(CARD, AT_IDLE, "the prompt", p);
    assert.deepEqual(outcome, { kind: "refused", reason: "target_gone", message: "The terminal claude-4 is gone, so nothing was sent", focus: "target" });
    assert.deepEqual(calls, ["read t4"]);
  }
});

test("a terminal that is no longer idle refuses with no settle wait, whatever it is doing now", async () => {
  for (const claude_status of ["working", "waiting", "exited", "starting", "unknown"] as const) {
    const { ports: p, calls } = ports({ terminal: { ...IDLE, claude_status } });
    const outcome = await sendCard(CARD, AT_IDLE, "the prompt", p);
    assert.deepEqual(outcome, { kind: "refused", reason: "target_busy", message: "claude-4 is no longer idle, so nothing was sent", focus: "target" }, claude_status);
    assert.deepEqual(calls, ["read t4"]);
  }
});

test("a terminal whose project path is no longer the folder the card named refuses; the same folder written another way does not", async () => {
  const moved = ports({ terminal: { ...IDLE, project_path: "E:/alpha" } });
  assert.deepEqual(await sendCard(CARD, AT_IDLE, "the prompt", moved.ports), {
    kind: "refused",
    reason: "target_gone",
    message: "claude-4 is no longer in E:/alpha/.worktrees/spare, so nothing was sent",
    focus: "target",
  });
  assert.deepEqual(moved.calls, ["read t4"]);
  const same = ports({ terminal: { ...IDLE, project_path: "e:/alpha/.worktrees/spare/" } });
  assert.equal((await sendCard(CARD, AT_IDLE, "the prompt", same.ports)).kind, "sent");
});

test("a terminal whose link is no longer empty refuses, for a ticket slot or a pull request slot", async () => {
  const slot = { repo: null, number: 41, source: "activity", pinned: false, at: 0 } as const;
  for (const link of [{ ticket: slot, pull_request: null, candidates: [] }, { ticket: null, pull_request: slot, candidates: [] }]) {
    const { ports: p, calls } = ports({ terminal: { ...IDLE, link } });
    const outcome = await sendCard(CARD, AT_IDLE, "the prompt", p);
    assert.deepEqual(outcome, { kind: "refused", reason: "target_busy", message: "claude-4 now holds a ticket or a pull request, so nothing was sent", focus: "target" });
    assert.deepEqual(calls, ["read t4"]);
  }
  const empty = ports({ terminal: { ...IDLE, link: { ticket: null, pull_request: null, candidates: [] } } });
  assert.equal((await sendCard(CARD, AT_IDLE, "the prompt", empty.ports)).kind, "sent");
});

test("a terminal that no longer runs an agent refuses, as the Send to list would no longer offer it", async () => {
  const { ports: p, calls } = ports({ terminal: { ...IDLE, run_kind: "powershell" } });
  assert.deepEqual(await sendCard(CARD, AT_IDLE, "the prompt", p), {
    kind: "refused",
    reason: "target_gone",
    message: "claude-4 no longer runs an agent, so nothing was sent",
    focus: "target",
  });
  assert.deepEqual(calls, ["read t4"]);
});

test("a taken or invalid branch refuses an idle terminal with focus on the Branch field, and a branch that can't be checked refuses too", async () => {
  const cases: [BranchUse | Error, string, "branch" | "target"][] = [
    ["taken", "The branch feat/1109-tracer is already used by a branch or a worktree, so nothing was sent", "branch"],
    ["invalid", "feat/1109-tracer isn't a valid branch name, so nothing was sent", "branch"],
    [new Error("git failed"), "Couldn't check the branch feat/1109-tracer, so nothing was sent", "target"],
  ];
  for (const [branch, message, focus] of cases) {
    const { ports: p, calls } = ports({ branch });
    const outcome = await sendCard(CARD, AT_IDLE, "the prompt", p);
    assert.equal(outcome.kind === "refused" && outcome.message === message && outcome.focus === focus, true, message);
    assert.deepEqual(calls, ["read t4", "branch E:/alpha/.worktrees/spare feat/1109-tracer"]);
  }
});

test("a prompt that can't be typed links nothing and says why", async () => {
  const { ports: p, calls } = ports({ submit: new Error("terminal t4 not found") });
  const outcome = await sendCard(CARD, AT_IDLE, "the prompt", p);
  assert.deepEqual(outcome, {
    kind: "refused",
    reason: "spawn_failed",
    message: "Couldn't type the prompt into claude-4 (terminal t4 not found), so nothing was sent",
    focus: "target",
  });
  assert.equal(calls.includes("link t4 #1109"), false);
});

test("a refused send to an idle terminal never tries another target: no folder check, fetch, worktree, prompt or link follows", async () => {
  const refusals: Fakes[] = [{ terminal: null }, { terminal: { ...IDLE, claude_status: "working" } }, { terminal: { ...IDLE, project_path: "E:/beta" } }, { branch: "taken" }];
  for (const fakes of refusals) {
    const { ports: p, calls } = ports(fakes);
    assert.equal((await sendCard(CARD, AT_IDLE, "the prompt", p)).kind, "refused");
    assert.deepEqual(calls.filter((c) => !ONLY_CHECKS.test(c)), [], JSON.stringify(fakes));
  }
});
