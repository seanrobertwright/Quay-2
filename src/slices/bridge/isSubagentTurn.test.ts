// Unit tests for isSubagentTurn (#1179): a subagent's turn event, which the frontend never takes
// for the terminal's own turn, is a turn event with an agentId or one the backend marks with
// subagentTurn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isSubagentTurn, type Envelope } from "./useBridgeEvents.ts";

const envelope = (type: string, data: Record<string, unknown>): Envelope => ({
  v: 1,
  boot: "boot",
  seq: 1,
  ts: 0,
  sessionId: "session",
  tag: "term-1",
  type,
  data,
});

test("a turn event with an agentId is a subagent's turn", () => {
  assert.ok(isSubagentTurn(envelope("turn.started", { prompt: "Sleep", agentId: "a1b2" })));
  assert.ok(isSubagentTurn(envelope("turn.completed", { answer: "DONE", agentId: "a1b2" })));
});

test("a turn the backend marks with subagentTurn is a subagent's turn", () => {
  assert.ok(isSubagentTurn(envelope("turn.started", { prompt: "Sleep", subagentTurn: true })));
});

test("the main agent's turns and every other event are not", () => {
  assert.ok(!isSubagentTurn(envelope("turn.started", { prompt: "Do the thing" })));
  assert.ok(!isSubagentTurn(envelope("turn.completed", { answer: "Done" })));
  assert.ok(!isSubagentTurn(envelope("turn.started", { prompt: "Do the thing", subagentTurn: false })));
  assert.ok(!isSubagentTurn(envelope("tool.started", { tool: "Bash", agentId: "a1b2" })));
  assert.ok(!isSubagentTurn(envelope("tool.started", { tool: "Bash", subagentTurn: true })));
});
