// Unit tests for reading terminal link signals (#637) from an agent's tool calls, a terminal's
// launch facts and its branch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { branchSignals, branchTicket, launchSignals, toolCallActivity } from "./linkSignals.ts";
import { applyLinkSignal } from "./terminalLink.ts";
import type { TerminalLink } from "../terminal/types.ts";

const call = (command: string, result = "", ok = true) => ({ command, result, ok });

test("gh pr create ignores a pull request URL whose number is not a real one", () => {
  const activity = toolCallActivity(call("gh pr create --fill", "https://github.com/seanrobertwright/Quay-2/pull/0\n"), 500);
  assert.deepEqual(activity.signals, []);
});

test("gh pr create links the pull request whose URL its result prints", () => {
  const activity = toolCallActivity(
    call('git push -u origin ticket-637 && gh pr create --fill --base master', "Creating pull request\nhttps://github.com/seanrobertwright/Quay-2/pull/659\n"),
    500,
  );
  assert.deepEqual(activity.signals, [
    { slot: "pull_request", source: "activity", options: [{ repo: "seanrobertwright/Quay-2", number: 659 }], at: 500 },
  ]);
  assert.equal(activity.folder, null);
});

test("a pull request URL in any other command's result is never read", () => {
  const url = "https://github.com/seanrobertwright/Quay-2/pull/659";
  assert.deepEqual(toolCallActivity(call(`echo ${url}`, url), 1).signals, []);
  assert.deepEqual(toolCallActivity(call("gh pr list", `#659 ${url}`), 1).signals, []);
  assert.deepEqual(toolCallActivity(call("", url), 1).signals, []);
});

test("gh pr checkout N links that pull request, in the repository -R names", () => {
  assert.deepEqual(toolCallActivity(call("gh pr checkout 641"), 7).signals, [
    { slot: "pull_request", source: "activity", options: [{ repo: null, number: 641 }], at: 7 },
  ]);
  assert.deepEqual(toolCallActivity(call("gh pr checkout -R seanrobertwright/AI-WS-SDK 12"), 7).signals, [
    { slot: "pull_request", source: "activity", options: [{ repo: "seanrobertwright/AI-WS-SDK", number: 12 }], at: 7 },
  ]);
  assert.deepEqual(toolCallActivity(call("gh pr checkout https://github.com/seanrobertwright/Quay-2/pull/641"), 7).signals, [
    { slot: "pull_request", source: "activity", options: [{ repo: "seanrobertwright/Quay-2", number: 641 }], at: 7 },
  ]);
});

test("gh issue edit N --add-assignee links that ticket; other issue edits do not", () => {
  assert.deepEqual(toolCallActivity(call('gh issue edit 637 --add-assignee "@me"'), 7).signals, [
    { slot: "ticket", source: "activity", options: [{ repo: null, number: 637 }], at: 7 },
  ]);
  assert.deepEqual(toolCallActivity(call("gh issue edit 637 --add-label bug"), 7).signals, []);
  assert.deepEqual(toolCallActivity(call("gh issue edit --repo seanrobertwright/AI-WS-SDK 5 --add-assignee me"), 7).signals, [
    { slot: "ticket", source: "activity", options: [{ repo: "seanrobertwright/AI-WS-SDK", number: 5 }], at: 7 },
  ]);
});

test("a call that failed or was denied gives no signal", () => {
  assert.deepEqual(toolCallActivity(call("gh pr checkout 641", "no such pull request", false), 7).signals, []);
});

test("a number that is not a positive whole number is not read as a ticket", () => {
  assert.deepEqual(toolCallActivity(call("gh pr checkout 0"), 7).signals, []);
  assert.deepEqual(toolCallActivity(call("gh pr checkout feature-branch"), 7).signals, []);
  assert.deepEqual(toolCallActivity(call("gh issue edit 1e3 --add-assignee me"), 7).signals, []);
});

test("git worktree add moves the terminal's folder to the new worktree, with the branch -b names", () => {
  const added = toolCallActivity(call("git worktree add -b ticket-637 .wt/ticket-637 master"), 7);
  assert.equal(added.folder, ".wt/ticket-637");
  assert.equal(added.branch, "ticket-637");
  const existing = toolCallActivity(call('git -C "E:/Projects/Quay2" worktree add E:/Projects/Quay2/.wt/x feat/issue-12'), 7);
  assert.equal(existing.folder, "E:/Projects/Quay2/.wt/x");
  assert.equal(existing.branch, null, "a branch checked out, not created, is read from the worktree list");
});

test("cd moves the terminal's folder; the last move in a command line wins", () => {
  assert.equal(toolCallActivity(call('cd "E:/Projects/Quay2/.wt/ticket-637" && git status'), 7).folder, "E:/Projects/Quay2/.wt/ticket-637");
  assert.equal(toolCallActivity(call("cd a; cd b"), 7).folder, "b");
  assert.equal(toolCallActivity(call("cd"), 7).folder, null);
});

