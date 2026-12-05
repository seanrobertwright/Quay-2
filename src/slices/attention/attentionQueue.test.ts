/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyAttentionEvent,
  attentionItemKey,
  attentionItems,
  attentionLevel,
  droppedPermissionCount,
  emptyAttentionQueue,
  latestPermission,
  pendingPermissionIds,
  type AttentionEvent,
  type AttentionQueue,
  type QueuedRoom,
  type QueuedTerminal,
  type TerminalAttentionItem,
  undeliveredAnswer,
  waitedLabel,
} from "./attentionQueue.ts";

const asking = (at: number, ...surfaces: [terminalId: string, surfaceId: string, order: number][]): AttentionEvent => ({
  type: "surfacesAsking",
  surfaces: surfaces.map(([terminalId, surfaceId, order]) => ({ terminalId, surfaceId, order, tool: "quay_ask", project: "E:/proj" })),
  at,
});

/** The queue's items beside `terminals` and `rooms`, none unless given. */
const listed = (queue: AttentionQueue, terminals: readonly QueuedTerminal[] = [], rooms: readonly QueuedRoom[] = []) =>
  attentionItems(queue, terminals, rooms);

/** The queue's items, all of which belong to a terminal while no room is given. */
const terminalItems = (queue: AttentionQueue) =>
  listed(queue).filter((item): item is TerminalAttentionItem => item.kind !== "room");

/** The queue after `events`, applied in order to a new, empty queue. */
const run = (...events: AttentionEvent[]): AttentionQueue =>
  events.reduce(applyAttentionEvent, emptyAttentionQueue);

const requested = (requestId: string, terminalId: string | null, at: number, tool = "Bash"): AttentionEvent => ({
  type: "permissionRequested",
  request: { requestId, terminalId, project: "E:/proj", tool },
  at,
});

test("a new queue holds nothing", () => {
  assert.deepEqual(listed(emptyAttentionQueue), []);
});

test("a permission request waits in the queue with its terminal, project, tool and time", () => {
  assert.deepEqual(listed(run(requested("req-1", "term-a", 100, "Write"))), [
    {
      kind: "permission",
      requestId: "req-1",
      terminalId: "term-a",
      project: "E:/proj",
      tool: "Write",
      waitingSince: 100,
    },
  ]);
});

test("resolving a permission request clears only that request", () => {
  const queue = run(
    requested("req-1", "term-a", 100),
    requested("req-2", "term-a", 200),
    { type: "permissionResolved", requestId: "req-1" }
  );
  assert.deepEqual(
    listed(queue).map((item) => item.kind === "permission" && item.requestId),
    ["req-2"]
  );
});

/** An agent terminal reading `claude_status` since `status_since`. */
const agent = (
  id: string,
  claude_status: QueuedTerminal["claude_status"],
  status_since: number,
  more: Partial<QueuedTerminal> = {}
): QueuedTerminal => ({ id, project_path: "E:/proj", run_kind: "claude", claude_status, status_since, current_tool: null, ...more });

/** Each item as `kind:key`, for asserting on order: the request id, the surface or the terminal. */
const keys = (queue: AttentionQueue, terminals: readonly QueuedTerminal[] = [], rooms: readonly QueuedRoom[] = []): string[] =>
  listed(queue, terminals, rooms).map((item) => {
    if (item.kind === "permission") return `permission:${item.requestId}`;
    if (item.kind === "room") return `room:${item.roomId}`;
    if (item.kind === "spend") return `spend:${item.day}`;
    if (item.kind === "surface") return `surface:${item.terminalId}/${item.surfaceId}`;
    return `${item.kind}:${item.terminalId}`;
  });

test("an agent terminal reading Ready waits as a ready item from when it went Ready, though it never finished a turn", () => {
  assert.deepEqual(listed(emptyAttentionQueue, [agent("term-a", "idle", 100)]), [
    { kind: "ready", terminalId: "term-a", project: "E:/proj", waitingSince: 100 },
  ]);
});

test("an agent terminal reading Waiting with no request or surface of its own waits as a blocked item with its tool", () => {
  assert.deepEqual(listed(emptyAttentionQueue, [agent("term-a", "waiting", 100, { current_tool: "AskUserQuestion" })]), [
    { kind: "blocked", terminalId: "term-a", project: "E:/proj", tool: "AskUserQuestion", waitingSince: 100 },
  ]);
});

