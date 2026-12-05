// Unit tests for the Visual Diff & File Changes drawer's file-change list (#1027): each edit or
// write tool call is one change, whether the bridge has sent its started event, its finished
// event, or both.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Envelope } from "./useBridgeEvents.ts";
import { fileChangesFrom } from "./diffUtils.ts";

let seq = 0;
const event = (tag: string, type: string, ts: number, data: Record<string, unknown>): Envelope => ({
  v: 1,
  boot: "boot",
  seq: ++seq,
  ts,
  sessionId: "session",
  tag,
  type,
  data,
});

const editInput = { file_path: "E:/repo/src/a.ts", old_string: "one\ntwo", new_string: "one\nTWO\nthree" };

test("a started and a finished event for one edit are one change", () => {
  // The bridge hands events newest first, and pairing copies the input onto the finished event.
  const events = [
    event("term-a", "tool.finished", 2_000, { tool: "Edit", toolUseId: "t1", input: editInput, status: "ok" }),
    event("term-a", "tool.started", 1_000, { tool: "Edit", toolUseId: "t1", input: editInput }),
  ];

  const changes = fileChangesFrom(events);

  assert.equal(changes.length, 1);
  assert.equal(changes[0].filePath, "E:/repo/src/a.ts");
  assert.equal(changes[0].fileName, "a.ts");
  assert.equal(changes[0].tool, "Edit");
  assert.equal(changes[0].terminalId, "term-a");
  assert.equal(changes[0].ts, 2_000);
  assert.equal(changes[0].additions, 2);
  assert.equal(changes[0].deletions, 1);
});

test("two different edits to the same file are two changes", () => {
  const second = { file_path: "E:/repo/src/a.ts", old_string: "three", new_string: "" };
  const events = [
    event("term-a", "tool.finished", 4_000, { tool: "Edit", toolUseId: "t2", input: second, status: "ok" }),
    event("term-a", "tool.started", 3_000, { tool: "Edit", toolUseId: "t2", input: second }),
    event("term-a", "tool.finished", 2_000, { tool: "Edit", toolUseId: "t1", input: editInput, status: "ok" }),
    event("term-a", "tool.started", 1_000, { tool: "Edit", toolUseId: "t1", input: editInput }),
  ];

  const changes = fileChangesFrom(events);

  assert.deepEqual(
    changes.map((c) => [c.filePath, c.ts, c.additions, c.deletions]),
    [
      ["E:/repo/src/a.ts", 4_000, 0, 1],
      ["E:/repo/src/a.ts", 2_000, 2, 1],
    ],
  );
  assert.notEqual(changes[0].id, changes[1].id);
});

test("an edit whose tool call failed is not a change", () => {
  // A finished event says how the call ended in `status`; anything but "ok" is a failure.
  const events = [
    event("term-a", "tool.finished", 2_000, { tool: "Edit", toolUseId: "t1", input: editInput, text: "no match", status: "error" }),
    event("term-a", "tool.started", 1_000, { tool: "Edit", toolUseId: "t1", input: editInput }),
  ];

  assert.deepEqual(fileChangesFrom(events), []);
});

test("an edit still in flight is a change from its started event", () => {
  const events = [event("term-a", "tool.started", 1_000, { tool: "Write", toolUseId: "t1", input: { file_path: "notes.md", content: "a\nb" } })];

  const changes = fileChangesFrom(events);

  assert.deepEqual(
    changes.map((c) => [c.filePath, c.tool, c.ts, c.additions, c.content]),
    [["notes.md", "Write", 1_000, 2, "a\nb"]],
  );
});

test("each terminal's edits are listed once under that terminal, even when tool use ids repeat across terminals", () => {
  const other = { file_path: "E:/wt/b.ts", old_string: "x", new_string: "y" };
  const events = [
    event("term-b", "tool.finished", 4_000, { tool: "Edit", toolUseId: "t1", input: other, status: "ok" }),
    event("term-a", "tool.finished", 3_000, { tool: "Edit", toolUseId: "t1", input: editInput, status: "ok" }),
    event("term-b", "tool.started", 2_000, { tool: "Edit", toolUseId: "t1", input: other }),
    event("term-a", "tool.started", 1_000, { tool: "Edit", toolUseId: "t1", input: editInput }),
    event("term-a", "turn.completed", 5_000, { answer: "done", input: editInput }),
  ];

  const changes = fileChangesFrom(events);

  assert.deepEqual(
    changes.filter((c) => c.terminalId === "term-a").map((c) => c.filePath),
    ["E:/repo/src/a.ts"],
  );
  assert.deepEqual(
    changes.filter((c) => c.terminalId === "term-b").map((c) => c.filePath),
    ["E:/wt/b.ts"],
  );
});