test("an Archon run gives its ticket input and the working path its result reports", () => {
  const run = toolCallActivity(
    call(
      'archon workflow run "seanrobertwright/lril-sdlc:implement" --cwd E:/Projects/Quay2 --input ticket="637" --input pr=true',
      'Run started\n{"run_id":"84a5","working_path":"C:/Users/me/.archon/worktrees/ticket-637"}',
    ),
    7,
  );
  assert.deepEqual(run.signals, [{ slot: "ticket", source: "activity", options: [{ repo: null, number: 637 }], at: 7 }]);
  assert.equal(run.folder, "C:/Users/me/.archon/worktrees/ticket-637");
  assert.deepEqual(toolCallActivity(call("archon workflow run x --input ticket=abc"), 7).signals, []);
});

// What Archon 0.20.2's `archon workflow run` printed when it refused a start, captured on 2026-12-25
// with the project renamed to owner/repo and the long messages cut.
const REFUSED_COMMAND = "archon workflow run --workflow=no-such-zz --project=owner/repo --input=ticket=1407 --message=--dry-run";
/** With `--json`, on stdout. */
const REFUSED_JSON = `{
  "ok": false,
  "refusal": {
    "code": "unknown_workflow",
    "message": "Project owner/repo cannot start it: workflow 'no-such-zz' is not in this project.",
    "receiptId": "6900d26b-6931-4338-8a4c-fad45002d11d"
  }
}`;
/** Without `--json`, on stderr, after a log line Archon prints at warn. */
const REFUSED_TEXT = `{"level":40,"time":1798197983367,"pid":58356,"module":"workflow.include-expander","msg":"include.workflow_level_fields_dropped"}
Error: Project owner/repo cannot start it: workflow 'no-such-zz' is not in this project.`;
const TICKET_1407 = [{ slot: "ticket", source: "activity", options: [{ repo: null, number: 1407 }], at: 7 }];

test("an Archon run that Archon refused gives no ticket and no folder, in JSON or text, whole or cut by head (#1434)", () => {
  for (const [command, result] of [
    [`${REFUSED_COMMAND} --json | head`, REFUSED_JSON],
    [`${REFUSED_COMMAND} --json`, JSON.stringify(JSON.parse(REFUSED_JSON))],
    [`${REFUSED_COMMAND} --json | head -3`, REFUSED_JSON.split("\n").slice(0, 3).join("\n")],
    [`${REFUSED_COMMAND} 2>&1 | head`, REFUSED_TEXT],
    // `ok` after another key, and a nested `ok` that is not the refusal's own
    [`${REFUSED_COMMAND} --json`, '{"refusal":{"code":"unknown_workflow","checks":[{"ok":true}]},"ok":false}'],
    [`${REFUSED_COMMAND} --json | head`, '{\n  "refusal": {\n    "checks": [\n      {\n        "ok": true\n      }\n    ]\n  },\n  "ok": false\n}'],
    // A missing input's refusal says how to pass it, on a line of its own
    [REFUSED_COMMAND, "Error: Missing ticket.\nPass each with --input ticket=<value>, or --input-file <name>=<path> for a file's content"],
    // As the PowerShell tool shows a native command's stderr, and in colour
    [`${REFUSED_COMMAND} 2>&1 | Select-Object -First 5`, "archon.exe : Error: Project owner/repo cannot start it."],
    [REFUSED_COMMAND, "\u001b[31mError: Project owner/repo cannot start it.\u001b[39m"],
  ]) {
    const refused = toolCallActivity(call(command, result), 7);
    assert.deepEqual(refused, { signals: [], folder: null, branch: null }, result);
  }
});

test("an Archon run that started, was queued or recorded still gives its ticket and folder, though its run later prints an error (#1434)", () => {
  for (const result of [
    "Started workflow run 84a5\nWorkflow: implement\nFollow it: archon workflow logs 84a5 --follow\nError: node build failed",
    "Queued workflow run 84a5 behind the runs holding its slot\nWorkflow: implement",
    "Start recorded; it waits for its host to prepare it.\nWorkflow: implement",
    '{"ok":true,"result":{"runId":"84a5","checks":[{"ok":false}],"working_path":"C:/w/ticket-1407"}}',
    '{\n  "result": {\n    "checks": [\n      {\n        "ok": false\n      }\n    ]\n  },\n  "ok": true\n}',
    // The end of a followed run, cut by tail, and of a started run's JSON
    "[build] compiling\n[build] 3 errors\nError: node build failed",
    '        "ok": false\n      }\n    ]\n  }\n}',
  ]) {
    assert.deepEqual(toolCallActivity(call(`${REFUSED_COMMAND} --json`, result), 7).signals, TICKET_1407, result);
  }
  const started = toolCallActivity(call(REFUSED_COMMAND, '{"ok":true,"result":{"runId":"84a5","working_path":"C:/w/ticket-1407"}}'), 7);
  assert.equal(started.folder, "C:/w/ticket-1407");
});

