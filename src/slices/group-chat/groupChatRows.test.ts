/// <reference types="node" />
// The Group chats section's rows and a record tab's label, worked out from the rooms the room
// manager reports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupChatRows, handedOffStatus, ROOMS_LOADED, roomTabLabel, type GroupChatRow } from "./groupChatRows.ts";
import { isSamePath } from "../../utils/paths.ts";
import type { UnreadableRoom } from "./roomTypes.ts";
import { OPENING, rawRoom } from "./roomFixtures.ts";
import { parseRoom, type Room } from "./roomTypes.ts";

const FOLDER = "E:/Projects/alpha";
const HOUR = 60 * 60 * 1000;
const NOW = 1_764_460_800_000 + 10 * HOUR;

let ids = 0;
/** A room in `FOLDER` started `hoursAgo` before `NOW`, with `fields` over a running one in Proposals. */
function room(hoursAgo: number, fields: Record<string, unknown> = {}, folder = FOLDER): Room {
  ids += 1;
  const id = `0193d1f2-7a6b-4c8d-9e0f-${String(ids).padStart(12, "0")}`;
  return parseRoom({ ...rawRoom(OPENING, [], folder, id), createdAtMs: NOW - hoursAgo * HOUR, ...fields });
}

const roomRows = (rows: GroupChatRow[]) => rows.flatMap((row) => (row.kind === "room" ? [row] : []));

test("the selected folder's rooms are listed newest first, with the live room on top", () => {
  const older = room(5, { status: "stopped" });
  const live = room(9, { status: "paused", pauseReason: "operator" });
  const newer = room(1, { status: "discarded" });
  const elsewhere = room(0, { status: "stopped" }, "E:/Projects/beta");
  const rows = roomRows(groupChatRows([older, live, newer, elsewhere], [], FOLDER, NOW));
  assert.deepEqual(
    rows.map((row) => row.roomId),
    [live.id, newer.id, older.id],
  );
});

test("a folder's rooms are matched whatever the slashes and drive letter case of its path", () => {
  const listed = room(1, { status: "stopped" }, "e:\\Projects\\alpha\\");
  assert.equal(groupChatRows([listed], [], FOLDER, NOW).length, 1);
});

test("at most the newest 100 rooms are loaded", () => {
  const many = Array.from({ length: ROOMS_LOADED + 20 }, (_, i) => room(i + 1, { status: "stopped" }));
  const rows = roomRows(groupChatRows(many, [], FOLDER, NOW));
  assert.equal(rows.length, 100);
  assert.equal(rows[0].roomId, many[0].id);
  assert.equal(rows[99].roomId, many[99].id);
});

test("a row shows the problem on one line, when the room started and its spend", () => {
  const listed = room(3, {
    status: "stopped",
    setup: { problem: "Why is\nthe   build slow?", roundCap: 3 },
    seats: [
      { id: "seat-1", name: "Claude 1", cli: "claude", sessionId: null, spend: { inputTokens: 100, outputTokens: 20, costUsd: 1.25 } },
      { id: "seat-2", name: "Claude 2", cli: "claude", sessionId: null, spend: { inputTokens: 10, outputTokens: 5, costUsd: 0.5 } },
    ],
    synthesizer: { id: "synthesizer", name: "Synthesizer", cli: "claude", sessionId: null, spend: { inputTokens: 1, outputTokens: 1, costUsd: 0.25 } },
  });
  const [row] = roomRows(groupChatRows([listed], [], FOLDER, NOW));
  assert.equal(row.problem, "Why is the build slow?");
  assert.equal(row.started, "3h ago");
  assert.equal(row.spend, "$2.00");
});

test("an unpriced seat's tokens show beside the dollars", () => {
  const listed = room(1, {
    status: "stopped",
    seats: [
      { id: "seat-1", name: "Claude", cli: "claude", sessionId: null, spend: { inputTokens: 10, outputTokens: 2, costUsd: 0.5 } },
      { id: "seat-2", name: "Codex", cli: "codex", sessionId: null, spend: { inputTokens: 1000, outputTokens: 200, costUsd: null } },
    ],
  });
  const [row] = roomRows(groupChatRows([listed], [], FOLDER, NOW));
  assert.equal(row.spend, "$0.50 · 1,200 tokens unpriced");
});