test("a starting, working, exited or Unknown agent and a shell make no item", () => {
  const terminals = [
    agent("starting", "starting", 1),
    agent("working", "working", 1),
    agent("exited", "exited", 1),
    agent("unknown", "unknown", 1),
    agent("shell", "idle", 1, { run_kind: "powershell" }),
  ];
  assert.deepEqual(listed(emptyAttentionQueue, terminals), []);
});

test("a terminal's permission request or asking surface stands for it, and its status item is back once they settle", () => {
  const terminals = [agent("term-a", "waiting", 50), agent("term-b", "idle", 60)];
  const held = run(requested("req-1", "term-a", 100), asking(110, ["term-b", "ask_1", 1]));
  assert.deepEqual(keys(held, terminals), ["permission:req-1", "surface:term-b/ask_1"]);
  const settled = run(
    requested("req-1", "term-a", 100),
    asking(110, ["term-b", "ask_1", 1]),
    { type: "permissionResolved", requestId: "req-1" },
    asking(120)
  );
  assert.deepEqual(keys(settled, terminals), ["blocked:term-a", "ready:term-b"]);
});

test("blocked items come before ready ones, each oldest first, across kinds", () => {
  const queue = run(requested("req-late", "term-a", 300), asking(250, ["term-s", "ask_1", 1]), requested("req-early", "term-c", 50));
  const terminals = [
    agent("term-r-new", "idle", 40),
    agent("term-b", "waiting", 200),
    agent("term-r-old", "idle", 10),
  ];
  assert.deepEqual(keys(queue, terminals), [
    "permission:req-early",
    "blocked:term-b",
    "surface:term-s/ask_1",
    "permission:req-late",
    "ready:term-r-old",
    "ready:term-r-new",
  ]);
});

test("a terminal's status moving on takes its item with it", () => {
  assert.deepEqual(keys(emptyAttentionQueue, [agent("term-a", "working", 300)]), []);
});

test("the backend's pending permissions rebuild the queue after a webview reload, keeping requests already queued", () => {
  const queue = run(requested("req-live", "term-a", 100), {
    type: "pendingPermissionsLoaded",
    requests: [
      { requestId: "req-live", terminalId: "term-a", project: "E:/proj", tool: "Bash" },
      { requestId: "req-old", terminalId: "term-b", project: null, tool: "Write" },
    ],
    at: 500,
  });
  assert.deepEqual(listed(queue), [
    { kind: "permission", requestId: "req-live", terminalId: "term-a", project: "E:/proj", tool: "Bash", waitingSince: 100 },
    { kind: "permission", requestId: "req-old", terminalId: "term-b", project: null, tool: "Write", waitingSince: 500 },
  ]);
});

test("a request heard twice stays one item that keeps its original waiting time", () => {
  const queue = run(requested("req-1", "term-a", 100), requested("req-1", "term-a", 400));
  assert.deepEqual(
    listed(queue).map((item) => item.waitingSince),
    [100]
  );
});

test("an item queued before its terminal was known takes the terminal's project once it is", () => {
  const queue = run(
    {
      type: "pendingPermissionsLoaded",
      requests: [{ requestId: "req-old", terminalId: "term-b", project: null, tool: "Write" }],
      at: 500,
    },
    {
      type: "terminalsKnown",
      terminals: [
        { terminalId: "term-b", project: "E:/b" },
      ],
    }
  );
  assert.deepEqual(listed(queue), [
    { kind: "permission", requestId: "req-old", terminalId: "term-b", project: "E:/b", tool: "Write", waitingSince: 500 },
  ]);
});

test("a known terminal leaves an item's project as it was when the item already had one", () => {
  const queue = run(requested("req-1", "term-a", 100), {
    type: "terminalsKnown",
    terminals: [{ terminalId: "term-a", project: "E:/moved" }],
  });
  assert.deepEqual(
    terminalItems(queue).map((item) => item.project),
    ["E:/proj"]
  );
});

test("a queued request carries the tool's input and the agent's reason", () => {
  const queue = run({
    type: "permissionRequested",
    request: {
      requestId: "req-1",
      terminalId: "term-a",
      project: "E:/proj",
      tool: "Bash",
      input: { command: "rm -rf dist" },
      reason: "clean the build",
    },
    at: 100,
  });
  assert.deepEqual(listed(queue), [
    {
      kind: "permission",
      requestId: "req-1",
      terminalId: "term-a",
      project: "E:/proj",
      tool: "Bash",
      input: { command: "rm -rf dist" },
      reason: "clean the build",
      waitingSince: 100,
    },
  ]);
});

