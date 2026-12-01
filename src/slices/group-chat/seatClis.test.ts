// The CLIs a seat can run on, as the New Group chat dialog names them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SEAT_CLIS, teamLine } from "./seatClis.ts";

test("Codex, PiG and OpenCode are offered beside Claude", () => {
  assert.deepEqual(
    SEAT_CLIS.map((cli) => cli.label),
    ["Claude", "Codex", "PiG", "OpenCode"],
  );
});

test("the team line names each CLI once", () => {
  const cases: [Parameters<typeof teamLine>[0], string][] = [
    [["claude", "claude"], "Team: 2 participant seats on Claude, read-only while they deliberate."],
    [["codex", "claude"], "Team: 2 participant seats on Codex and Claude, read-only while they deliberate."],
    [["codex", "codex", "claude"], "Team: 3 participant seats on Codex and Claude, read-only while they deliberate."],
    [["claude", "codex", "pig"], "Team: 3 participant seats on Claude, Codex and PiG, read-only while they deliberate."],
    [["opencode", "claude"], "Team: 2 participant seats on OpenCode and Claude, read-only while they deliberate."],
  ];
  for (const [clis, line] of cases) assert.equal(teamLine(clis), line);
});