test("a priced seat's runs that used tokens but came to $0 show as unpriced tokens beside its dollars", () => {
  const listed = room(1, {
    status: "stopped",
    seats: [
      {
        id: "seat-1",
        name: "OpenCode",
        cli: "opencode",
        sessionId: null,
        spend: { inputTokens: 3000, outputTokens: 300, costUsd: 0.3, unpricedInputTokens: 2000, unpricedOutputTokens: 200 },
      },
    ],
  });
  const [row] = roomRows(groupChatRows([listed], [], FOLDER, NOW));
  assert.equal(row.spend, "$0.30 · 2,200 tokens unpriced");
});

test("each status reads as in the spec's table for the section", () => {
  const cases: [Record<string, unknown>, string, string][] = [
    [{ status: "running", phase: "proposals", round: 0 }, "Proposals", "orb"],
    [{ status: "running", phase: "opening", round: 0 }, "Opening", "orb"],
    [{ status: "running", phase: "review", round: 2, setup: { problem: "p", roundCap: 3 } }, "Round 2 of 3 · Review", "orb"],
    [{ status: "running", phase: "synthesis", round: 1, setup: { problem: "p", roundCap: 3 } }, "Round 1 of 3 · Synthesis", "orb"],
    [{ status: "running", phase: "deadlock", round: 3, setup: { problem: "p", roundCap: 3 } }, "Deadlock summary", "orb"],
    [{ status: "paused", pauseReason: "operator" }, "Paused by you", "muted"],
    [{ status: "paused", pauseReason: "budget", waiting: { reason: "budgetReached", sinceMs: 1 } }, "Paused: budget reached", "waiting"],
    [{ status: "atTheGate", waiting: { reason: "consensusGate", sinceMs: 1 } }, "Consensus reached: approve the plan", "waiting"],
    [{ status: "running", stopping: true }, "Stopping…", "muted"],
    [{ status: "stopped" }, "Stopped", "none"],
    [{ status: "planSaved" }, "Plan saved", "none"],
    [{ status: "discarded" }, "Discarded", "none"],
  ];
  for (const [fields, status, mark] of cases) {
    const [row] = roomRows(groupChatRows([room(1, fields)], [], FOLDER, NOW));
    assert.equal(row.status, status, JSON.stringify(fields));
    assert.equal(row.mark, mark, JSON.stringify(fields));
  }
});

test("a room that can't be read shows as Couldn't be read, after the readable rooms, in its own folder", () => {
  const stopped = room(1, { status: "stopped" });
  const mine: UnreadableRoom = { id: "0193d1f2-7a6b-4c8d-9e0f-aaaaaaaaaaaa", folder: "C:/Quay2/group-chat/a", projectFolder: "E:\\Projects\\alpha", reason: "Its state file is damaged" };
  const theirs: UnreadableRoom = { ...mine, id: "0193d1f2-7a6b-4c8d-9e0f-bbbbbbbbbbbb", projectFolder: "E:/Projects/beta" };
  const rows = groupChatRows([stopped], [mine, theirs], FOLDER, NOW);
  assert.equal(rows.length, 2);
  const last = rows[1];
  assert.equal(last.kind, "unreadable");
  if (last.kind !== "unreadable") return;
  assert.equal(last.status, "Couldn't be read");
  assert.equal(last.roomId, mine.id);
  assert.equal(last.folder, mine.folder);
});

test("a room that can't be read and whose folder is unknown shows in every folder", () => {
  const unknown: UnreadableRoom = { id: "0193d1f2-7a6b-4c8d-9e0f-cccccccccccc", folder: "C:/Quay2/group-chat/c", projectFolder: null, reason: "damaged" };
  assert.equal(groupChatRows([], [unknown], FOLDER, NOW).length, 1);
  assert.equal(groupChatRows([], [unknown], "E:/Projects/beta", NOW).length, 1);
});

