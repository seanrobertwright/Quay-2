// The band under the control bar, worked out from the room alone: why the room isn't running, in
// the spec's words, and the actions for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pauseBand, raised } from "./pauseBand.ts";
import { gateRoom, OPENING, rawRoom, replyEntry, satOutEntries } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";

const paused = (reason: string, transcript: unknown[] = OPENING, over: Record<string, unknown> = {}) =>
  parseRoom({ ...rawRoom(transcript, [["seat-1", "answered"], ["seat-2", "queued"]]), status: "paused", pauseReason: reason, ...over });

test("a running room and a room at its gate have no band", () => {
  assert.equal(pauseBand(parseRoom(rawRoom(OPENING, [["seat-1", "running"]]))), null);
  assert.equal(pauseBand(parseRoom(gateRoom("consensus"))), null);
});

test("each pause reason has its band, with its words and its actions", () => {
  const change = { phase: "proposals", round: 0, seatIds: ["seat-1"], files: ["src/lib.rs"], moreFiles: 0, error: null };
  const cases: [string, ReturnType<typeof paused>, string, string, string[]][] = [
    [
      "operator",
      paused("operator"),
      "Paused by you.",
      "Running turns finish and their replies are kept. No new turn starts. A message you send joins the next phase.",
      ["resume"],
    ],
    [
      "tree change",
      paused("treeChange", OPENING, { treeChange: change }),
      "Paused: the working tree changed.",
      "The working tree changed during Proposals, in which Claude 1 took a turn. Deliberation is read-only, so the room paused.",
      ["viewChange", "resumeRoom", "stop"],
    ],
    [
      "budget",
      paused("budget", OPENING, { seats: [{ ...rawRoom(OPENING, []).seats[0], spend: { inputTokens: 1, outputTokens: 1, costUsd: 10.2 } }, rawRoom(OPENING, []).seats[1]] }),
      "Paused: the room budget is reached, $10.20 of $10.00.",
      "Turns that were already running finish and their replies are kept. No new turn starts.",
      ["raiseBudget", "goToGate", "stop"],
    ],
    [
      "too few answers",
      paused("tooFewAnswers", [...OPENING, replyEntry("seat-1", "A."), ...satOutEntries("seat-2", "It timed out.")]),
      "Paused: too few seats answered.",
      "Fewer than 2 participants answered Proposals. Sat out: Claude 2. Resume runs their turns again.",
      ["resume", "stop"],
    ],
    [
      "synthesizer failed",
      paused("synthesizerFailed", [...OPENING, ...satOutEntries("synthesizer", "The reply had no plan.", "synthesis", 1)], { phase: "synthesis", round: 1 }),
      "Paused: the Synthesizer failed.",
      "The Synthesizer's turn in Round 1 · Synthesis failed twice: The reply had no plan. Resume runs it again.",
      ["resume", "stop"],
    ],
    [
      "interrupted",
      paused("interrupted", OPENING, { cutOffSeatIds: ["seat-2"] }),
      "Paused: interrupted when Quay stopped.",
      "Quay stopped while Proposals ran. Cut off: Claude 2. Resume checks the working tree, then runs those turns again.",
      ["resume", "stop"],
    ],
    [
      "save failed",
      paused("saveFailed", OPENING, { saveError: "The disk is full." }),
      "Paused: Quay couldn't save the room.",
      "The disk is full. Replies that finish are held until Try again saves them; no new turn starts.",
      ["tryAgain", "stop"],
    ],
    [
      "folder not found",
      paused("folderNotFound"),
      "Paused: folder not found.",
      "E:/Projects/alpha isn't there. Resume is off until the folder is back; Stop works now.",
      ["resume", "stop"],
    ],
  ];
  for (const [name, room, title, says, actions] of cases) {
    const band = pauseBand(room);
    assert.deepEqual([band?.title, band?.says, band?.actions.map((a) => a.kind)], [title, says, actions], name);
  }
});

test("Folder not found: Resume is off until the folder is back, then on", () => {
  const room = paused("folderNotFound");
  const off = (folderFound: boolean | null) => pauseBand(room, folderFound)?.actions.find((a) => a.kind === "resume")?.off;
  assert.equal(off(null), true, "not checked yet");
  assert.equal(off(false), true, "still missing");
  assert.equal(off(true), false, "back");
  assert.equal(pauseBand(room, true)?.says, "E:/Projects/alpha is back. Resume takes the room on from where it was; Stop works now.");
  assert.equal(pauseBand(paused("operator"), false)?.actions[0]?.off, false, "the folder check turns off only Folder not found's Resume");
});

test("Raise the budget by 50% names the new amount", () => {
  const band = pauseBand(paused("budget"));
  assert.equal(band?.actions.find((a) => a.kind === "raiseBudget")?.label, "Raise the budget by 50%, to $15.00");
});

test("the raise it names is the room manager's: half again, to the cent, never past the most a budget can be", () => {
  // The same cases as the room manager's `raised` test in budget.rs, which decides the amount
  const cases: [number, number][] = [
    [10, 15],
    [6.67, 10.01],
    [9_000, 10_000],
  ];
  for (const [budget, expected] of cases) assert.equal(raised(budget), expected, String(budget));
});

test("an interrupted room with no turn cut off says so", () => {
  assert.equal(pauseBand(paused("interrupted"))?.says, "Quay stopped while Proposals ran. No turn was cut off. Resume checks the working tree first.");
});

test("a tree change lists its changed files on the band", () => {
  const change = { phase: "proposals", round: 0, seatIds: [], files: ["a.rs", "b.rs"], moreFiles: 3, error: null };
  assert.deepEqual(pauseBand(paused("treeChange", OPENING, { treeChange: change }))?.files, ["a.rs", "b.rs", "and 3 more"]);
});

test("an ended room's band has no pause actions; a record's carries New Group chat from this record and Delete record", () => {
  const cases: [unknown, string][] = [
    [{ ...rawRoom(OPENING, []), status: "stopped" }, "Stopped."],
    [gateRoom("consensus", "discarded"), "Discarded."],
    [{ ...gateRoom("consensus"), status: "planSaved" }, "Plan saved."],
    [{ ...gateRoom("consensus"), status: "handedOff" }, "Handed off."],
  ];
  for (const [raw, title] of cases) {
    const band = pauseBand(parseRoom(raw));
    assert.deepEqual([band?.title, band?.actions.map((a) => a.kind)], [title, ["newFrom", "deleteRecord"]], title);
  }
});

test("a stopped room's band names a process Stop left alive", () => {
  const band = pauseBand(parseRoom({ ...rawRoom(OPENING, []), status: "stopped", strays: [{ seatId: "seat-1", pid: 4100 }] }));
  assert.deepEqual(band?.strays, ["Claude 1's run, process id 4100, was still alive when the room stopped waiting for it after Stop."]);
});

test("a room that is stopping has no band and no actions", () => {
  assert.equal(pauseBand(paused("operator", OPENING, { stopping: true })), null);
});
