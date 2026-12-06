// Unit tests for the action card send flow (#1109, #1113, #1115): `sendCard` against in-memory fakes
// for every port, so the order of its steps, from the re-read of the card's repository on, and what
// it leaves undone after a refusal are visible.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { TerminalInfo, TerminalLink } from "../terminal/types.ts";
import { implementCard, pullRequest, recordingLinkPorts, reviewCard, ticket } from "../../test-support/actionCards.ts";
import type { CardEvent } from "./cardRecord.ts";
import { cardPrompt } from "./cardPrompt.ts";
import {
  confirmSend,
  sendCard,
  type BranchUse,
  type CardReread,
  type IdleTerminalTarget,
  type LaneTerminalTarget,
  type NewTerminalInFolderTarget,
  type NewWorktreeTarget,
  type SendPorts,
} from "./sendCard.ts";

const CARD = implementCard(1109, { title: "Tracer", branch: "feat/1109-tracer" });

const TARGET: NewWorktreeTarget = { kind: "new_worktree", projectPath: "E:/alpha", branch: "feat/1109-tracer", base: "master" };

const TERMINAL = { id: "t9", project_path: "E:/alpha/.worktrees/feat-1109-tracer" } as TerminalInfo;

/** An idle Claude Code terminal in a worktree of the project, with an empty link: what an idle terminal target names. */
const IDLE = { id: "t4", name: "claude-4", project_path: "E:/alpha/.worktrees/spare", run_kind: "claude", claude_status: "idle", link: null } as TerminalInfo;

interface Fakes {
  /** What the re-read of the card's repository finds, or its error; the card's own ticket or pull request, unchanged, when absent. */
  reread?: CardReread | Error;
  folder?: boolean | Error;
  branch?: BranchUse | Error;
  fetch?: Error;
  create?: Error;
  /** The error starting a new terminal in a folder meets. */
  spawn?: Error;
  /** The terminal the terminal read finds, null when it finds none, or the read's error. */
  terminal?: TerminalInfo | null | Error;
  submit?: Error;
  /** The error typing `/clear` meets; `submit` is the error any other prompt meets. */
  clear?: Error;
}

/**
 * Ports that record each call, in order, and answer as `fakes` says. Each card record event goes in
 * `events`, each with the call it came after, so the steps in `calls` read as before.
 */
function ports(fakes: Fakes = {}): { ports: SendPorts; calls: string[]; events: { event: CardEvent; after: string | undefined }[]; marked: string[] } {
  const calls: string[] = [];
  const events: { event: CardEvent; after: string | undefined }[] = [];
  /** Each card the send marked sent in the card store, as `<type> #<number>`. */
  const marked: string[] = [];
  const answer = <T>(value: T | Error | undefined, fallback: T): Promise<T> =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value === undefined ? fallback : value);
  return {
    calls,
    events,
    marked,
    ports: {
      recordCardEvent: (event) => void events.push({ event, after: calls[calls.length - 1] }),
      markSent: (key) => void marked.push(`${key.type} #${key.number}`),
      rereadRepo: (card) => (
        calls.push(`reread ${card.type} #${card.number}`),
        answer<CardReread>(
          fakes.reread,
          card.type === "implement"
            ? { type: "implement", ticket: ticket(card.number, { title: card.title, labels: [{ name: "ready-for-agent" }] }), viewer: "you", linkedTo: null }
            : { type: "review", pullRequest: pullRequest(card.number, { headRefOid: card.headSha }) },
        )
      ),
      repoExists: (path) => (calls.push(`folder ${path}`), answer(fakes.folder, true)),
      branchUse: (repoPath, branch) => (calls.push(`branch ${repoPath} ${branch}`), answer(fakes.branch, "free")),
      fetchBranch: (repoPath, branch) => (calls.push(`fetch ${repoPath} ${branch}`), answer(fakes.fetch, undefined)),
      createWorktree: (repoPath, request) => (
        calls.push(`create ${repoPath} ${request.branch} ${request.startPoint} ${request.terminalName} ${request.prompt}`),
        answer(fakes.create, { ...TERMINAL, name: request.terminalName })
      ),
      createTerminal: (folder, request) => (
        calls.push(`spawn ${folder} ${request.name} ${request.prompt}`),
        answer(fakes.spawn, { ...TERMINAL, id: "t8", project_path: folder, name: request.name })
      ),
      readTerminal: (id) => (calls.push(`read ${id}`), answer(fakes.terminal, IDLE)),
      submitPrompt: (terminalId, prompt) => (
        calls.push(`type ${terminalId} ${prompt}`),
        answer(prompt === "/clear" ? fakes.clear : fakes.submit, undefined)
      ),
      ...recordingLinkPorts(calls),
    },
  };
}

