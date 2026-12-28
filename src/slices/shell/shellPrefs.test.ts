// Unit tests for the shell preferences (#647): the Settings dialog's app-wide settings, kept per
// machine, validated on load, and discrete settings exposed as `Preferences: …` palette commands.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readShellPrefs, writeShellPref, preferenceCommands, parseSpendLimit, shellSetting } from "./shellPrefs.ts";
import { memoryStorage } from "../companion/fixtures/companionFixtures.ts";

test("with nothing stored every setting reads its default", () => {
  assert.deepEqual(readShellPrefs(memoryStorage()), {
    piePalette: "spectrum",
    pieLabelOutline: true,
    pieDisplayDelayMs: 150,
    mergeUndoSeconds: 5,
    companionOpensOn: "pull-request",
    chordPrefix: "ctrl-shift-b",
    statusBar: true,
    soundChime: true,
    chimeVolume: 0.3,
    dailySpendLimitUsd: null,
  });
});

test("a value set is read back by a later read of the same storage, as after a restart", () => {
  const storage = memoryStorage();
  writeShellPref(storage, "piePalette", "sunset");
  writeShellPref(storage, "pieLabelOutline", false);
  writeShellPref(storage, "pieDisplayDelayMs", 0);
  writeShellPref(storage, "mergeUndoSeconds", 0);
  writeShellPref(storage, "companionOpensOn", "activity");
  writeShellPref(storage, "chordPrefix", "alt-q");
  writeShellPref(storage, "statusBar", false);
  writeShellPref(storage, "soundChime", false);
  writeShellPref(storage, "chimeVolume", 0.75);
  writeShellPref(storage, "dailySpendLimitUsd", 25.5);
  assert.deepEqual(readShellPrefs(storage), {
    piePalette: "sunset",
    pieLabelOutline: false,
    pieDisplayDelayMs: 0,
    mergeUndoSeconds: 0,
    companionOpensOn: "activity",
    chordPrefix: "alt-q",
    statusBar: false,
    soundChime: false,
    chimeVolume: 0.75,
    dailySpendLimitUsd: 25.5,
  });
});

test("a bad stored value reads as that setting's default and leaves the others alone", () => {
  const prefs = readShellPrefs(
    memoryStorage({
      quay_pie_palette: "toString",
      quay_pie_label_outline: "yes",
      quay_pie_display_delay_ms: "200",
      quay_merge_undo_seconds: "NaN",
      quay_companion_opens_on: "repository",
      quay_chord_prefix: "Ctrl+B",
      quay_status_bar: "1",
      quay_chime_enabled: "",
      quay_chime_volume: "loud",
      quay_daily_spend_limit_usd: "NaN",
    })
  );
  assert.deepEqual(prefs, {
    piePalette: "spectrum",
    pieLabelOutline: true,
    pieDisplayDelayMs: 150,
    mergeUndoSeconds: 5,
    companionOpensOn: "pull-request",
    chordPrefix: "ctrl-shift-b",
    statusBar: true,
    soundChime: true,
    chimeVolume: 0.3,
    dailySpendLimitUsd: null,
  });
  assert.equal(readShellPrefs(memoryStorage({ quay_merge_undo_seconds: "10", quay_pie_display_delay_ms: " 300" })).mergeUndoSeconds, 10);
  assert.equal(readShellPrefs(memoryStorage({ quay_pie_display_delay_ms: " 300" })).pieDisplayDelayMs, 150);
  assert.equal(readShellPrefs(memoryStorage({ quay_chime_volume: "" })).chimeVolume, 0.3);
  assert.equal(readShellPrefs(memoryStorage({ quay_chime_volume: "Infinity" })).chimeVolume, 0.3);
  assert.equal(readShellPrefs(memoryStorage({ quay_chime_volume: "0" })).chimeVolume, 0.05);
  assert.equal(readShellPrefs(memoryStorage({ quay_chime_volume: "-0.2" })).chimeVolume, 0.05);
  assert.equal(readShellPrefs(memoryStorage({ quay_chime_volume: "1.8" })).chimeVolume, 1);
});

test("chimeVolume rejects non-finite writes and clamps out-of-range values", () => {
  const storage = memoryStorage();
  writeShellPref(storage, "chimeVolume", Number.NaN);
  assert.equal(storage.data.has("quay_chime_volume"), false);
  writeShellPref(storage, "chimeVolume", 2);
  assert.equal(readShellPrefs(storage).chimeVolume, 1);
  writeShellPref(storage, "chimeVolume", -1);
  assert.equal(readShellPrefs(storage).chimeVolume, 0.05);
});

test("the daily spend limit reads as no limit unless a positive amount within range is stored", () => {
  const limit = (stored: string) => readShellPrefs(memoryStorage({ quay_daily_spend_limit_usd: stored })).dailySpendLimitUsd;
  assert.equal(limit("20"), 20);
  assert.equal(limit("12.5"), 12.5);
  for (const bad of ["", "  ", "0", "-5", "NaN", "Infinity", "1e3", "0x10", "12abc", "1000001"]) {
    assert.equal(limit(bad), null, `stored ${JSON.stringify(bad)}`);
  }
});

test("the daily spend limit is cleared by null and ignores a value it does not take", () => {
  const storage = memoryStorage();
  writeShellPref(storage, "dailySpendLimitUsd", 30);
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2_000_000]) {
    writeShellPref(storage, "dailySpendLimitUsd", bad);
    assert.equal(readShellPrefs(storage).dailySpendLimitUsd, 30, `wrote ${bad}`);
  }
  writeShellPref(storage, "dailySpendLimitUsd", null);
  assert.equal(readShellPrefs(storage).dailySpendLimitUsd, null);
});

