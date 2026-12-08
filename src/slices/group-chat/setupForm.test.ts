// The New Group chat dialog's form: the limits line, the setup Start sends, and a form filled in
// from a room's record. Pure functions, so the dialog only draws them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formFromRoom, limitsLine, mostTurns, newForm, resizeSeats, setupOf, startBlocker, type SetupForm } from "./setupForm.ts";
import { OPENING, PROBLEM, rawRoom } from "./roomFixtures.ts";
import { parseRoom } from "./roomTypes.ts";

const form = (over: Partial<SetupForm> = {}): SetupForm => ({ ...newForm("claude", () => "k"), ...over });
const seats = (count: number) => resizeSeats(form(), count, (i) => `k${i}`).seats;

test("the limits line shows the most turns, the rounds, the pool, the budget and the unpriced seats", () => {
  // Turns before the gate: p + r × (p + 1) + 1, from the spec's worked example and its edges
  const cases: [SetupForm, string][] = [
    [form(), "Up to 12 turns · 3 rounds · 5 runs at a time · $10 budget · 0 of 3 seats unpriced"],
    [form({ seats: seats(9) }), "Up to 40 turns · 3 rounds · 5 runs at a time · $10 budget · 0 of 10 seats unpriced"],
    [form({ seats: seats(9), roundCap: "5" }), "Up to 60 turns · 5 rounds · 5 runs at a time · $10 budget · 0 of 10 seats unpriced"],
    [form({ roundCap: "1", budget: "" }), "Up to 6 turns · 1 round · 5 runs at a time · no budget · 0 of 3 seats unpriced"],
    [form({ budget: "12.5" }), "Up to 12 turns · 3 rounds · 5 runs at a time · $12.50 budget · 0 of 3 seats unpriced"],
  ];
  for (const [f, line] of cases) assert.equal(limitsLine(f), line);
});

test("with the Debate round on, the limits line counts 2p + r × (p + 1) + 1 turns and names the debate", () => {
  assert.equal(limitsLine(form({ seats: seats(3), debate: true })), "Up to 19 turns · 3 rounds · debate on · 5 runs at a time · $10 budget · 0 of 4 seats unpriced");
  for (let p = 2; p <= 9; p++) {
    for (let r = 1; r <= 5; r++) {
      const off = form({ seats: seats(p), roundCap: String(r) });
      const on = { ...off, debate: true };
      assert.equal(mostTurns(p, r, false), p + r * (p + 1) + 1);
      assert.equal(mostTurns(p, r, true), 2 * p + r * (p + 1) + 1);
      const rounds = `${r} ${r === 1 ? "round" : "rounds"}`;
      assert.ok(limitsLine(off).startsWith(`Up to ${mostTurns(p, r, false)} turns · ${rounds} · 5 runs at a time`), limitsLine(off));
      assert.ok(limitsLine(on).startsWith(`Up to ${mostTurns(p, r, true)} turns · ${rounds} · debate on · 5 runs at a time`), limitsLine(on));
    }
  }
});

test("the Debate round is off in a new form, and the setup Start sends carries it", () => {
  assert.equal(form().debate, false);
  assert.equal(setupOf(form({ problem: "p" })).debate, false);
  assert.equal(setupOf(form({ problem: "p", debate: true })).debate, true);
});

test("the limits line counts each seat on Codex or Antigravity as unpriced, the Synthesizer included", () => {
  const f = form();
  const mixed: SetupForm = {
    ...f,
    seats: [
      { ...f.seats[0], cli: "codex" },
      { ...f.seats[1], cli: "team" },
    ],
    synthesizer: { cli: "antigravity", flags: "" },
  };
  assert.match(limitsLine(mixed), /· 2 of 3 seats unpriced$/);
  assert.match(limitsLine({ ...mixed, teamCli: "codex", synthesizer: { cli: "team", flags: "" } }), /· 3 of 3 seats unpriced$/);
  // OpenCode reports dollars, so a seat on it is priced
  assert.match(limitsLine({ ...mixed, teamCli: "opencode" }), /· 2 of 3 seats unpriced$/);
  assert.match(limitsLine({ ...mixed, teamCli: "opencode", synthesizer: { cli: "opencode", flags: "" } }), /· 1 of 3 seats unpriced$/);
});

test("the limits line leaves out what isn't set within its range, and never estimates dollars or time", () => {
  assert.equal(limitsLine(form({ roundCap: "9" })), "5 runs at a time · $10 budget · 0 of 3 seats unpriced");
  assert.equal(limitsLine(form({ roundCap: "" , budget: "-1" })), "5 runs at a time · 0 of 3 seats unpriced");
  for (const f of [form(), form({ seats: seats(9), roundCap: "5" })]) {
    const line = limitsLine(f);
    assert.ok(!/minute|hour|\bmin\b|cost|estimate/i.test(line), line);
    assert.equal(line.match(/\$/g)?.length ?? 0, 1, line);
  }
});

test("the seat count runs from 2 to 9 and keeps the rows already set", () => {
  const f = form();
  const set: SetupForm = { ...f, seats: [{ ...f.seats[0], perspective: "Security" }, f.seats[1]] };
  assert.equal(resizeSeats(set, 1, (i) => `n${i}`).seats.length, 2);
  assert.equal(resizeSeats(set, 12, (i) => `n${i}`).seats.length, 9);
  const grown = resizeSeats(set, 4, (i) => `n${i}`).seats;
  assert.deepEqual(
    grown.map((s) => [s.key, s.perspective, s.cli]),
    [
      ["k", "Security", "team"],
      ["k", "", "team"],
      ["n2", "", "team"],
      ["n3", "", "team"],
    ],
  );
  assert.deepEqual(
    resizeSeats({ ...set, seats: grown }, 3, (i) => `x${i}`).seats.map((s) => s.key),
    ["k", "k", "n2"],
  );
});