test("answering a request clears it from the queue", () => {
  const queue = run(
    requested("req-1", "term-a", 100),
    { type: "permissionResolved", requestId: "req-1" }
  );
  assert.deepEqual(keys(queue), []);
});

test("every waiting permission request is pending, oldest first", () => {
  const queue = run(requested("req-late", "term-a", 300), requested("req-early", "term-c", 50));
  assert.deepEqual(pendingPermissionIds(queue), ["req-early", "req-late"]);
});

test("each item's key comes from its request or its terminal, so it stays put as the list changes", () => {
  const itemKeys = (terminals: QueuedTerminal[]) => listed(run(requested("req-1", "term-a", 200)), terminals).map(attentionItemKey);
  const before = [agent("term-c", "idle", 300)];
  assert.deepEqual(itemKeys(before), ["permission:req-1", "ready:term-c"]);
  // An older item joining ahead of them moves them down the list but leaves their keys alone
  assert.deepEqual(itemKeys([...before, agent("term-b", "waiting", 100)]), ["blocked:term-b", "permission:req-1", "ready:term-c"]);
});

test("how long an item has waited reads in its largest units", () => {
  const second = 1000;
  const minute = 60 * second;
  const hour = 60 * minute;
  const since = 1_000_000;
  const cases: [number, string][] = [
    [0, "0s"],
    [45 * second, "45s"],
    [59 * second + 999, "59s"],
    [3 * minute + 5 * second, "3m"],
    [hour, "1h"],
    [hour + 5 * minute, "1h 5m"],
    [26 * hour + 30 * minute, "1d 2h"],
    // A clock that stepped back never shows a negative wait
    [-5 * second, "0s"],
  ];
  for (const [waited, label] of cases) {
    assert.equal(waitedLabel(since, since + waited), label, `${waited} ms`);
  }
});

test("a terminal ending removes all its items and leaves other terminals' items", () => {
  const queue = run(
    requested("req-a1", "term-a", 100),
    requested("req-a2", "term-a", 200),
    requested("req-b", "term-b", 150),
    { type: "terminalEnded", terminalId: "term-a" }
  );
  assert.deepEqual(keys(queue), ["permission:req-b"]);
});

/** `count` permission requests from `terminalId`, `req-<terminal>-1` first, one time unit apart from `start`. */
const requests = (terminalId: string, count: number, start: number): AttentionEvent[] =>
  Array.from({ length: count }, (_, i) => requested(`req-${terminalId}-${i + 1}`, terminalId, start + i));

test("a terminal past 20 permission requests keeps its newest 20 and counts the ones dropped", () => {
  const queue = run(...requests("term-a", 23, 100));
  assert.deepEqual(
    keys(queue),
    Array.from({ length: 20 }, (_, i) => `permission:req-term-a-${i + 4}`)
  );
  assert.equal(droppedPermissionCount(queue, "term-a"), 3);
});

test("a terminal at its cap never evicts another terminal's permission requests", () => {
  const queue = run(
    requested("req-b-early", "term-b", 10),
    ...requests("term-a", 25, 100),
    requested("req-b-late", "term-b", 500)
  );
  const termB = terminalItems(queue).filter((item) => item.terminalId === "term-b");
  assert.deepEqual(
    termB.map((item) => item.kind === "permission" && item.requestId),
    ["req-b-early", "req-b-late"]
  );
  assert.equal(terminalItems(queue).filter((item) => item.terminalId === "term-a").length, 20);
  assert.equal(droppedPermissionCount(queue, "term-a"), 5);
  assert.equal(droppedPermissionCount(queue, "term-b"), 0);
});

test("a terminal ending forgets how many of its requests were dropped, and leaves other terminals' counts", () => {
  const queue = run(
    ...requests("term-a", 22, 100),
    ...requests("term-b", 21, 200),
    { type: "terminalEnded", terminalId: "term-a" }
  );
  assert.equal(droppedPermissionCount(queue, "term-a"), 0);
  assert.equal(droppedPermissionCount(queue, "term-b"), 1);
});

const NOBODY_WAITING =
  "The agent is no longer waiting for permission request req-1, so the answer was not delivered";

