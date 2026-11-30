/// <reference types="node" />
// The attention queue lists an agent from its terminal's status (#877), with only Tauri's `invoke`
// and events faked: it says what the terminal says, whatever turn events arrive, and a webview
// reload keeps each item's waiting time.
import { fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, Fragment, type FC } from "react";
import type { TerminalInfo } from "../terminal/types.ts";
import { terminalInfo } from "../companion/fixtures/companionFixtures.ts";
import { emit, mount, redraw, unmount } from "../surface/fixtures/surfaceFixtures.ts";
import type { AttentionItem } from "./attentionQueue.ts";

const { useAttentionQueue } = await import("./useAttentionQueue.ts");

beforeEach(() => fakeInvoke(async (cmd) => (cmd === "get_pending_permissions" ? [] : null)));
afterEach(unmount);

let items: AttentionItem[] = [];
// Read through a call, so an assertion on `items` does not narrow later reads
const current = (): AttentionItem[] => items;
const Queue: FC<{ terminals: TerminalInfo[] }> = ({ terminals }) => {
  items = useAttentionQueue(terminals).items;
  return createElement(Fragment);
};

const claude = (claude_status: TerminalInfo["claude_status"], status_since: number): TerminalInfo => ({
  ...terminalInfo("t1", "E:/alpha"),
  claude_status,
  status_since,
});
const queue = (terminal: TerminalInfo) => createElement(Queue, { terminals: [terminal] });

test("a fresh agent reading Ready is listed from when it went Ready, leaves while it works, and is back once Ready", async () => {
  await mount(queue(claude("idle", 100)));
  assert.deepEqual(current(), [{ kind: "ready", terminalId: "t1", project: "E:/alpha", waitingSince: 100 }]);

  await redraw(queue(claude("working", 200)));
  assert.deepEqual(current(), []);

  await redraw(queue(claude("idle", 300)));
  assert.deepEqual(current().map((item) => [item.kind, item.waitingSince]), [["ready", 300]]);
});

test("turn events alone list nothing and take nothing away: the status decides", async () => {
  await mount(queue(claude("working", 100)));
  await emit("bridge-event", { type: "turn.completed", tag: "t1", data: {} });
  assert.deepEqual(current(), []);

  await redraw(queue(claude("idle", 200)));
  await emit("bridge-event", { type: "turn.started", tag: "t1", data: {} });
  assert.deepEqual(current().map((item) => item.kind), ["ready"]);
});

test("a webview reload lists the same items with the same waiting time", async () => {
  await mount(queue(claude("waiting", 100)));
  const before = current();
  await unmount();

  await mount(queue(claude("waiting", 100)));
  assert.deepEqual(current(), before);
  assert.deepEqual(current().map((item) => [item.kind, item.waitingSince]), [["blocked", 100]]);
});
