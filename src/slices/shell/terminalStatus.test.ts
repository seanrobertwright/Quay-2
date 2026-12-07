// Unit tests for the module bar's terminal status list (#633): the dot each terminal status
// takes, the rows in the Projects panel's order, and the cap that keeps urgent terminals shown.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { TerminalInfo, ClaudeStatus } from "../terminal/types.ts";
import type { Project } from "../workspace/types.ts";
import type { GitWorktree } from "../git/types.ts";
import type { AttentionItem } from "../attention/attentionQueue.ts";
import { waitingTerminals, capStatusRows, dotStatus, fitStatusRows, nextWaitingTerminal, prevWaitingTerminal, statusListHeight, statusRows, type StatusRow } from "./terminalStatus.ts";
import { secondaryWorktrees } from "../workspace/projectFolder.ts";

const term = (id: string, project_path: string, claude_status: ClaudeStatus = "idle"): TerminalInfo => ({
  id,
  name: id,
  project_path,
  run_kind: "claude",
  permission_mode: "normal",
  live_mode: "normal",
  claude_status,
  auto_approved_count: 0,
});
const project = (path: string, name: string): Project => ({ path, name, terminal_ids: [] });
const worktree = (path: string, is_main = false): GitWorktree => ({
  path,
  head: "abc",
  branch: "refs/heads/x",
  is_main,
  is_bare: false,
  is_locked: false,
});

test("each terminal status takes one of four dots", () => {
  const cases: [ClaudeStatus, string][] = [
    ["working", "working"],
    ["starting", "working"],
    ["waiting", "waiting"],
    ["idle", "idle"],
    ["unknown", "idle"],
    ["exited", "exited"],
  ];
  for (const [status, dot] of cases) assert.equal(dotStatus(term("a", "C:/a", status)), dot, status);
});

test("rows follow the Projects panel: each project's terminals, then its worktrees', then other terminals", () => {
  const projects = [project("C:/alpha", "alpha"), project("C:/beta", "beta")];
  const worktrees = { "C:/alpha": [worktree("C:/alpha", true), worktree("C:/alpha/.wt/one")] };
  const terminals = [
    term("orphan", "D:/elsewhere"),
    term("b1", "C:/beta"),
    term("wt1", "C:/alpha/.wt/one"),
    term("a1", "C:/alpha"),
    term("nested", "C:/alpha/sub"),
    term("a2", "C:/alpha"),
  ];
  const rows = statusRows(terminals, projects, worktrees);
  assert.deepEqual(
    rows.map((r) => [r.terminal.id, r.projectName]),
    [
      ["a1", "alpha"],
      ["a2", "alpha"],
      ["wt1", "alpha"],
      ["nested", "alpha"],
      ["b1", "beta"],
      ["orphan", "Other Terminals"],
    ],
  );
  // Rows of one project share a group, so the list can put the gap between projects.
  assert.equal(new Set(rows.slice(0, 4).map((r) => r.group)).size, 1);
  assert.notEqual(rows[3].group, rows[4].group);
  assert.notEqual(rows[4].group, rows[5].group);
});

test("a project registered inside another keeps its own terminals", () => {
  const projects = [project("C:/alpha", "alpha"), project("C:/alpha/sub", "sub")];
  const terminals = [term("s1", "C:/alpha/sub"), term("a1", "C:/alpha"), term("deep", "C:/alpha/sub/x")];
  const rows = statusRows(terminals, projects, {});
  assert.deepEqual(
    rows.map((r) => [r.terminal.id, r.projectName]),
    [
      ["a1", "alpha"],
      ["s1", "sub"],
      ["deep", "sub"],
    ],
  );
});

const rowsOf = (statuses: ClaudeStatus[]): StatusRow[] =>
  statusRows(
    statuses.map((s, i) => term(`t${i}`, "C:/p", s)),
    [project("C:/p", "p")],
    {},
  );
const ids = (rows: StatusRow[]) => rows.map((r) => r.terminal.id);

test("at or below the cap every row shows in order and nothing is hidden", () => {
  const rows = rowsOf(["idle", "waiting", "working", "exited"]);
  assert.deepEqual(capStatusRows(rows, 4), { rows, hidden: 0 });
});

test("below the cap a status change never reorders the rows", () => {
  const before = capStatusRows(rowsOf(["idle", "idle", "idle"]), 12);
  const after = capStatusRows(rowsOf(["idle", "idle", "waiting"]), 12);
  assert.deepEqual(ids(before.rows), ids(after.rows));
});

test("past the cap waiting and exited terminals always get a row and the rest fill in order", () => {
  // Six terminals and a cap of four: three rows and the +N row. t4 waits and t5 exited.
  const capped = capStatusRows(rowsOf(["idle", "working", "idle", "idle", "waiting", "exited"]), 4);
  assert.deepEqual(ids(capped.rows), ["t0", "t4", "t5"]);
  assert.equal(capped.hidden, 3);
});