test("an Archon run whose result shows neither a start nor a refusal keeps its ticket signal (#1434)", () => {
  assert.deepEqual(toolCallActivity(call(`${REFUSED_COMMAND} --json | head -1`, "{"), 7).signals, TICKET_1407);
  assert.deepEqual(toolCallActivity(call(`${REFUSED_COMMAND} | head`, ""), 7).signals, TICKET_1407);
});

test("a refused Archon run on a command line leaves its gh and cd commands as they read (#1434)", () => {
  const line = toolCallActivity(call(`cd E:/p && gh pr checkout 12 && ${REFUSED_COMMAND} --json`, REFUSED_JSON), 7);
  assert.deepEqual(line.signals, [{ slot: "pull_request", source: "activity", options: [{ repo: null, number: 12 }], at: 7 }]);
  assert.equal(line.folder, "E:/p");
});

test("Archon's output is no refusal while another command's comes first, or two runs share it (#1434)", () => {
  const before = toolCallActivity(call(`node build.js; ${REFUSED_COMMAND}`, "built in 3 s\nError: Project owner/repo cannot start it."), 7);
  assert.deepEqual(before.signals, TICKET_1407);
  const two = toolCallActivity(call(`${REFUSED_COMMAND}; archon workflow run --workflow=x --project=owner/repo --input ticket=11`, REFUSED_TEXT), 7);
  assert.deepEqual(
    two.signals.map((signal) => signal.options),
    [[{ repo: null, number: 1407 }], [{ repo: null, number: 11 }]],
    "which run was refused cannot be told",
  );
});

test("a ticket-N or feat/issue-N branch names its ticket, and other branches name none", () => {
  assert.equal(branchTicket("ticket-637"), 637);
  assert.equal(branchTicket("feat/issue-12"), 12);
  assert.equal(branchTicket("master"), null);
  assert.equal(branchTicket("ticket-637-wip"), null);
  assert.equal(branchTicket("feat/issue-0"), null);
});

test("a branch gives its ticket and every open pull request whose head branch it is", () => {
  const prs = [
    { number: 658, headRefName: "ticket-636" },
    { number: 660, headRefName: "ticket-637" },
    { number: 661, headRefName: "ticket-637" },
  ];
  assert.deepEqual(branchSignals("ticket-637", prs, "branch", 9), [
    { slot: "ticket", source: "branch", options: [{ repo: null, number: 637 }], at: 9 },
    { slot: "pull_request", source: "branch", options: [{ repo: null, number: 660 }, { repo: null, number: 661 }], at: 9 },
  ]);
  assert.deepEqual(branchSignals("spike", prs, "activity", 9), [
    { slot: "pull_request", source: "activity", options: [], at: 9 },
  ]);
});

test("an Archon terminal's ticket input is a launch fact", () => {
  assert.deepEqual(
    launchSignals({ command_text: 'archon workflow run "x" --cwd "E:/p" --input ticket="637" --input pr="true"' }, 3),
    [{ slot: "ticket", source: "launch", options: [{ repo: null, number: 637 }], at: 3 }],
  );
  assert.deepEqual(
    launchSignals({ archon_launch: { inputs: [{ key: "ticket", value: "637" }, { key: "pr", value: "true" }] } }, 3),
    [{ slot: "ticket", source: "launch", options: [{ repo: null, number: 637 }], at: 3 }],
  );
  assert.deepEqual(launchSignals({ command_text: "npm run dev" }, 3), []);
  assert.deepEqual(launchSignals({ command_text: null, ticket: 12 }, 3), [
    { slot: "ticket", source: "launch", options: [{ repo: null, number: 12 }], at: 3 },
  ]);
});

test("a launch that carries a ticket and a pull request gives both as launch facts, and they fill both slots of a new terminal at once", () => {
  const signals = launchSignals({ ticket: { repo: "owner/tickets", number: 573 }, pull_request: { repo: null, number: 574 } }, 4);
  assert.deepEqual(signals, [
    { slot: "ticket", source: "launch", options: [{ repo: "owner/tickets", number: 573 }], at: 4 },
    { slot: "pull_request", source: "launch", options: [{ repo: null, number: 574 }], at: 4 },
  ]);
  const ctx = { ownRepo: "owner/repo", repos: ["owner/repo", "owner/tickets"] };
  const link = signals.reduce((acc: TerminalLink | null, signal) => applyLinkSignal(acc, signal, ctx), null);
  assert.deepEqual(link, {
    ticket: { repo: "owner/tickets", number: 573, source: "launch", pinned: false, at: 4 },
    pull_request: { repo: null, number: 574, source: "launch", pinned: false, at: 4 },
    candidates: [],
  });
  // A branch read later is weaker than the launch, so it moves neither slot.
  const later = branchSignals("ticket-580", [{ number: 581, headRefName: "ticket-580" }], "branch", 9).reduce(
    (acc: TerminalLink, signal) => applyLinkSignal(acc, signal, ctx),
    link!,
  );
  assert.deepEqual(later, link);
  assert.deepEqual(launchSignals({ pull_request: { repo: null, number: 574 } }, 4), [
    { slot: "pull_request", source: "launch", options: [{ repo: null, number: 574 }], at: 4 },
  ]);
});
