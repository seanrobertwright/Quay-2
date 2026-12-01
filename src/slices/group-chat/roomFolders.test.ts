/// <reference types="node" />
// Rooms and folders, worked out from the rooms alone: which live rooms a folder's removal stops,
// what its confirmation says of them, and the notice for closing a running room's tab.
import { test } from "node:test";
import assert from "node:assert/strict";
import { closeNotice, liveRoomsIn, removalWords, roomName } from "./roomFolders.ts";
import { gateRoom, OPENING, rawRoom } from "./roomFixtures.ts";
import { parseRoom, type Room } from "./roomTypes.ts";

const ID_A = "0193d1f2-7a6b-4c8d-9e0f-00000000000a";
const ID_B = "0193d1f2-7a6b-4c8d-9e0f-00000000000b";

const roomIn = (folder: string, over: Record<string, unknown> = {}, id = ID_A): Room =>
  parseRoom({ ...rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "running"]], folder, id), ...over });

test("closing a tab gives the notice only for a running room", () => {
  const table: [string, Room, string | null][] = [
    ["running", roomIn("E:/p"), "Still running. Reopen it from the Agents panel."],
    ["stopping", roomIn("E:/p", { stopping: true }), null],
    ["paused", roomIn("E:/p", { status: "paused", pauseReason: "operator" }), null],
    ["at the gate", parseRoom(gateRoom("consensus")), null],
    ["stopped", roomIn("E:/p", { status: "stopped" }), null],
  ];
  for (const [name, room, expected] of table) assert.equal(closeNotice(room), expected, name);
  assert.equal(closeNotice(undefined), null, "a tab whose room is unknown");
});

test("a folder's live rooms are those in it or under it, whatever the slashes; rooms that are over don't count", () => {
  const rooms = [
    roomIn("E:\\Projects\\alpha", {}, ID_A),
    roomIn("E:/Projects/alpha/.wt/fix", { status: "paused", pauseReason: "operator" }, ID_B),
    roomIn("E:/Projects/alphabet", {}, "0193d1f2-7a6b-4c8d-9e0f-00000000000c"),
    roomIn("E:/Projects/alpha", { status: "stopped" }, "0193d1f2-7a6b-4c8d-9e0f-00000000000d"),
    parseRoom({ ...gateRoom("consensus"), id: "0193d1f2-7a6b-4c8d-9e0f-00000000000e", folder: "D:/wt/alpha-fix" }),
  ];
  const ids = (folders: string[]) => liveRoomsIn(rooms, folders).map((r) => r.id);
  assert.deepEqual(ids(["e:/Projects/alpha/"]), [ID_A, ID_B]);
  assert.deepEqual(ids(["E:/Projects/alpha", "D:/wt/alpha-fix"]), [ID_A, ID_B, "0193d1f2-7a6b-4c8d-9e0f-00000000000e"]);
  assert.deepEqual(ids(["E:/Projects/alpha/.wt/fix"]), [ID_B]);
  assert.deepEqual(ids(["E:/Projects/beta"]), []);
});

test("the removal confirmation names each live room it stops, and says nothing with none", () => {
  const one = roomIn("E:/p", { setup: { problem: "Why is the build slow?", roundCap: 3 } });
  const two = roomIn("E:/p/.wt/x", { setup: { problem: "Pick a cache.\nIt must be small.", roundCap: 3 } }, ID_B);
  assert.equal(removalWords([]), "");
  assert.equal(removalWords([one]), ' Its live Group chat "Why is the build slow?" will be stopped.');
  assert.equal(removalWords([one, two]), ' Its live Group chats "Why is the build slow?" and "Pick a cache. It must be small." will be stopped.');
  const long = roomIn("E:/p", { setup: { problem: "x".repeat(200), roundCap: 3 } });
  assert.equal(removalWords([long]), ` Its live Group chat "${"x".repeat(80)}…" will be stopped.`);
});

test("a room's name is the start of its problem, on one line, the same in a tab and in a confirmation", () => {
  const named = (problem: string) => roomName(roomIn("E:/p", { setup: { problem, roundCap: 3 } }));
  assert.equal(named("  Pick a cache.\n It must be small. "), "Pick a cache. It must be small.");
  assert.equal(named("y".repeat(80)), "y".repeat(80));
  assert.equal(named("y".repeat(81)), `${"y".repeat(80)}…`);
});