test("past the cap with more urgent terminals than rows, the first urgent ones show", () => {
  const capped = capStatusRows(rowsOf(["idle", "waiting", "exited", "waiting", "waiting"]), 3);
  assert.deepEqual(ids(capped.rows), ["t1", "t2"]);
  assert.equal(capped.hidden, 3);
});

test("the list is padding plus 24 px per row, the +N row included, plus 6 px per project gap", () => {
  const rows = [
    ...statusRows([term("a", "C:/p")], [project("C:/p", "p")], {}),
    ...statusRows([term("b", "C:/q")], [project("C:/q", "q")], {}),
  ];
  assert.equal(statusListHeight(rows, 0), 8 + 2 * 24 + 6);
  assert.equal(statusListHeight(rows, 3), 8 + 3 * 24 + 6);
});

test("a short window shows fewer rows, keeping waiting terminals, and never less than the +N row", () => {
  const rows = rowsOf(Array.from({ length: 20 }, (_, i) => (i === 19 ? "waiting" : "idle")));
  assert.equal(fitStatusRows(rows, null).rows.length, 11);
  const short = fitStatusRows(rows, 8 + 5 * 24);
  assert.equal(short.rows.length, 4);
  assert.equal(short.hidden, 16);
  assert.ok(ids(short.rows).includes("t19"));
  const none = fitStatusRows(rows, 0);
  assert.deepEqual(none, { rows: [], hidden: 20 });
});

test("a terminal with a permission request waiting shows the amber waiting dot whatever its status", () => {
  const terminals = [term("asks", "C:/a", "working"), term("quiet", "C:/a", "working")];
  const rows = statusRows(terminals, [project("C:/a", "A")], {}, new Map([["asks", "blocked"]]));
  assert.deepEqual(rows.map((r) => [r.terminal.id, r.status]), [
    ["asks", "waiting"],
    ["quiet", "working"],
  ]);
});

test("a project that is itself a linked worktree lists each terminal once, in order", () => {
  const projects = [project("C:/linked", "linked"), project("C:/beta", "beta")];
  const worktrees = {
    "C:/linked": [worktree("C:/main"), worktree("C:/linked"), worktree("C:/linked/.wt/two")],
  };
  const terminals = [term("l1", "C:/linked"), term("w1", "C:/linked/.wt/two"), term("l2", "C:/linked"), term("b1", "C:/beta")];
  const rows = statusRows(terminals, projects, worktrees);
  assert.deepEqual(
    rows.map((r) => r.terminal.id),
    ["l1", "l2", "w1", "b1"],
  );
  assert.equal(rows.length, terminals.length);
});

test("a project's secondary worktrees leave out the main one and its own folder", () => {
  const wts = [worktree("C:/main", true), worktree("C:/linked"), worktree("C:/linked/.wt/two")];
  assert.deepEqual(secondaryWorktrees("C:/linked", wts).map((w) => w.path), ["C:/linked/.wt/two"]);
  assert.deepEqual(secondaryWorktrees("C:/main", wts).map((w) => w.path), ["C:/linked", "C:/linked/.wt/two"]);
});

const ready = (terminalId: string): AttentionItem => ({ kind: "ready", terminalId, project: "C:/a", waitingSince: 1 });

test("each waiting terminal is at its most urgent item's level, and a request with no terminal counts for none", () => {
  const waiting = waitingTerminals([
    ready("both"),
    { kind: "permission", requestId: "r1", terminalId: "both", project: "C:/a", tool: "Bash", waitingSince: 1 },
    { kind: "permission", requestId: "r2", terminalId: null, project: null, tool: "Bash", waitingSince: 2 },
    { kind: "blocked", terminalId: "asks", project: "C:/a", tool: null, waitingSince: 3 },
    ready("done"),
  ]);
  assert.deepEqual([...waiting].sort(), [["asks", "blocked"], ["both", "blocked"], ["done", "ready"]]);
});

test("a ready terminal shows the plain ready dot, apart from a blocked one's haloed waiting dot", () => {
  const terminals = [term("done", "C:/a", "idle"), term("asks", "C:/a", "waiting"), term("other", "C:/a", "working")];
  const items: AttentionItem[] = [ready("done"), { kind: "blocked", terminalId: "asks", project: "C:/a", tool: null, waitingSince: 1 }];
  const statuses = statusRows(terminals, [project("C:/a", "A")], {}, waitingTerminals(items)).map((r) => r.status);
  assert.deepEqual(statuses, ["ready", "waiting", "working"]);
});