test("an answer that reaches nobody clears its request and tells the user which request it was", () => {
  const queue = run(
    requested("req-1", "term-a", 100, "Write"),
    requested("req-2", "term-b", 200),
    { type: "permissionAnswerUndelivered", requestId: "req-1", error: NOBODY_WAITING }
  );

  assert.deepEqual(keys(queue), ["permission:req-2"]);
  assert.deepEqual(undeliveredAnswer(queue), {
    requestId: "req-1",
    terminalId: "term-a",
    tool: "Write",
    error: NOBODY_WAITING,
  });
});

test("closing the notice about an undelivered answer leaves the queue's requests waiting", () => {
  const queue = run(
    requested("req-1", "term-a", 100),
    requested("req-2", "term-a", 200),
    { type: "permissionAnswerUndelivered", requestId: "req-1", error: NOBODY_WAITING },
    { type: "undeliveredAnswerDismissed" }
  );

  assert.equal(undeliveredAnswer(queue), null);
  assert.deepEqual(keys(queue), ["permission:req-2"]);
});

test("a terminal's last question is its newest waiting permission request", () => {
  const queue = run(
    requested("old", "term-a", 100, "Write"),
    requested("other", "term-b", 300),
    requested("new", "term-a", 200, "Bash"),
  );
  assert.equal(latestPermission(listed(queue), "term-a")?.requestId, "new");
  assert.equal(latestPermission(listed(queue), "term-b")?.requestId, "other");
});

test("a terminal asks nothing once its requests are answered, or when it never asked", () => {
  const queue = run(requested("req", "term-a", 100), { type: "permissionResolved", requestId: "req" });
  assert.equal(latestPermission(listed(queue), "term-a"), null);
  assert.equal(latestPermission(listed(queue), "term-z"), null);
});

test("an asking surface waits in the queue with its terminal, project, tool and time", () => {
  assert.deepEqual(listed(run(asking(100, ["term-a", "ask_1", 1]))), [
    { kind: "surface", terminalId: "term-a", surfaceId: "ask_1", order: 1, tool: "quay_ask", project: "E:/proj", waitingSince: 100 },
  ]);
});

test("a surface that still asks keeps its place in the queue, and one that no longer does goes", () => {
  const queue = run(
    asking(100, ["term-a", "ask_1", 1]),
    requested("req-1", "term-b", 150),
    asking(200, ["term-a", "ask_1", 1], ["term-a", "ask_2", 2]),
  );
  assert.deepEqual(keys(queue), ["surface:term-a/ask_1", "permission:req-1", "surface:term-a/ask_2"]);
  assert.deepEqual(keys(applyAttentionEvent(queue, asking(300, ["term-a", "ask_2", 2]))), ["permission:req-1", "surface:term-a/ask_2"]);
});

test("surfaces that started waiting together are in the order they were shown", () => {
  assert.deepEqual(keys(run(asking(100, ["term-b", "ask_1", 2], ["term-a", "ask_1", 1]))), ["surface:term-a/ask_1", "surface:term-b/ask_1"]);
});

test("the same surfaces asking again leave the queue as it is", () => {
  const queue = run(asking(100, ["term-a", "ask_1", 1]));
  assert.ok(applyAttentionEvent(queue, asking(200, ["term-a", "ask_1", 1])) === queue);
});

test("each waiting surface has a key of its own, whichever terminal's ask_1 it is", () => {
  const items = listed(run(asking(100, ["term-a", "ask_1", 1], ["term-b", "ask_1", 2], ["term-a", "ask_2", 3])));
  assert.equal(new Set(items.map(attentionItemKey)).size, 3);
});

test("a permission request stays beside the same terminal's asking surface", () => {
  assert.deepEqual(keys(run(requested("req-1", "term-a", 100), asking(200, ["term-a", "ask_1", 1]))), ["permission:req-1", "surface:term-a/ask_1"]);
});

test("a terminal that ended loses its asking surfaces for good, and a later launch's surface waits again", () => {
  const ended = run(asking(100, ["term-a", "ask_1", 1], ["term-b", "ask_1", 2]), { type: "terminalEnded", terminalId: "term-a" });
  assert.deepEqual(keys(ended), ["surface:term-b/ask_1"]);
  // Still on the list of what asks, until the store lets it go
  const heard = applyAttentionEvent(ended, asking(200, ["term-a", "ask_1", 1], ["term-b", "ask_1", 2]));
  assert.deepEqual(keys(heard), ["surface:term-b/ask_1"]);
  const relaunched = applyAttentionEvent(heard, asking(300, ["term-b", "ask_1", 2], ["term-a", "ask_1", 3]));
  assert.deepEqual(keys(relaunched), ["surface:term-b/ask_1", "surface:term-a/ask_1"]);
});