test("a send to a new worktree checks the folder and the branch, fetches, creates from origin with a terminal named wt-<branch>, then links the ticket", async () => {
  const { ports: p, calls } = ports();
  const outcome = await sendCard(CARD, TARGET, "the prompt", p);
  assert.deepEqual(outcome, { kind: "sent", target: "wt-feat/1109-tracer" });
  assert.deepEqual(calls, ["reread implement #1109", "folder E:/alpha",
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
  assert.deepEqual(calls, ["reread implement #1109", "folder E:/alpha", "branch E:/alpha feat/1109-tracer"]);
});

test("a branch name git refuses is refused the same way, with focus on the Branch field", async () => {
  const { ports: p, calls } = ports({ branch: "invalid" });
  const outcome = await sendCard(CARD, { ...TARGET, branch: "feat/a..b" }, "the prompt", p);
  assert.deepEqual(outcome, { kind: "refused", reason: "branch_taken", message: "feat/a..b isn't a valid branch name, so nothing was sent", focus: "branch" });
  assert.equal(calls.length, 3);
});

test("a missing project folder refuses before the branch is checked, with focus on the Send to list", async () => {
  for (const folder of [false, new Error("no such folder")]) {
    const { ports: p, calls } = ports({ folder });
    const outcome = await sendCard(CARD, TARGET, "the prompt", p);
    assert.deepEqual(outcome, { kind: "refused", reason: "target_gone", message: "The project folder E:/alpha is gone, so nothing was sent", focus: "target" });
    assert.deepEqual(calls, ["reread implement #1109", "folder E:/alpha"]);
  }
});

test("a branch that can't be checked refuses without fetching", async () => {
  const { ports: p, calls } = ports({ branch: new Error("git failed") });
  const outcome = await sendCard(CARD, TARGET, "the prompt", p);
  assert.deepEqual(outcome, { kind: "refused", reason: "target_gone", message: "Couldn't check the branch feat/1109-tracer, so nothing was sent", focus: "target" });
  assert.equal(calls.length, 3);
});

test("a failed fetch stops the send: no worktree, no terminal, no link", async () => {
  const { ports: p, calls } = ports({ fetch: new Error("Could not resolve host") });
  const outcome = await sendCard(CARD, TARGET, "the prompt", p);
  assert.deepEqual(outcome, { kind: "refused", reason: "fetch_failed", message: "Couldn't fetch origin, so nothing was sent", focus: "target" });
  assert.deepEqual(calls, ["reread implement #1109", "folder E:/alpha", "branch E:/alpha feat/1109-tracer", "fetch E:/alpha master"]);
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
  assert.equal(calls[4], "create E:/alpha feat/1109-tracer origin/master wt-feat/1109-tracer Implement it. Then stop. Do not merge. Done");
});

const AT_IDLE: IdleTerminalTarget = { kind: "idle_terminal", terminalId: "t4", name: "claude-4", folder: "E:/alpha/.worktrees/spare", branch: "feat/1109-tracer", base: "master" };

test("a send to an idle terminal re-reads it, checks the branch in its folder, types the prompt as one line, then links the ticket, creating and fetching nothing", async () => {
  const { ports: p, calls } = ports();
  const outcome = await sendCard(CARD, AT_IDLE, "Implement it.\r\n\nDo not merge.", p);
  assert.deepEqual(outcome, { kind: "sent", target: "claude-4" });
  assert.deepEqual(calls, ["reread implement #1109", "read t4", "branch E:/alpha/.worktrees/spare feat/1109-tracer", "type t4 Implement it. Do not merge.", "link t4 #1109"]);
});

/** The calls a refused send to `AT_IDLE` may make: the re-check reads, never a fetch, a worktree, a prompt or a link. */
const ONLY_CHECKS = /^(reread|read|branch) /;

test("a terminal that is gone, or terminals that can't be read, refuse after the read, with focus on the Send to list", async () => {
  for (const terminal of [null, new Error("backend gone")]) {
    const { ports: p, calls } = ports({ terminal });
    const outcome = await sendCard(CARD, AT_IDLE, "the prompt", p);
    assert.deepEqual(outcome, { kind: "refused", reason: "target_gone", message: "The terminal claude-4 is gone, so nothing was sent", focus: "target" });
    assert.deepEqual(calls, ["reread implement #1109", "read t4"]);
  }
});

test("a terminal that is no longer idle refuses with no settle wait, whatever it is doing now", async () => {
  for (const claude_status of ["working", "waiting", "exited", "starting", "unknown"] as const) {
    const { ports: p, calls } = ports({ terminal: { ...IDLE, claude_status } });
    const outcome = await sendCard(CARD, AT_IDLE, "the prompt", p);
    assert.deepEqual(outcome, { kind: "refused", reason: "target_busy", message: "claude-4 is no longer idle, so nothing was sent", focus: "target" }, claude_status);
    assert.deepEqual(calls, ["reread implement #1109", "read t4"]);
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
  assert.deepEqual(moved.calls, ["reread implement #1109", "read t4"]);
  const same = ports({ terminal: { ...IDLE, project_path: "e:/alpha/.worktrees/spare/" } });
  assert.equal((await sendCard(CARD, AT_IDLE, "the prompt", same.ports)).kind, "sent");
});

test("a terminal whose link is no longer empty refuses, for a ticket slot or a pull request slot", async () => {
  const slot = { repo: null, number: 41, source: "activity", pinned: false, at: 0 } as const;
  for (const link of [{ ticket: slot, pull_request: null, candidates: [] }, { ticket: null, pull_request: slot, candidates: [] }]) {
    const { ports: p, calls } = ports({ terminal: { ...IDLE, link } });
    const outcome = await sendCard(CARD, AT_IDLE, "the prompt", p);
    assert.deepEqual(outcome, { kind: "refused", reason: "target_busy", message: "claude-4 now holds a ticket or a pull request, so nothing was sent", focus: "target" });
    assert.deepEqual(calls, ["reread implement #1109", "read t4"]);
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
  assert.deepEqual(calls, ["reread implement #1109", "read t4"]);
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
    assert.deepEqual(calls, ["reread implement #1109", "read t4", "branch E:/alpha/.worktrees/spare feat/1109-tracer"]);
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

const REVIEW = reviewCard(574);
const LANE_TARGET: LaneTerminalTarget = { kind: "lane_terminal", terminalId: "t3", name: "claude-3", folder: "E:/alpha/.worktrees/feat-574" };

/** The Review card's lane link: ticket #573 and pull request #574. */
const LANE_LINK: TerminalLink = {
  ticket: { repo: null, number: 573, source: "launch", pinned: false, at: 1 },
  pull_request: { repo: null, number: 574, source: "branch", pinned: false, at: 2 },
  candidates: [],
};

/** The Review card's lane terminal as the read finds it: still idle in its folder, holding ticket #573 and pull request #574. */
const LANE = { id: "t3", name: "claude-3", project_path: "E:/alpha/.worktrees/feat-574", run_kind: "claude", claude_status: "idle", link: LANE_LINK } as TerminalInfo;

test("a Review send to the lane's own terminal re-reads it, types /clear, then the prompt as one line, then records the pull request reviewed at its head", async () => {
  const { ports: p, calls } = ports({ terminal: LANE });
  const outcome = await sendCard(REVIEW, LANE_TARGET, "/code-review\n574", p);
  assert.deepEqual(outcome, { kind: "sent", target: "claude-3" });
  assert.deepEqual(calls, ["reread review #574", "read t3", "type t3 /clear", "type t3 /code-review 574", "reviewed owner/repo#574 aaaaaaa"]);
});

test("a lane terminal that is gone, can't be read, or no longer runs Claude Code refuses as gone, typing and recording nothing", async () => {
  for (const [terminal, message] of [
    [null, "The terminal claude-3 is gone, so nothing was sent"],
    [new Error("list_terminals failed"), "The terminal claude-3 is gone, so nothing was sent"],
    [{ ...LANE, run_kind: "codex" }, "claude-3 no longer runs Claude Code, so nothing was sent"],
    [{ ...LANE, project_path: "E:/alpha/.worktrees/other" }, "claude-3 is no longer in E:/alpha/.worktrees/feat-574, so nothing was sent"],
  ] as const) {
    const { ports: p, calls } = ports({ terminal });
    assert.deepEqual(await sendCard(REVIEW, LANE_TARGET, "/code-review 574", p), { kind: "refused", reason: "target_gone", message, focus: "target" });
    assert.deepEqual(calls, ["reread review #574", "read t3"]);
  }
});

test("a lane terminal that is no longer idle, or whose link no longer holds the card's ticket and pull request, refuses as busy", async () => {
  const busy = "claude-3 is no longer idle, so nothing was sent";
  const moved = "claude-3 no longer holds #573 and PR #574, so nothing was sent";
  for (const [terminal, message] of [
    [{ ...LANE, claude_status: "working" }, busy],
    [{ ...LANE, claude_status: "waiting" }, busy],
    [{ ...LANE, claude_status: "exited" }, busy],
    [{ ...LANE, link: { ...LANE_LINK, ticket: { ...LANE_LINK.ticket!, number: 580 } } }, moved],
    [{ ...LANE, link: { ...LANE_LINK, pull_request: { ...LANE_LINK.pull_request!, number: 581 } } }, moved],
    [{ ...LANE, link: { ...LANE_LINK, pull_request: { ...LANE_LINK.pull_request!, repo: "other/tool" } } }, moved],
    [{ ...LANE, link: { ...LANE_LINK, pull_request: null } }, moved],
    [{ ...LANE, link: null }, moved],
  ] as const) {
    const { ports: p, calls } = ports({ terminal });
    assert.deepEqual(await sendCard(REVIEW, LANE_TARGET, "/code-review 574", p), { kind: "refused", reason: "target_busy", message, focus: "target" });
    assert.deepEqual(calls, ["reread review #574", "read t3"]);
  }
});

test("a lane terminal that can't take /clear or the prompt refuses and records no review", async () => {
  const cleared = ports({ terminal: LANE, clear: new Error("pty closed") });
  assert.deepEqual(await sendCard(REVIEW, LANE_TARGET, "/code-review 574", cleared.ports), {
    kind: "refused",
    reason: "spawn_failed",
    message: "Couldn't type /clear into claude-3 (pty closed), so nothing was sent",
    focus: "target",
  });
  assert.deepEqual(cleared.calls, ["reread review #574", "read t3", "type t3 /clear"]);
  const typed = ports({ terminal: LANE, submit: new Error("pty closed") });
  assert.deepEqual(await sendCard(REVIEW, LANE_TARGET, "/code-review 574", typed.ports), {
    kind: "refused",
    reason: "spawn_failed",
    message: "Couldn't type the prompt into claude-3 after /clear (pty closed), so nothing was sent",
    focus: "target",
  });
  assert.deepEqual(typed.calls, ["reread review #574", "read t3", "type t3 /clear", "type t3 /code-review 574"]);
});

test("a refused Review send never tries another target: no folder check, fetch, worktree, link or other terminal follows", async () => {
  const { ports: p, calls } = ports({ terminal: { ...LANE, claude_status: "working" } });
  await sendCard(REVIEW, LANE_TARGET, "/code-review 574", p);
  assert.deepEqual(calls, ["reread review #574", "read t3"]);
});

const IN_FOLDER: NewTerminalInFolderTarget = { kind: "new_terminal_in_folder", folder: "E:/alpha/.worktrees/feat-574" };

test("a Review send to a new terminal checks the folder, starts Claude Code there with the prompt as one line, links it to the ticket and the pull request, then records the review", async () => {
  const { ports: p, calls } = ports();
  const outcome = await sendCard(REVIEW, IN_FOLDER, "/code-review\n\n574", p);
  assert.deepEqual(outcome, { kind: "sent", target: "review-574" });
  assert.deepEqual(calls, ["reread review #574", "folder E:/alpha/.worktrees/feat-574",
    "spawn E:/alpha/.worktrees/feat-574 review-574 /code-review 574",
    "link t8 #573 PR #574",
    "reviewed owner/repo#574 aaaaaaa",
  ]);
});

test("a new terminal's folder that is gone refuses before anything starts: no terminal, link or review", async () => {
  for (const folder of [false, new Error("no such folder")]) {
    const { ports: p, calls } = ports({ folder });
    assert.deepEqual(await sendCard(REVIEW, IN_FOLDER, "/code-review 574", p), {
      kind: "refused",
      reason: "target_gone",
      message: "The folder E:/alpha/.worktrees/feat-574 is gone, so nothing was sent",
      focus: "target",
    });
    assert.deepEqual(calls, ["reread review #574", "folder E:/alpha/.worktrees/feat-574"]);
  }
});

test("a new terminal that fails to start links nothing, records no review and says why", async () => {
  const { ports: p, calls } = ports({ spawn: new Error("claude not found") });
  assert.deepEqual(await sendCard(REVIEW, IN_FOLDER, "/code-review 574", p), {
    kind: "refused",
    reason: "spawn_failed",
    message: "Couldn't start Claude Code in E:/alpha/.worktrees/feat-574 (claude not found), so nothing was sent",
    focus: "target",
  });
  assert.deepEqual(calls, ["reread review #574", "folder E:/alpha/.worktrees/feat-574", "spawn E:/alpha/.worktrees/feat-574 review-574 /code-review 574"]);
});

test("a new terminal keeps the repository of a ticket or pull request in another repository when it links them", async () => {
  const card = reviewCard(574, { lane: { ...REVIEW.lane, ticket: { repo: "owner/tickets", number: 12 } } });
  const { ports: p, calls } = ports();
  await sendCard(card, IN_FOLDER, "/code-review 574", p);
  assert.equal(calls[3], "link t8 owner/tickets#12 PR #574");
});

test("only a Review card sends to a new terminal in a folder", async () => {
  const { ports: p, calls } = ports();
  await assert.rejects(sendCard(CARD as never, IN_FOLDER as never, "the prompt", p));
  assert.deepEqual(calls, []);
});

/** The re-read of an Implement card's repository finding ticket #1109, ready for an agent, changed by `over`. */
const rereadTicket = (over: Parameters<typeof ticket>[1] = {}, more: Partial<Extract<CardReread, { type: "implement" }>> = {}): CardReread => ({
  type: "implement",
  ticket: ticket(1109, { title: "Tracer", labels: [{ name: "ready-for-agent" }], ...over }),
  viewer: "you",
  linkedTo: null,
  ...more,
});

test("every send re-reads the card's repository first, before any check of the target", async () => {
  for (const [card, target, first] of [
    [CARD, TARGET, "folder E:/alpha"],
    [CARD, AT_IDLE, "read t4"],
    [REVIEW, LANE_TARGET, "read t3"],
    [REVIEW, IN_FOLDER, "folder E:/alpha/.worktrees/feat-574"],
  ] as const) {
    const { ports: p, calls } = ports({ terminal: card.type === "review" ? LANE : undefined });
    const outcome = await sendCard(card as never, target as never, "the prompt", p);
    assert.equal(outcome.kind, "sent", target.kind);
    assert.deepEqual(calls.slice(0, 2), [`reread ${card.type} #${card.number}`, first], target.kind);
  }
});

test("an Implement card that no longer qualifies at the re-read sends nothing and says why, for each rule", async () => {
  const cases: [CardReread, string][] = [
    [rereadTicket({ state: "CLOSED" }), "#1109 was closed, so nothing was sent"],
    [rereadTicket({}, { ticket: null }), "#1109 is no longer open, so nothing was sent"],
    [rereadTicket({ assignees: [{ login: "someone" }] }), "#1109 is now assigned to someone, so nothing was sent"],
    [rereadTicket({ openBlockerCount: 1 }), "#1109 is now blocked, so nothing was sent"],
    [rereadTicket({ blockedBy: [{ number: 40, repoNwo: "", state: "OPEN" } as never] }), "#1109 is now blocked, so nothing was sent"],
    [rereadTicket({}, { linkedTo: "claude-7" }), "#1109 is now linked to claude-7, so nothing was sent"],
    [rereadTicket({ labels: [] }), "#1109 no longer has the ready-for-agent label, so nothing was sent"],
    [rereadTicket({ labels: [{ name: "ready-for-agent" }, { name: "wayfinder:map" }] }), "#1109 is now a Wayfinder ticket, so nothing was sent"],
    [rereadTicket({ subIssueCount: 2 }), "#1109 now has sub-issues, so nothing was sent"],
  ];
  for (const target of [TARGET, AT_IDLE]) {
    for (const [reread, message] of cases) {
      const { ports: p, calls } = ports({ reread });
      assert.deepEqual(await sendCard(CARD, target, "the prompt", p), { kind: "refused", reason: "no_longer_qualifies", message, focus: "target" }, message);
      assert.deepEqual(calls, ["reread implement #1109"], message);
    }
  }
});

test("an Implement card's ticket assigned to the operator, in any case, still qualifies", async () => {
  const { ports: p } = ports({ reread: rereadTicket({ assignees: [{ login: "You" }] }) });
  assert.equal((await sendCard(CARD, TARGET, "the prompt", p)).kind, "sent");
  const unknown = ports({ reread: rereadTicket({ assignees: [{ login: "you" }] }, { viewer: null }) });
  assert.equal((await sendCard(CARD, TARGET, "the prompt", unknown.ports)).kind, "refused");
});

test("an Implement card's ticket assigned to the operator and to someone else still qualifies, as Ready to start draws it", async () => {
  const { ports: p } = ports({ reread: rereadTicket({ assignees: [{ login: "someone" }, { login: "you" }] }) });
  assert.equal((await sendCard(CARD, TARGET, "the prompt", p)).kind, "sent");
});

test("an Implement card whose ticket was renamed still qualifies but changed: nothing is sent and the operator confirms again", async () => {
  for (const target of [TARGET, AT_IDLE]) {
    const { ports: p, calls } = ports({ reread: rereadTicket({ title: "Tracer, renamed" }) });
    assert.deepEqual(await sendCard(CARD, target, "the prompt", p), {
      kind: "changed",
      message: "#1109's title changed, so nothing was sent. Check the card and send again",
    });
    assert.deepEqual(calls, ["reread implement #1109"]);
  }
});

test("a Review card that no longer qualifies at the re-read sends nothing and says why, for each rule", async () => {
  const cases: [CardReread, string][] = [
    [{ type: "review", pullRequest: pullRequest(574, { state: "MERGED" }) }, "PR #574 was merged, so nothing was sent"],
    [{ type: "review", pullRequest: pullRequest(574, { state: "CLOSED" }) }, "PR #574 was closed, so nothing was sent"],
    [{ type: "review", pullRequest: pullRequest(574, { isDraft: true }) }, "PR #574 is now a draft, so nothing was sent"],
    [{ type: "review", pullRequest: pullRequest(574, { reviewDecision: "APPROVED" }) }, "PR #574 was approved, so nothing was sent"],
    [{ type: "review", pullRequest: pullRequest(574, { reviewDecision: "CHANGES_REQUESTED" }) }, "PR #574 has changes requested, so nothing was sent"],
    [{ type: "review", pullRequest: null }, "PR #574 is no longer on claude-3's lane, so nothing was sent"],
  ];
  for (const target of [LANE_TARGET, IN_FOLDER]) {
    for (const [reread, message] of cases) {
      const { ports: p, calls } = ports({ reread, terminal: LANE });
      assert.deepEqual(await sendCard(REVIEW, target, "/code-review 574", p), { kind: "refused", reason: "no_longer_qualifies", message, focus: "target" }, message);
      assert.deepEqual(calls, ["reread review #574"], message);
    }
  }
});

test("a Review card whose pull request moved its head still qualifies but changed: nothing is typed, started or recorded", async () => {
  for (const target of [LANE_TARGET, IN_FOLDER]) {
    const { ports: p, calls } = ports({ reread: { type: "review", pullRequest: pullRequest(574, { headRefOid: "b".repeat(40) }) }, terminal: LANE });
    assert.deepEqual(await sendCard(REVIEW, target, "/code-review 574", p), {
      kind: "changed",
      message: "PR #574 has new commits, so nothing was sent. Check the card and send again",
    });
    assert.deepEqual(calls, ["reread review #574"]);
  }
});

test("checks or a review comment that change without a new head leave a Review card as it was, so it sends", async () => {
  const reread: CardReread = { type: "review", pullRequest: pullRequest(574, { checks: { failing: 1, pending: 0, skipped: 0, passing: 3 }, reviewDecision: "REVIEW_REQUIRED" }) };
  const { ports: p } = ports({ reread, terminal: LANE });
  assert.equal((await sendCard(REVIEW, LANE_TARGET, "/code-review 574", p)).kind, "sent");
});

test("a re-read that fails sends nothing and checks no target", async () => {
  for (const [card, target, message] of [
    [CARD, TARGET, "Couldn't read #1109 from GitHub, so nothing was sent"],
    [CARD, AT_IDLE, "Couldn't read #1109 from GitHub, so nothing was sent"],
    [REVIEW, LANE_TARGET, "Couldn't read PR #574 from GitHub, so nothing was sent"],
    [REVIEW, IN_FOLDER, "Couldn't read PR #574 from GitHub, so nothing was sent"],
  ] as const) {
    const { ports: p, calls } = ports({ reread: new Error("gh: HTTP 502") });
    assert.deepEqual(await sendCard(card as never, target as never, "the prompt", p), { kind: "refused", reason: "fetch_failed", message, focus: "target" });
    assert.equal(calls.length, 1, target.kind);
  }
});

/** The card record events a send wrote, without the call each came after. */
const written = (events: { event: CardEvent }[]) => events.map((e) => e.event);
const ID = "00000000-0000-4000-8000-000000000001";
const IMPLEMENT = { card_id: ID, card_type: "implement", repo: "owner/repo", ticket: 1109 } as const;
const REVIEW_SUBJECT = { card_id: ID, card_type: "review", repo: "owner/repo", pull_request: 574, head_sha: "a".repeat(40) } as const;

test("a send records sent with its target kind and the prompt unedited, before it links the ticket", async () => {
  const card = { ...CARD, cardId: ID };
  const built = cardPrompt(card, TARGET, "new_worktree");
  const { ports: p, events } = ports();
  assert.equal((await sendCard(card, TARGET, built, p)).kind, "sent");
  assert.deepEqual(written(events), [{ ...IMPLEMENT, event: "sent", target_kind: "new_worktree", prompt_edited: false, edit_distance: 0, branch_renamed: false }]);
  assert.equal(events[0].after?.startsWith("create "), true, "recorded after the worktree started and before the link");
});

test("a send records how far the prompt was edited from the one the card builds, at most 2000 characters, and whether the branch was renamed", async () => {
  const card = { ...CARD, cardId: ID };
  const renamed: NewWorktreeTarget = { ...TARGET, branch: "feat/1109-mine" };
  const built = cardPrompt(card, renamed, "new_worktree");
  const sentWith = async (prompt: string, target: NewWorktreeTarget = renamed) => {
    const { ports: p, events } = ports();
    await sendCard(card, target, prompt, p);
    const [event] = written(events);
    return event.event === "sent" ? `${event.prompt_edited} ${event.edit_distance} ${event.branch_renamed}` : event.event;
  };
  assert.equal(await sentWith(built), "false 0 true");
  assert.equal(await sentWith(`${built} Keep it small.`), "true 15 true");
  // A line break goes as one space, so it counts as one.
  assert.equal(await sentWith(built.replace("Run the", "Run\n\nthe")), "false 0 true", "a run of line breaks where a space was is no edit");
  assert.equal(await sentWith(built.replace("Run the", "Runthe")), "true 1 true");
  assert.equal(await sentWith(built.replace("implement it", "implement it carefully")), "true 10 true");
  assert.equal(await sentWith("x".repeat(5000)), "true 2000 true");
  assert.equal(await sentWith(`${"y".repeat(2500)}${built}`), "true 2000 true");
  assert.equal(await sentWith(cardPrompt(card, TARGET, "new_worktree"), TARGET), "false 0 false");
});

test("a send to an idle terminal, the lane's terminal or a new terminal in its folder records sent with that target kind, before the link or the review", async () => {
  const card = { ...CARD, cardId: ID };
  const idle = ports();
  await sendCard(card, AT_IDLE, cardPrompt(card, AT_IDLE, "idle_terminal"), idle.ports);
  assert.deepEqual(written(idle.events), [{ ...IMPLEMENT, event: "sent", target_kind: "idle_terminal", prompt_edited: false, edit_distance: 0, branch_renamed: false }]);
  assert.equal(idle.events[0].after, "type t4 " + cardPrompt(card, AT_IDLE, "idle_terminal"));
  const review = { ...REVIEW, cardId: ID };
  const lane = ports({ terminal: LANE });
  await sendCard(review, LANE_TARGET, "/code-review 574 please", lane.ports);
  assert.deepEqual(written(lane.events), [{ ...REVIEW_SUBJECT, event: "sent", target_kind: "lane_terminal", prompt_edited: true, edit_distance: 7 }]);
  assert.equal(lane.events[0].after, "type t3 /code-review 574 please");
  const folder = ports();
  await sendCard(review, IN_FOLDER, cardPrompt(review), folder.ports);
  assert.deepEqual(written(folder.events), [{ ...REVIEW_SUBJECT, event: "sent", target_kind: "new_terminal_in_folder", prompt_edited: false, edit_distance: 0 }]);
  assert.equal(folder.events[0].after?.startsWith("spawn "), true);
});

test("a send that succeeds marks its card sent in the card store, for every target; a refused one marks nothing", async () => {
  const card = { ...CARD, cardId: ID };
  const review = { ...REVIEW, cardId: ID };
  const markedBy = async (send: (p: SendPorts) => Promise<unknown>, fakes: Fakes = {}) => {
    const { ports: p, marked } = ports(fakes);
    await send(p);
    return marked;
  };
  assert.deepEqual(await markedBy((p) => sendCard(card, TARGET, "the prompt", p)), ["implement #1109"]);
  assert.deepEqual(await markedBy((p) => sendCard(card, AT_IDLE, "the prompt", p)), ["implement #1109"]);
  assert.deepEqual(await markedBy((p) => sendCard(review, LANE_TARGET, "/code-review 574", p), { terminal: LANE }), ["review #574"]);
  assert.deepEqual(await markedBy((p) => sendCard(review, IN_FOLDER, "/code-review 574", p)), ["review #574"]);
  assert.deepEqual(await markedBy((p) => sendCard(card, TARGET, "the prompt", p), { branch: "taken" }), []);
  assert.deepEqual(await markedBy((p) => sendCard(review, IN_FOLDER, "/code-review 574", p), { spawn: new Error("no pty") }), []);
});

test("a refused send records refused with its reason, and a card whose data changed records refused as changed", async () => {
  const card = { ...CARD, cardId: ID };
  const review = { ...REVIEW, cardId: ID };
  const reasonOf = async (send: (p: SendPorts) => Promise<unknown>, fakes: Fakes) => {
    const { ports: p, events } = ports(fakes);
    await send(p);
    return written(events).map((e) => (e.event === "refused" ? e.reason : e.event)).join(" ");
  };
  const toWorktree = (p: SendPorts) => sendCard(card, TARGET, "the prompt", p);
  assert.equal(await reasonOf(toWorktree, { reread: new Error("offline") }), "fetch_failed");
  assert.equal(await reasonOf(toWorktree, { reread: rereadTicket({ state: "CLOSED" }) }), "no_longer_qualifies");
  assert.equal(await reasonOf(toWorktree, { reread: rereadTicket({ title: "Renamed" }) }), "changed");
  assert.equal(await reasonOf(toWorktree, { folder: false }), "target_gone");
  assert.equal(await reasonOf(toWorktree, { branch: "taken" }), "branch_taken");
  assert.equal(await reasonOf(toWorktree, { fetch: new Error("no network") }), "fetch_failed");
  assert.equal(await reasonOf(toWorktree, { create: new Error("no git") }), "spawn_failed");
  assert.equal(await reasonOf((p) => sendCard(card, AT_IDLE, "the prompt", p), { terminal: { ...IDLE, claude_status: "working" } }), "target_busy");
  assert.equal(await reasonOf((p) => sendCard(review, LANE_TARGET, "/code-review 574", p), { terminal: null }), "target_gone");
  assert.equal(await reasonOf((p) => sendCard(review, LANE_TARGET, "/code-review 574", p), { terminal: LANE, reread: { type: "review", pullRequest: pullRequest(574, { headRefOid: "b".repeat(40) }) } }), "changed");
  assert.equal(await reasonOf((p) => sendCard(review, IN_FOLDER, "/code-review 574", p), { spawn: new Error("no pty") }), "spawn_failed");
  const { ports: p, events } = ports({ branch: "taken" });
  await sendCard(card, TARGET, "the prompt", p);
  assert.deepEqual(written(events), [{ ...IMPLEMENT, event: "refused", reason: "branch_taken" }]);
});

test("Run opening the confirm row records confirmed with the target kind, and nothing else happens until Send", () => {
  const { ports: p, calls, events } = ports();
  confirmSend({ ...CARD, cardId: ID }, "idle_terminal", p);
  confirmSend({ ...REVIEW, cardId: ID }, "new_terminal_in_folder", p);
  assert.deepEqual(written(events), [
    { ...IMPLEMENT, event: "confirmed", target_kind: "idle_terminal" },
    { ...REVIEW_SUBJECT, event: "confirmed", target_kind: "new_terminal_in_folder" },
  ]);
  assert.deepEqual(calls, []);
});