test("next and prev waiting visit blocked terminals before ready ones, wrapping", () => {
  const terminals = [term("r1", "C:/a"), term("b1", "C:/a"), term("w", "C:/a", "working"), term("r2", "C:/a"), term("b2", "C:/a")];
  const levels = new Map([["r1", "ready"], ["b1", "blocked"], ["r2", "ready"], ["b2", "blocked"]] as const);
  const rows = statusRows(terminals, [project("C:/a", "A")], {}, levels);
  // The order is b1, b2, r1, r2
  assert.equal(nextWaitingTerminal(rows, null), "b1");
  assert.equal(nextWaitingTerminal(rows, "b1"), "b2");
  assert.equal(nextWaitingTerminal(rows, "b2"), "r1");
  assert.equal(nextWaitingTerminal(rows, "r2"), "b1");
  // From a terminal that is not waiting: the next blocked row after it in the list
  assert.equal(nextWaitingTerminal(rows, "w"), "b2");
  assert.equal(prevWaitingTerminal(rows, null), "b2");
  assert.equal(prevWaitingTerminal(rows, "r1"), "b2");
  assert.equal(prevWaitingTerminal(rows, "b1"), "r2");
});

test("past the cap, waiting and exited rows show first, then ready ones, then the rest", () => {
  const rows = rowsOf(["idle", "idle", "idle", "idle", "waiting", "idle", "idle"]);
  rows[2].status = "ready";
  rows[5].status = "ready";
  const { rows: shown, hidden } = capStatusRows(rows, 4);
  assert.deepEqual(ids(shown), ["t2", "t4", "t5"]);
  assert.equal(hidden, 4);
});

test("the next waiting terminal is the first waiting row after the selected one, wrapping, else none", () => {
  const terminals = [term("a", "C:/a", "waiting"), term("b", "C:/a", "idle"), term("c", "C:/a", "waiting"), term("d", "C:/a")];
  const rows = statusRows(terminals, [project("C:/a", "A")], {});
  assert.equal(nextWaitingTerminal(rows, null), "a");
  assert.equal(nextWaitingTerminal(rows, "a"), "c");
  assert.equal(nextWaitingTerminal(rows, "b"), "c");
  assert.equal(nextWaitingTerminal(rows, "c"), "a");
  assert.equal(nextWaitingTerminal(rows, "gone"), "a");
  assert.equal(nextWaitingTerminal(statusRows([term("x", "C:/a")], [project("C:/a", "A")], {}), null), null);
});

test("the previous waiting terminal is the first waiting row before the selected one, wrapping, else none", () => {
  const terminals = [term("a", "C:/a", "waiting"), term("b", "C:/a", "idle"), term("c", "C:/a", "waiting"), term("d", "C:/a")];
  const rows = statusRows(terminals, [project("C:/a", "A")], {});
  assert.equal(prevWaitingTerminal(rows, null), "c");
  assert.equal(prevWaitingTerminal(rows, "c"), "a");
  assert.equal(prevWaitingTerminal(rows, "b"), "a");
  assert.equal(prevWaitingTerminal(rows, "a"), "c");
  assert.equal(prevWaitingTerminal(rows, "d"), "c");
  assert.equal(prevWaitingTerminal(rows, "gone"), "c");
  assert.equal(prevWaitingTerminal(statusRows([term("x", "C:/a")], [project("C:/a", "A")], {}), null), null);
});

test("a waiting Group chat room has no dot in the status list, and Next Waiting Terminal passes it by", () => {
  const terminals = [term("done", "C:/a", "idle"), term("other", "C:/a", "working")];
  const items: AttentionItem[] = [
    { kind: "room", roomId: "room-1", folder: "C:/a", reason: "consensusGate", waitingSince: 0 },
    ready("done"),
  ];
  const waiting = waitingTerminals(items);
  assert.deepEqual([...waiting], [["done", "ready"]]);
  const rows = statusRows(terminals, [project("C:/a", "A")], {}, waiting);
  assert.deepEqual(rows.map((r) => r.status), ["ready", "working"]);
  assert.equal(nextWaitingTerminal(rows, null), "done");
});

test("the day's spend alert gives no terminal a dot", () => {
  const items: AttentionItem[] = [
    { kind: "spend", day: "2026-12-05", spentUsd: 12, limitUsd: 10, waitingSince: 0 },
    ready("done"),
  ];
  assert.deepEqual([...waitingTerminals(items)], [["done", "ready"]]);
});

test("a hidden project's terminals, its worktrees' and those inside it leave the list, and come back when it is shown (P21)", () => {
  const visible = project("C:/alpha", "alpha");
  const hidden = { ...project("C:/beta", "beta"), hidden: true };
  const worktrees = { "C:/beta": [worktree("C:/beta", true), worktree("D:/wt/beta-one")] };
  const terminals = [
    term("a1", "C:/alpha"),
    term("b1", "C:/beta", "exited"),
    term("bwt", "D:/wt/beta-one", "exited"),
    term("bsub", "C:/beta/sub", "exited"),
    term("bwtsub", "D:/wt/beta-one/sub", "exited"),
    term("orphan", "E:/elsewhere"),
  ];
  const ids = (projects: Project[]) => statusRows(terminals, projects, worktrees).map((r) => r.terminal.id);
  assert.deepEqual(ids([visible, hidden]), ["a1", "orphan"], "not listed, and not under Other Terminals either");
  assert.deepEqual(ids([visible, { ...hidden, hidden: false }]), ["a1", "b1", "bwt", "bsub", "bwtsub", "orphan"]);
});
