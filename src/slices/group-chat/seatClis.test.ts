// The CLIs a seat can run on, as the New Group chat dialog names them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SEAT_CLIS } from "./seatClis.ts";

test("Codex, PiG and Antigravity are offered beside Claude", () => {
  assert.deepEqual(
    SEAT_CLIS.map((cli) => cli.label),
    ["Claude", "Codex", "PiG", "Antigravity"],
  );
});