test("Start sends each seat's CLI and flags, the team's where it takes the team default, and the limits as numbers", () => {
  const f = form();
  const set: SetupForm = {
    ...f,
    problem: "  Pick a cache.  ",
    teamCli: "claude",
    teamFlags: "--model opus",
    seats: [
      { ...f.seats[0], perspective: " Security " },
      { ...f.seats[1], cli: "codex", flags: "-m o3" },
    ],
    synthesizer: { cli: "team", flags: "ignored while on the team" },
    roundCap: "2",
    turnTimeout: "15",
    budget: "",
  };
  assert.deepEqual(setupOf(set), {
    problem: "Pick a cache.",
    participants: [
      { cli: "claude", perspective: "Security", flags: "--model opus" },
      { cli: "codex", perspective: "", flags: "-m o3" },
    ],
    synthesizer: { cli: "claude", flags: "--model opus" },
    roundCap: 2,
    turnTimeoutMinutes: 15,
    budget: null,
    debate: false,
  });
  assert.equal(setupOf({ ...set, budget: "7.5" }).budget, 7.5);
});

test("Start waits for a problem, limits in their ranges and installed CLIs, and says why", () => {
  const all = new Set(["claude", "codex", "pig", "antigravity"] as const);
  const ready = { ...form(), problem: "Pick a cache." };
  assert.equal(startBlocker(ready, all), null);
  const cases: [SetupForm, string][] = [
    [form(), "Write the problem for the room to work on."],
    [{ ...ready, roundCap: "0" }, "The round cap is a whole number of rounds from 1 to 5."],
    [{ ...ready, turnTimeout: "31" }, "The turn timeout is a whole number of minutes from 2 to 30."],
    [{ ...ready, budget: "0" }, "The room budget is more than $0 and at most $10,000, or empty for No budget."],
    [{ ...ready, budget: "abc" }, "Write the budget in dollars, such as 15 or 12.50."],
  ];
  for (const [f, why] of cases) assert.equal(startBlocker(f, all), why);
  const noCodex = new Set(["claude", "pig", "antigravity"] as const);
  assert.equal(startBlocker({ ...ready, seats: [ready.seats[0], { ...ready.seats[1], cli: "codex" }] }, noCodex), "Codex isn't installed: pick another CLI for seat 2.");
  assert.equal(startBlocker({ ...ready, teamCli: "codex" }, noCodex), "Codex isn't installed: pick another team CLI.");
  assert.equal(startBlocker({ ...ready, synthesizer: { cli: "codex", flags: "" } }, noCodex), "Codex isn't installed: pick another CLI for the Synthesizer.");
});

test("New Group chat from a record fills in the problem, the seats, their perspectives and the limits", () => {
  const raw: Record<string, unknown> = {
    ...rawRoom(OPENING, [
      ["seat-1", "answered"],
      ["seat-2", "answered"],
    ]),
    status: "stopped",
    setup: { problem: PROBLEM, roundCap: 2, turnTimeoutMinutes: 20 },
    budgetUsd: 12.5,
    seats: [
      { id: "seat-1", name: "Security", cli: "claude", sessionId: "s", perspective: "Security", flags: ["--model", "opus"] },
      { id: "seat-2", name: "Codex", cli: "codex", sessionId: "s", perspective: null, flags: [] },
      { id: "seat-3", name: "Testing", cli: "claude", sessionId: "s", perspective: "Testing", flags: ["--model", "opus"] },
    ],
    synthesizer: { id: "synthesizer", name: "Synthesizer", cli: "pig", sessionId: "s", perspective: null, flags: [] },
  };
  let n = 0;
  const filled = formFromRoom(parseRoom(raw), () => `r${n++}`);
  assert.equal(filled.problem, PROBLEM);
  assert.deepEqual([filled.teamCli, filled.teamFlags], ["claude", "--model opus"]);
  assert.deepEqual(
    filled.seats.map((s) => [s.key, s.perspective, s.cli, s.flags]),
    [
      ["r0", "Security", "team", ""],
      ["r1", "", "codex", ""],
      ["r2", "Testing", "team", ""],
    ],
  );
  assert.deepEqual(filled.synthesizer, { cli: "pig", flags: "" });
  assert.deepEqual([filled.roundCap, filled.turnTimeout, filled.budget], ["2", "20", "12.5"]);
  // The same room again, with nothing carried over but the setup
  assert.deepEqual(setupOf(filled).participants, [
    { cli: "claude", perspective: "Security", flags: "--model opus" },
    { cli: "codex", perspective: "", flags: "" },
    { cli: "claude", perspective: "Testing", flags: "--model opus" },
  ]);
  raw.budgetUsd = null;
  assert.equal(formFromRoom(parseRoom(raw), () => "k").budget, "");
});

test("New Group chat from a record copies the record's Debate round, and an older record's is off", () => {
  const raw = (setup: Record<string, unknown>) => ({ ...rawRoom(OPENING, []), status: "stopped", setup: { problem: PROBLEM, roundCap: 2, ...setup } });
  assert.equal(formFromRoom(parseRoom(raw({ debate: true })), () => "k").debate, true);
  assert.equal(formFromRoom(parseRoom(raw({ debate: false })), () => "k").debate, false);
  assert.equal(formFromRoom(parseRoom(raw({})), () => "k").debate, false, "a record saved before the Debate round");
  assert.equal(setupOf(formFromRoom(parseRoom(raw({ debate: true })), () => "k")).debate, true);
});
