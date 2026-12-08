// Group chat presets as pure functions: the built-in presets, a form filled in from a preset, the
// draft Save this team as a preset sends, and the parse of the saved presets the store returns.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_PRESETS, formFromPreset, parsePresets, presetDraftOf, saveBlocker, type GroupChatPreset } from "./presets.ts";
import { newForm, type SetupForm } from "./setupForm.ts";

test("the built-in presets are Codebase Review, Architecture Review and Bug Triage, with the spec's perspectives", () => {
  assert.deepEqual(
    BUILTIN_PRESETS.map((p) => [p.title, p.seats.map((s) => s.perspective)]),
    [
      ["Codebase Review", ["Architecture", "Security", "Performance", "Testing", "Maintainability"]],
      ["Architecture Review", ["Simplicity", "Scalability", "Failure modes", "Migration path"]],
      ["Bug Triage", ["Reproduction", "Root cause", "Regression risk"]],
    ],
  );
  assert.ok(BUILTIN_PRESETS.every((p) => p.debate === false), "every built-in preset leaves the Debate round off");
});

const keys = () => {
  let n = 0;
  return () => `k${(n += 1)}`;
};

test("a built-in preset fills in the seats and their perspectives and keeps the problem and the team CLI", () => {
  const before = { ...newForm("codex", keys()), problem: "Why does the build hang?", teamFlags: "-m o3", roundCap: "5", budget: "" };
  const form = formFromPreset(before, BUILTIN_PRESETS[2], keys());
  assert.equal(form.problem, "Why does the build hang?");
  assert.equal(form.teamCli, "codex");
  assert.equal(form.teamFlags, "-m o3");
  assert.deepEqual(
    form.seats.map((s) => [s.perspective, s.cli, s.flags]),
    [
      ["Reproduction", "team", ""],
      ["Root cause", "team", ""],
      ["Regression risk", "team", ""],
    ],
  );
  assert.deepEqual([form.roundCap, form.turnTimeout, form.budget], ["3", "10", "10"]);
  assert.equal(new Set(form.seats.map((s) => s.key)).size, 3);
  // A built-in preset turns off a Debate round the form had on
  assert.equal(formFromPreset({ ...before, debate: true }, BUILTIN_PRESETS[2], keys()).debate, false);
});

test("an operator's preset fills in its team CLI, its seats' overrides, the Synthesizer and its limits", () => {
  const preset: GroupChatPreset = {
    id: "custom-1",
    title: "Ours",
    description: "",
    seats: [
      { perspective: "Security", cli: "team", flags: "" },
      { perspective: "", cli: "pig", flags: "--thinking high" },
    ],
    team: { cli: "opencode", flags: "--variant high" },
    synthesizer: { cli: "claude", flags: "--model opus" },
    roundCap: 2,
    turnTimeoutMinutes: 20,
    budgetUsd: null,
    debate: true,
    builtIn: false,
  };
  const form = formFromPreset({ ...newForm("claude", keys()), problem: "Kept" }, preset, keys());
  assert.equal(form.debate, true, "loading the preset ticks the Debate round box");
  assert.equal(form.problem, "Kept");
  assert.deepEqual([form.teamCli, form.teamFlags], ["opencode", "--variant high"]);
  assert.deepEqual(form.synthesizer, { cli: "claude", flags: "--model opus" });
  assert.deepEqual(
    form.seats.map((s) => [s.perspective, s.cli, s.flags]),
    [
      ["Security", "team", ""],
      ["", "pig", "--thinking high"],
    ],
  );
  assert.deepEqual([form.roundCap, form.turnTimeout, form.budget], ["2", "20", ""]);
});

test("the store's presets parse into the operator's own, and a malformed one is refused", () => {
  const raw = {
    id: "custom-1",
    title: "Ours",
    description: "Our usual review",
    seats: [
      { perspective: "Security", cli: null, flags: "" },
      { perspective: "", cli: "pig", flags: "--thinking high" },
    ],
    teamCli: "opencode",
    teamFlags: "--variant high",
    synthesizer: { cli: "claude", flags: "--model opus" },
    roundCap: 2,
    turnTimeoutMinutes: 20,
    budgetUsd: null,
  };
  assert.deepEqual(parsePresets([raw]), [
    {
      id: "custom-1",
      title: "Ours",
      description: "Our usual review",
      seats: [
        { perspective: "Security", cli: "team", flags: "" },
        { perspective: "", cli: "pig", flags: "--thinking high" },
      ],
      team: { cli: "opencode", flags: "--variant high" },
      synthesizer: { cli: "claude", flags: "--model opus" },
      roundCap: 2,
      turnTimeoutMinutes: 20,
      budgetUsd: null,
      debate: false,
      builtIn: false,
    },
  ]);
  // The raw preset above was saved before the Debate round; one saved with it on keeps it
  assert.equal(parsePresets([{ ...raw, debate: true }])[0].debate, true);
  assert.equal(parsePresets([{ ...raw, debate: false }])[0].debate, false);
  assert.throws(() => parsePresets([{ ...raw, debate: "yes" }]), /preset/);
  assert.throws(() => parsePresets("not a list"), /presets/);
  assert.throws(() => parsePresets([{ ...raw, teamCli: "notepad" }]), /preset/);
  assert.throws(() => parsePresets([{ ...raw, roundCap: "3" }]), /preset/);
  assert.throws(() => parsePresets([{ ...raw, seats: [{ perspective: "A", cli: "vim", flags: "" }] }]), /preset/);
});

test("Save this team as a preset sends the seats, the CLI defaults and the limits, with the name and description", () => {
  const form: SetupForm = {
    ...newForm("codex", keys()),
    problem: "Not saved",
    teamFlags: " -m o3 ",
    synthesizer: { cli: "claude", flags: "--model opus" },
    roundCap: "4",
    turnTimeout: "12",
    budget: "",
    debate: true,
  };
  form.seats = [
    { key: "a", perspective: " Security ", cli: "team", flags: "ignored" },
    { key: "b", perspective: "", cli: "pig", flags: " --thinking high " },
  ];
  assert.deepEqual(presetDraftOf(form, " Ours ", " Our usual review "), {
    title: "Ours",
    description: "Our usual review",
    seats: [
      { perspective: "Security", cli: null, flags: "" },
      { perspective: "", cli: "pig", flags: "--thinking high" },
    ],
    teamCli: "codex",
    teamFlags: "-m o3",
    synthesizer: { cli: "claude", flags: "--model opus" },
    roundCap: 4,
    turnTimeoutMinutes: 12,
    budgetUsd: null,
    debate: true,
  });
  assert.equal(presetDraftOf(newForm("codex", keys()), "Ours", "").debate, false);
});

test("Save waits for a name that isn't a built-in title and limits in their ranges", () => {
  const form = newForm("claude", keys());
  assert.equal(saveBlocker(form, "Ours"), null);
  assert.equal(saveBlocker(form, "  "), "Give the preset a name.");
  assert.match(saveBlocker(form, " bug triage ") ?? "", /built-in preset/);
  assert.match(saveBlocker({ ...form, roundCap: "9" }, "Ours") ?? "", /round cap/);
  assert.match(saveBlocker({ ...form, turnTimeout: "" }, "Ours") ?? "", /turn timeout/);
  assert.match(saveBlocker({ ...form, budget: "-1" }, "Ours") ?? "", /budget/);
});
