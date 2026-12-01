/// <reference types="node" />
// The waiting rooms the attention queue lists, as the shell follows them: rebuilt from the room
// manager's list at startup without a chime, then kept up from its stream of room changes, with the
// attention chime once when a room starts to wait and once more when its reason changes. Only
// Tauri's `invoke` and its events are faked.
import { emitEvent, fakeInvoke } from "../../test-support/dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const { useWaitingRooms } = await import("./useWaitingRooms.ts");
const { ROOM_CHANGED_EVENT } = await import("./groupChatApi.ts");
const { OPENING, rawRoom } = await import("./roomFixtures.ts");

const ID_A = "0193d1f2-7a6b-4c8d-9e0f-00000000000a";
const ID_B = "0193d1f2-7a6b-4c8d-9e0f-00000000000b";

let mounted: { root: Root; container: HTMLElement } | null = null;
afterEach(() => {
  if (mounted) {
    act(() => mounted?.root.unmount());
    mounted.container.remove();
    mounted = null;
  }
});

/** A room reported by the room manager: `status`, and waiting for `reason` from `sinceMs`, or not waiting. */
function reported(id: string, status: string, waiting: { reason: string; sinceMs: number } | null, turns: [string, string][] = []) {
  return { ...rawRoom(OPENING, turns, "E:/Projects/alpha", id), status, waiting };
}

/** Each waiting room as `id reason sinceMs`, as the harness draws them. */
let shown: string[] = [];
let chimed = 0;

function Harness() {
  const rooms = useWaitingRooms(() => chimed++);
  shown = rooms.map((room) => `${room.id.slice(-1)} ${room.waiting?.reason} ${room.waiting?.sinceMs}`);
  return null;
}

async function render(listed: unknown[]) {
  shown = [];
  chimed = 0;
  fakeInvoke(async (cmd) => {
    if (cmd === "group_chat_rooms") return listed;
    throw new Error(`unexpected ${cmd}`);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => root.render(createElement(Harness)));
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

const change = (room: unknown) => act(async () => emitEvent(ROOM_CHANGED_EVENT, room));

test("rooms waiting at startup are rebuilt with their waiting time and don't chime", async () => {
  await render([
    reported(ID_A, "atTheGate", { reason: "consensusGate", sinceMs: 1_000 }),
    reported(ID_B, "paused", null),
  ]);
  assert.deepEqual(shown, ["a consensusGate 1000"]);
  assert.equal(chimed, 0);
});

test("a room that starts to wait chimes once, and once more when its reason changes; heard again, it doesn't", async () => {
  await render([reported(ID_A, "running", null)]);
  await change(reported(ID_A, "atTheGate", { reason: "noConsensusGate", sinceMs: 2_000 }));
  assert.deepEqual(shown, ["a noConsensusGate 2000"]);
  assert.equal(chimed, 1);

  await change({ ...reported(ID_A, "atTheGate", { reason: "noConsensusGate", sinceMs: 2_000 }), round: 3 });
  assert.equal(chimed, 1, "the same wait heard again doesn't chime");

  await change(reported(ID_A, "paused", { reason: "budgetReached", sinceMs: 3_000 }));
  assert.deepEqual(shown, ["a budgetReached 3000"], "the reason's text changes and its time starts again");
  assert.equal(chimed, 2);
});

test("the item goes when the room stops waiting, and a room paused by the operator has none", async () => {
  await render([reported(ID_A, "atTheGate", { reason: "consensusGate", sinceMs: 1_000 })]);
  await change({ ...reported(ID_A, "paused", null), pauseReason: "operator" });
  assert.deepEqual(shown, []);
  assert.equal(chimed, 0);
});

test("no seat turn raises an attention item or plays a chime", async () => {
  await render([reported(ID_A, "running", null, [["seat-1", "queued"], ["seat-2", "queued"]])]);
  for (const turns of [
    [["seat-1", "running"], ["seat-2", "queued"]],
    [["seat-1", "answered"], ["seat-2", "running"]],
    [["seat-1", "answered"], ["seat-2", "failed"]],
  ] as [string, string][][]) {
    await change(reported(ID_A, "running", null, turns));
  }
  assert.deepEqual(shown, []);
  assert.equal(chimed, 0);
});