test("parseSpendLimit takes an empty entry as no limit and a dollar amount as the limit", () => {
  assert.deepEqual(parseSpendLimit(""), { ok: true, value: null });
  assert.deepEqual(parseSpendLimit("   "), { ok: true, value: null });
  assert.deepEqual(parseSpendLimit("25"), { ok: true, value: 25 });
  assert.deepEqual(parseSpendLimit(" $7.50 "), { ok: true, value: 7.5 });
  assert.deepEqual(parseSpendLimit(".5"), { ok: true, value: 0.5 });
  for (const bad of ["0", "0.00", "-3", "abc", "NaN", "1e3", "12.345", "$", "1,000", "1000001"]) {
    const result = parseSpendLimit(bad);
    assert.equal(result.ok, false, `entry ${JSON.stringify(bad)}`);
    if (!result.ok) assert.ok(result.error.length > 0);
  }
});

test("the companion and the chime read the values the Settings dialog stores", async () => {
  const { companionPrefs } = await import("../companion/companionPrefs.ts");
  const storage = memoryStorage();
  writeShellPref(storage, "companionOpensOn", "ticket");
  assert.equal(companionPrefs(storage).readOpensOn(), "ticket");
  writeShellPref(storage, "soundChime", false);
  assert.equal(storage.data.get("quay_chime_enabled"), "false");
  writeShellPref(storage, "chimeVolume", 0.6);
  assert.equal(storage.data.get("quay_chime_volume"), "0.6");
});

test("every choice is a Preferences palette command per value, and every toggle one command that flips it", () => {
  const prefs = readShellPrefs(memoryStorage({ quay_chime_enabled: "false" }));
  const commands = preferenceCommands(prefs);
  assert.deepEqual(
    commands.map((c) => [c.title, c.current]),
    [
      ["Preferences: Pie palette: Spectrum", true],
      ["Preferences: Pie palette: Cyan + magenta", false],
      ["Preferences: Pie palette: Cyan + orange", false],
      ["Preferences: Pie palette: Lime + cyan", false],
      ["Preferences: Pie palette: Pink + yellow", false],
      ["Preferences: Pie palette: Ice white + green", false],
      ["Preferences: Pie label outline: Turn off", false],
      ["Preferences: Pie display delay: None", false],
      ["Preferences: Pie display delay: 150 ms", true],
      ["Preferences: Pie display delay: 300 ms", false],
      ["Preferences: Merge undo window: Off", false],
      ["Preferences: Merge undo window: 3 s", false],
      ["Preferences: Merge undo window: 5 s", true],
      ["Preferences: Merge undo window: 10 s", false],
      ["Preferences: Companion opens on: Pull request", true],
      ["Preferences: Companion opens on: Ticket", false],
      ["Preferences: Companion opens on: Activity", false],
      ["Preferences: Chord prefix: Ctrl+Shift+B", true],
      ["Preferences: Chord prefix: Ctrl+B", false],
      ["Preferences: Chord prefix: Ctrl+A", false],
      ["Preferences: Chord prefix: Alt+Q", false],
      ["Preferences: Chord prefix: Ctrl+Space", false],
      ["Preferences: Status bar: Turn off", false],
      ["Preferences: Sound chime: Turn on", false],
    ]
  );
  assert.equal(new Set(commands.map((c) => c.id)).size, commands.length, "ids are unique");
});

test("running a Preferences command stores its value", () => {
  const storage = memoryStorage();
  const set = (title: string) => {
    const command = preferenceCommands(readShellPrefs(storage)).find((c) => c.title === title);
    assert.ok(command, title);
    writeShellPref(storage, command.key, command.value);
  };
  set("Preferences: Merge undo window: 10 s");
  set("Preferences: Pie label outline: Turn off");
  assert.equal(readShellPrefs(storage).mergeUndoSeconds, 10);
  assert.equal(readShellPrefs(storage).pieLabelOutline, false);
  set("Preferences: Pie label outline: Turn on");
  assert.equal(readShellPrefs(storage).pieLabelOutline, true);
});

test("the chord prefix is stored by its id, and a value that is not on the list is neither stored nor read", () => {
  const storage = memoryStorage();
  writeShellPref(storage, "chordPrefix", "ctrl-a");
  assert.equal(storage.data.get("quay_chord_prefix"), "ctrl-a");
  assert.equal(readShellPrefs(storage).chordPrefix, "ctrl-a");

  writeShellPref(storage, "chordPrefix", "ctrl-k" as never);
  assert.equal(storage.data.get("quay_chord_prefix"), "ctrl-a", "a prefix off the list is not stored");
  for (const stored of ["", "ctrl-k", "CTRL-A", " ctrl-a", "toString", "0"]) {
    assert.equal(readShellPrefs(memoryStorage({ quay_chord_prefix: stored })).chordPrefix, "ctrl-shift-b", JSON.stringify(stored));
  }
});

test("each chord prefix option says what picking it takes from the terminal", () => {
  const setting = shellSetting("chordPrefix");
  assert.deepEqual(
    setting.options.map((option) => option.label),
    ["Ctrl+Shift+B", "Ctrl+B", "Ctrl+A", "Alt+Q", "Ctrl+Space"]
  );
  for (const option of setting.options) assert.ok(option.detail, option.label);
  // Its palette command says it too, since picking there applies at once.
  const commands = preferenceCommands(readShellPrefs(memoryStorage())).filter((c) => c.key === "chordPrefix");
  assert.deepEqual(
    commands.map((c) => c.detail),
    setting.options.map((option) => option.detail)
  );
});