test("a room that can't be read and whose folder is unknown says so; one whose folder is known doesn't", () => {
  const unknown: UnreadableRoom = { id: "0193d1f2-7a6b-4c8d-9e0f-cccccccccccc", folder: "C:/Quay2/group-chat/c", projectFolder: null, reason: "damaged" };
  for (const folder of [FOLDER, "E:/Projects/beta"]) {
    const [row] = groupChatRows([], [unknown], folder, NOW);
    assert.equal(row.kind === "unreadable" && row.project, "Project unknown", folder);
  }
  const known: UnreadableRoom = { ...unknown, id: "0193d1f2-7a6b-4c8d-9e0f-dddddddddddd", projectFolder: "E:/Projects/beta" };
  const [row] = groupChatRows([], [known], "E:/Projects/beta", NOW);
  assert.equal(row.kind === "unreadable" && row.project, null);
  assert.equal(groupChatRows([], [known], FOLDER, NOW).length, 0, "it shows only under its own folder");
});

test("each row has a key of its own", () => {
  const rows = groupChatRows([room(1, { status: "stopped" }), room(2, { status: "stopped" })], [], FOLDER, NOW);
  assert.equal(new Set(rows.map((row) => row.key)).size, 2);
});

test("a record's tab shows its status after the label; a live room's tab doesn't", () => {
  assert.equal(roomTabLabel(room(1, { status: "stopped" })), "Group chat · Stopped");
  assert.equal(roomTabLabel(room(1, { status: "planSaved" })), "Group chat · Plan saved");
  assert.equal(roomTabLabel(room(1, { status: "discarded" })), "Group chat · Discarded");
  assert.equal(roomTabLabel(room(1, { status: "running" })), "Group chat");
  assert.equal(roomTabLabel(room(1, { status: "atTheGate" })), "Group chat");
  const handoff = { atMs: NOW, target: { kind: "workOrders", workOrderIds: ["wo-1"] } };
  assert.equal(roomTabLabel(room(1, { status: "handedOff", handoff })), "Group chat · Handed off", "a tab's label leaves the target to its Handed off to line");
});

test("a Handed off room's row reads Handed off and its target: the open terminal's name, a closed terminal, or work orders", () => {
  const toTerminal = { atMs: NOW, target: { kind: "terminal", terminalId: "term-7", seatId: "synthesizer", resumed: true } };
  const toWorkOrders = { atMs: NOW, target: { kind: "workOrders", workOrderIds: ["wo-1", "wo-2"] } };
  const open = new Map([["term-7", "Claude · plan"]]);
  const table: [string, Record<string, unknown> | null, ReadonlyMap<string, string>, string][] = [
    ["to a terminal that is open", toTerminal, open, "Handed off · Claude · plan"],
    ["to a terminal that has since closed", toTerminal, new Map(), "Handed off · a closed terminal"],
    ["to work orders", toWorkOrders, open, "Handed off · work orders"],
    ["with no handoff recorded", null, open, "Handed off"],
  ];
  for (const [name, handoff, names, status] of table) {
    const handedOff = room(1, { status: "handedOff", handoff });
    assert.equal(handedOffStatus(handedOff, (id) => names.get(id) ?? null), status, name);
    const [row] = roomRows(groupChatRows([handedOff], [], FOLDER, NOW, (id) => names.get(id) ?? null));
    assert.deepEqual([row.status, row.mark], [status, "none"], `the row, ${name}`);
  }
});

const WORKTREE = "E:/Projects/alpha/.wt/fix";
const OTHER_WORKTREE = "E:/Projects/alpha/.wt/docs";
/** The Projects panel showing alpha with `worktrees`, and no other project. */
const showing = (...worktrees: string[]) => (project: string) => (isSamePath(project, FOLDER) ? [FOLDER, ...worktrees] : null);
const removedRow = (rows: GroupChatRow[], id: string) => roomRows(rows).find((row) => row.roomId === id);

