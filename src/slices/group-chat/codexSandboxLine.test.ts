// The line that says which Windows sandbox mode a room's Codex seats run under.
import { test } from "node:test";
import assert from "node:assert/strict";
import { codexSandboxChoiceLine, codexSandboxLine } from "./codexSandboxLine.ts";
import { parseRoom } from "./roomTypes.ts";
import { OPENING, rawRoom } from "./roomFixtures.ts";

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0.0.0";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";

/** A room whose first seat runs on `participant` and whose Synthesizer on `synthesizer`, saved with `mode`. */
function room(mode: string | null | undefined, participant = "codex", synthesizer = "claude") {
  const raw: Record<string, unknown> = rawRoom(OPENING, [["seat-1", "running"]]);
  raw.seats = [{ id: "seat-1", name: "Seat 1", cli: participant, sessionId: null }];
  raw.synthesizer = { id: "synthesizer", name: "Synthesizer", cli: synthesizer, sessionId: null };
  if (mode !== undefined) raw.codexWindowsSandbox = mode;
  return parseRoom(raw);
}

test("on Windows the line names the room's mode, and what unelevated and no mode mean", () => {
  const cases: [string | null, string][] = [
    ["elevated", "Codex seats run commands in Codex's elevated Windows sandbox, the mode set up for Codex on this computer."],
    ["mxc", "Codex seats run commands in Codex's mxc Windows sandbox, the mode set up for Codex on this computer."],
    [
      "unelevated",
      "Codex seats run commands in Codex's unelevated Windows sandbox, the mode set up for Codex on this computer. It stops them writing to the project, but a command they run can reach the network.",
    ],
    [null, "Codex seats can't run commands until a Windows sandbox is set up for Codex. They still answer from their prompt."],
  ];
  for (const [mode, line] of cases) assert.equal(codexSandboxLine(room(mode), WINDOWS), line, String(mode));
});

test("a room saved before Quay read the mode reads as having none", () => {
  assert.match(codexSandboxLine(room(undefined), WINDOWS) ?? "", /can't run commands until a Windows sandbox is set up/);
});

test("a Codex Synthesizer alone is a Codex seat", () => {
  assert.match(codexSandboxLine(room("elevated", "claude", "codex"), WINDOWS) ?? "", /elevated Windows sandbox/);
});

test("a room with no Codex seat, or off Windows, has no line", () => {
  assert.equal(codexSandboxLine(room("elevated", "claude", "claude"), WINDOWS), null);
  assert.equal(codexSandboxLine(room(null, "pig", "claude"), WINDOWS), null);
  for (const mode of ["elevated", "unelevated", "mxc", null]) assert.equal(codexSandboxLine(room(mode), MAC), null);
});

test("a mode Codex doesn't document is refused at the boundary", () => {
  assert.throws(() => room("elevated --x"), /codexWindowsSandbox/);
});

test("while seats are chosen, the line names the mode a room started now would use, once a Codex seat is chosen", () => {
  assert.equal(
    codexSandboxChoiceLine(["claude", "codex"], "unelevated", WINDOWS),
    "Codex seats run commands in Codex's unelevated Windows sandbox, the mode set up for Codex on this computer. It stops them writing to the project, but a command they run can reach the network.",
  );
  assert.equal(
    codexSandboxChoiceLine(["codex"], null, WINDOWS),
    "Codex seats can't run commands until a Windows sandbox is set up for Codex. They still answer from their prompt.",
  );
  assert.equal(codexSandboxChoiceLine(["claude", "pig"], "elevated", WINDOWS), null);
  assert.equal(codexSandboxChoiceLine(["codex"], "elevated", MAC), null);
});
