// The handoff picker and the Handed off line, worked out from the room alone: pure view functions,
// tested against rooms as the room manager reports them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handedOffLine, handoffPicker, permissionModes } from "./handoffView.ts";
import { parseRoom } from "./roomTypes.ts";
import { gateRoom } from "./roomFixtures.ts";

const SESSION = "0b9d4a52-6a1e-4c1f-9d55-3f0b8d7e2a10";

function room(changes: Record<string, unknown> = {}) {
  const raw = gateRoom("consensus");
  return parseRoom({
    ...raw,
    synthesizer: { ...raw.synthesizer, sessionId: SESSION },
    seats: [{ ...raw.seats[0], sessionId: SESSION.replace("0b9d", "1111") }, raw.seats[1]],
    ...changes,
  });
}

test("the picker shows two targets: Run in one terminal, and Machina work orders off until the factory config is checked", () => {
  const picker = handoffPicker(room());
  assert.deepEqual(
    picker.targets.map((t) => [t.label, t.enabled]),
    [
      ["Run in one terminal", true],
      ["Submit as Machina work orders", false],
    ],
  );
  assert.match(picker.targets[1].reason ?? "", /checked this repository's factory config/);
});

test("the terminal resumes the Synthesizer's session by default, and any other seat can be picked", () => {
  const picker = handoffPicker(room());
  assert.equal(picker.defaultSeat, "synthesizer");
  assert.deepEqual(
    picker.seats.map((s) => [s.id, s.label, s.enabled, s.note]),
    [
      ["synthesizer", "Synthesizer (Claude)", true, "Resumes its session from the deliberation"],
      ["seat-1", "Claude 1 (Claude)", true, "Resumes its session from the deliberation"],
      ["seat-2", "Claude 2 (Claude)", true, "Has no session to resume: starts fresh with the transcript"],
    ],
  );
});

test("a seat on Antigravity can't take the brief, so the default falls to the first seat that can", () => {
  const raw = gateRoom("consensus");
  const picker = handoffPicker(room({ synthesizer: { ...raw.synthesizer, cli: "antigravity", sessionId: SESSION } }));
  const synthesizer = picker.seats.find((s) => s.id === "synthesizer");
  assert.equal(synthesizer?.enabled, false);
  assert.match(synthesizer?.note ?? "", /Antigravity takes no first message/);
  assert.equal(picker.defaultSeat, "seat-1");
});

test("a PiG Synthesizer listed before a Claude participant leaves the default to the Claude seat, which asks before a tool call", () => {
  const raw = gateRoom("consensus");
  const picker = handoffPicker(room({ synthesizer: { ...raw.synthesizer, cli: "pig", sessionId: SESSION } }));
  assert.equal(picker.seats.find((s) => s.id === "synthesizer")?.enabled, true, "PiG can still be picked");
  assert.equal(picker.defaultSeat, "seat-1");
  assert.equal(permissionModes("claude").defaultMode, "normal");
});

test("with every seat on PiG the default is the first seat, and the picker says PiG never asks before a tool call", () => {
  const raw = gateRoom("consensus");
  const picker = handoffPicker(
    room({
      synthesizer: { ...raw.synthesizer, cli: "pig", sessionId: SESSION },
      seats: raw.seats.map((seat) => ({ ...seat, cli: "pig" })),
    }),
  );
  assert.equal(picker.defaultSeat, "synthesizer");
  assert.match(permissionModes("pig").note ?? "", /PiG never asks before a tool call/);
});

test("the permission mode offers Quay's launch modes and defaults to Interactive Approvals, never Skip", () => {
  for (const cli of ["claude", "codex", "opencode"] as const) {
    const modes = permissionModes(cli);
    assert.deepEqual(
      modes.options.map((o) => [o.mode, o.label]),
      [
        ["normal", "Interactive Approvals"],
        ["skip", "Skip Permissions"],
      ],
      cli,
    );
    assert.equal(modes.defaultMode, "normal", cli);
    assert.equal(modes.note, null, cli);
  }
  const pig = permissionModes("pig");
  assert.equal(pig.defaultMode, "normal");
  assert.deepEqual(pig.options, []);
  assert.match(pig.note ?? "", /never asks before a tool call/);
});

test("a handed-off room's line names the terminal and offers to focus it while it is open", () => {
  const handedOff = room({
    status: "handedOff",
    handoff: {
      atMs: 9,
      target: { kind: "terminal", terminalId: "term-7", seatId: "synthesizer", sessionId: SESSION, resumed: true, transcriptPath: null },
    },
  });
  assert.deepEqual(handedOffLine(handedOff, (id) => (id === "term-7" ? "Handoff: Synthesizer" : null)), {
    text: "Handed off to Handoff: Synthesizer",
    terminalId: "term-7",
    workOrderIds: null,
    note: "It resumed the Synthesizer's session from the deliberation.",
  });
  assert.deepEqual(handedOffLine(handedOff, () => null), {
    text: "Handed off to a terminal that has since closed",
    terminalId: null,
    workOrderIds: null,
    note: "It resumed the Synthesizer's session from the deliberation.",
  });
  assert.equal(handedOffLine(room(), () => "x"), null, "a room at its gate has no such line");
});

test("a terminal that launched fresh says the deliberation's session was lost and where the transcript is", () => {
  const fresh = room({
    status: "handedOff",
    handoff: {
      atMs: 9,
      target: { kind: "terminal", terminalId: "term-7", seatId: "seat-2", sessionId: null, resumed: false, transcriptPath: "C:/q/group-chat/r/transcript.md" },
    },
  });
  assert.equal(
    handedOffLine(fresh, () => "T")?.note,
    "The deliberation's session was lost: Claude 2's terminal started fresh, pointed at the transcript at C:/q/group-chat/r/transcript.md.",
  );
});
