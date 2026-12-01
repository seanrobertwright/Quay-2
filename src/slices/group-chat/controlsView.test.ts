/// <reference types="node" />
// The Group chat tab's controls worked out from the room alone: its status in words, Pause or
// Resume, Stop, and whether the interject box is on and which phase a message joins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { controlsView } from "./controlsView.ts";
import { gateRoom, OPENING, rawRoom } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";

const running = (over: Record<string, unknown> = {}) => parseRoom({ ...rawRoom(OPENING, [["seat-1", "running"], ["seat-2", "queued"]]), ...over });

test("each status offers its own controls", () => {
  const table: [string, ReturnType<typeof parseRoom>, { status: string; pause: string | null; canStop: boolean; canInterject: boolean }][] = [
    ["running", running(), { status: "Running", pause: "pause", canStop: true, canInterject: true }],
    ["paused", running({ status: "paused", pauseReason: "operator" }), { status: "Paused by you", pause: "resume", canStop: true, canInterject: true }],
    ["stopping", running({ stopping: true }), { status: "Stopping…", pause: null, canStop: false, canInterject: false }],
    ["stopped", running({ status: "stopped" }), { status: "Stopped", pause: null, canStop: false, canInterject: false }],
    ["at the gate", parseRoom(gateRoom("consensus")), { status: "At the gate", pause: null, canStop: false, canInterject: false }],
    ["discarded", parseRoom(gateRoom("consensus", "discarded")), { status: "Discarded", pause: null, canStop: false, canInterject: false }],
    ["in the deadlock summary", running({ phase: "deadlock", round: 3 }), { status: "Running", pause: "pause", canStop: true, canInterject: false }],
  ];
  for (const [name, room, expected] of table) {
    const view = controlsView(room);
    assert.deepEqual({ status: view.status, pause: view.pause, canStop: view.canStop, canInterject: view.interject.enabled }, expected, name);
  }
});

test("the interject hint names the phase a message joins, and says why the box is off", () => {
  const table: [string, ReturnType<typeof parseRoom>, string][] = [
    ["in Proposals", running(), "Joins Round 1 · Synthesis, at the start of every prompt."],
    ["in a Synthesis", running({ phase: "synthesis", round: 2 }), "Joins Round 2 · Review, at the start of every prompt."],
    ["in a Review", running({ phase: "review", round: 2 }), "Joins Round 3 · Synthesis, at the start of every prompt, if the room goes on. If it goes to its gate instead, no seat gets it."],
    ["paused", running({ status: "paused", pauseReason: "operator", phase: "review", round: 1 }), "Joins Round 2 · Synthesis, at the start of every prompt, if the room goes on. If it goes to its gate instead, no seat gets it."],
    ["in the Review of the capped round", running({ phase: "review", round: 3 }), "Joins Round 3 · Deadlock summary, at the start of every prompt, if the room goes on. If it goes to its gate instead, no seat gets it."],
    ["in the deadlock summary", running({ phase: "deadlock", round: 3 }), "Off during the deadlock summary: the room goes to its gate next."],
    ["at the gate", parseRoom(gateRoom("noConsensus")), "Off at the gate. To send the room feedback, use Another round."],
    ["stopping", running({ stopping: true }), "Off while the room stops."],
    ["stopped", running({ status: "stopped" }), "Off: the room is over."],
  ];
  for (const [name, room, hint] of table) assert.equal(controlsView(room).interject.hint, hint, name);
});

test("a stopped room names each process tree still alive by its seat and process id", () => {
  const view = controlsView(running({ status: "stopped", strays: [{ seatId: "seat-2", pid: 4101 }] }));
  assert.deepEqual(view.strays, ["Claude 2's run, process id 4101, was still alive when the room stopped waiting for it after Stop."]);
  assert.deepEqual(controlsView(running({ status: "stopped" })).strays, []);
});

test("a room paused at its budget says so and offers no plain Resume, while Stop and the interject box stay on", () => {
  const view = controlsView(running({ status: "paused", pauseReason: "budget" }));
  assert.deepEqual({ status: view.status, pause: view.pause, canStop: view.canStop, canInterject: view.interject.enabled }, {
    status: "Paused: budget reached",
    pause: null,
    canStop: true,
    canInterject: true,
  });
});

test("a room on its way to the gate from its budget pause takes no message", () => {
  const interject = controlsView(running({ goingToGate: "afterRunningTurns" })).interject;
  assert.deepEqual(interject, { enabled: false, hint: "Off while the room goes to its gate." });
});

test("a room whose plan was saved has ended, and an extra round's Review leads to the deadlock summary, not past it", () => {
  const saved = controlsView(parseRoom({ ...gateRoom("consensus"), status: "planSaved" }));
  assert.deepEqual({ status: saved.status, pause: saved.pause, canStop: saved.canStop, canInterject: saved.interject.enabled }, {
    status: "Plan saved",
    pause: null,
    canStop: false,
    canInterject: false,
  });
  assert.equal(saved.interject.hint, "Off: the room is over.");
  // Round 2 of a round cap of 3, granted at the gate after round 1, is the room's last round
  const extra = controlsView(running({ phase: "review", round: 2, roundLimit: 2, extraRounds: 1 }));
  assert.equal(extra.interject.hint, "Joins Round 2 · Deadlock summary, at the start of every prompt, if the room goes on. If it goes to its gate instead, no seat gets it.");
});