test("an asking surface heard before its terminal was known takes its project", () => {
  const early: AttentionEvent = {
    type: "surfacesAsking",
    surfaces: [{ terminalId: "term-a", surfaceId: "ask_1", order: 1, tool: "quay_ask", project: null }],
    at: 100,
  };
  const queue = run(early, { type: "terminalsKnown", terminals: [{ terminalId: "term-a", project: "E:/late" }] });
  assert.deepEqual(terminalItems(queue).map((item) => item.project), ["E:/late"]);
});

/** A room as the room manager reports it: waiting from `sinceMs` for `reason`, or not waiting. */
const room = (id: string, waiting: QueuedRoom["waiting"], folder = "E:/proj"): QueuedRoom => ({ id, folder, waiting });

test("a waiting room has exactly one room item, at the blocked level, with its reason, folder and the time it entered that state", () => {
  const items = listed(emptyAttentionQueue, [], [room("room-1", { reason: "consensusGate", sinceMs: 100 }, "E:/proj/wt")]);
  assert.deepEqual(items, [{ kind: "room", roomId: "room-1", folder: "E:/proj/wt", reason: "consensusGate", waitingSince: 100 }]);
  assert.equal(attentionLevel(items[0]), "blocked");
});

test("a room that doesn't wait, such as one paused by the operator, has no item", () => {
  assert.deepEqual(listed(emptyAttentionQueue, [], [room("room-1", null)]), []);
});

test("room items sort with the blocked items, oldest first, ahead of terminals that are only ready", () => {
  const queue = run(requested("req-1", "term-a", 200), asking(400, ["term-s", "ask_1", 1]));
  const terminals = [agent("term-r", "idle", 10), agent("term-b", "waiting", 300)];
  const rooms = [
    room("room-late", { reason: "noConsensusGate", sinceMs: 500 }),
    room("room-idle", null),
    room("room-early", { reason: "consensusGate", sinceMs: 100 }),
  ];
  assert.deepEqual(keys(queue, terminals, rooms), [
    "room:room-early",
    "permission:req-1",
    "blocked:term-b",
    "surface:term-s/ask_1",
    "room:room-late",
    "ready:term-r",
  ]);
});

test("a room item's key names its room, so it stays put as its reason changes", () => {
  const key = (reason: "consensusGate" | "noConsensusGate", sinceMs: number) =>
    listed(emptyAttentionQueue, [], [room("room-1", { reason, sinceMs })]).map(attentionItemKey);
  assert.deepEqual(key("consensusGate", 100), ["room:room-1"]);
  assert.deepEqual(key("noConsensusGate", 900), ["room:room-1"]);
});

test("a change of reason changes the room item's reason and starts its waiting time again", () => {
  const [before] = listed(emptyAttentionQueue, [], [room("room-1", { reason: "consensusGate", sinceMs: 100 })]);
  const [after] = listed(emptyAttentionQueue, [], [room("room-1", { reason: "noConsensusGate", sinceMs: 900 })]);
  assert.equal(before.kind === "room" && before.reason, "consensusGate");
  assert.equal(after.kind === "room" && after.reason, "noConsensusGate");
  assert.equal(after.waitingSince, 900);
});

test("a room item stays through the queue's own events, and goes only when its room stops waiting", () => {
  const rooms = [room("room-1", { reason: "consensusGate", sinceMs: 100 })];
  const queue = run(requested("req-1", "term-a", 200), { type: "terminalEnded", terminalId: "term-a" }, asking(300));
  assert.deepEqual(keys(queue, [], rooms), ["room:room-1"]);
  assert.deepEqual(keys(queue, [], [room("room-1", null)]), []);
});

test("the day's spend alert is one blocked item, oldest first among the blocked, keyed by its day", () => {
  const queue = run(requested("req-1", "term-a", 200));
  const terminals = [agent("term-r", "idle", 10)];
  const spend = { kind: "spend" as const, day: "2026-12-05", spentUsd: 12, limitUsd: 10, waitingSince: 100 };
  const items = attentionItems(queue, terminals, [], spend);
  assert.deepEqual(items.map(attentionItemKey), ["spend:2026-12-05", "permission:req-1", "ready:term-r"]);
  assert.equal(attentionLevel(items[0]), "blocked");
  assert.deepEqual(items[0], spend);
  assert.deepEqual(attentionItems(queue, terminals, [], null).map(attentionItemKey), ["permission:req-1", "ready:term-r"]);
});