test("a room of a removed worktree is listed under its project, marked with the worktree's folder, and nowhere else", () => {
  const removed = room(2, { status: "stopped", projectFolder: FOLDER }, WORKTREE);
  const shown = showing(OTHER_WORKTREE);
  const row = removedRow(groupChatRows([removed], [], FOLDER, NOW, undefined, shown), removed.id);
  assert.equal(row?.removedWorktree, WORKTREE);
  assert.equal(groupChatRows([removed], [], WORKTREE, NOW, undefined, shown).length, 1, "its own folder still lists it, as today");
  assert.equal(groupChatRows([removed], [], OTHER_WORKTREE, NOW, undefined, shown).length, 0);
  assert.equal(groupChatRows([removed], [], "E:/Projects/beta", NOW, undefined, shown).length, 0);
});

test("a project's own rooms and a shown worktree's rooms carry no removed-worktree mark", () => {
  const own = room(1, { status: "stopped", projectFolder: FOLDER });
  const [row] = roomRows(groupChatRows([own], [], FOLDER, NOW, undefined, showing()));
  assert.equal(row.removedWorktree, null);
});

test("while its worktree is shown, a room is listed under the worktree and not under the project", () => {
  const inWorktree = room(2, { status: "stopped", projectFolder: FOLDER }, WORKTREE);
  const shown = showing(WORKTREE);
  assert.equal(groupChatRows([inWorktree], [], FOLDER, NOW, undefined, shown).length, 0);
  const [row] = roomRows(groupChatRows([inWorktree], [], WORKTREE, NOW, undefined, shown));
  assert.equal(row.roomId, inWorktree.id);
  assert.equal(row.removedWorktree, null);
});

test("a removed worktree's room is not listed under the project before the project's worktrees are known", () => {
  const inWorktree = room(2, { status: "stopped", projectFolder: FOLDER }, WORKTREE);
  assert.equal(groupChatRows([inWorktree], [], FOLDER, NOW, undefined, () => null).length, 0);
});

test("a removed project's rooms are listed as before: only under their own folder", () => {
  const beta = "E:/Projects/beta";
  const inBeta = room(2, { status: "stopped", projectFolder: beta }, beta);
  const inBetaWorktree = room(3, { status: "stopped", projectFolder: beta }, `${beta}/.wt/x`);
  const shown = showing();
  assert.equal(groupChatRows([inBeta, inBetaWorktree], [], beta, NOW, undefined, shown).length, 1);
  assert.equal(groupChatRows([inBeta, inBetaWorktree], [], FOLDER, NOW, undefined, shown).length, 0);
});

test("a room saved before rooms recorded a project stays under its own folder", () => {
  const old = room(2, { status: "stopped" }, WORKTREE);
  assert.equal(old.projectFolder, null);
  assert.equal(groupChatRows([old], [], FOLDER, NOW, undefined, showing()).length, 0);
});

test("a removed worktree's rooms sort with the project's own, newest first, under the same cap", () => {
  const own = room(3, { status: "stopped", projectFolder: FOLDER });
  const removed = room(1, { status: "stopped", projectFolder: "e:\\Projects\\alpha\\" }, WORKTREE);
  const live = room(9, { status: "paused", pauseReason: "operator" });
  const rows = roomRows(groupChatRows([own, removed, live], [], FOLDER, NOW, undefined, showing()));
  assert.deepEqual(rows.map((row) => row.roomId), [live.id, removed.id, own.id]);

  const many = Array.from({ length: ROOMS_LOADED }, (_, i) => room(i + 2, { status: "stopped" }));
  const capped = roomRows(groupChatRows([...many, removed], [], FOLDER, NOW, undefined, showing()));
  assert.equal(capped.length, ROOMS_LOADED);
  assert.equal(capped[0].roomId, removed.id);
});

test("a live room in a worktree the Projects panel hasn't listed yet is not taken for a removed worktree's", () => {
  const live = room(1, { status: "running", projectFolder: FOLDER }, WORKTREE);
  assert.equal(groupChatRows([live], [], FOLDER, NOW, undefined, showing()).length, 0);
  assert.equal(groupChatRows([live], [], WORKTREE, NOW, undefined, showing()).length, 1);
});
