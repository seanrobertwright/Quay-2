/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHORD_PREFIXES } from "../workspace/chordPrefix.ts";
import {
  ariaKeyShortcuts,
  chordLabel,
  commandFor,
  focusRegion,
  KEY_ENTRIES,
  shortcutLabel,
  type FocusRegion,
  type KeyLike,
} from "./keymap.ts";

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  code: "",
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});
const ctrl = (k: string, mods: Partial<KeyLike> = {}) => key(k, { ctrlKey: true, ...mods });
const cmd = (k: string, mods: Partial<KeyLike> = {}) => key(k, { metaKey: true, ...mods });

const ALL_REGIONS: FocusRegion[] = ["text", "node", "canvas", "other"];
const route = (e: KeyLike, region: FocusRegion, mac = false) => commandFor(e, region, mac);

test("Mod is Ctrl on Windows and Linux and Cmd on macOS", () => {
  assert.equal(route(ctrl("z"), "other"), "undo");
  assert.equal(route(cmd("z"), "other"), null);
  assert.equal(route(cmd("z"), "other", true), "undo");
  assert.equal(route(ctrl("z"), "other", true), null);
});

test("Mod+S and Escape work in every region, text fields included", () => {
  for (const region of ALL_REGIONS) {
    assert.equal(route(ctrl("s"), region), "save");
    assert.equal(route(key("Escape"), region), "escape");
  }
});

test("in a text field everything else goes to the field, native undo included", () => {
  for (const e of [ctrl("z"), ctrl("y"), ctrl("z", { shiftKey: true }), ctrl("c"), ctrl("x"), ctrl("v"), ctrl("d"), key("Delete"), key("Backspace"), ctrl("a"), key("?", { shiftKey: true }), ctrl("0")]) {
    assert.equal(route(e, "text"), null, `${e.key} in a text field`);
  }
});

test("undo and redo work outside text fields, on Mod+Shift+Z or Mod+Y for redo", () => {
  for (const region of ["canvas", "other"] as const) {
    assert.equal(route(ctrl("z"), region), "undo");
    assert.equal(route(ctrl("Z", { shiftKey: true }), region), "redo");
    assert.equal(route(ctrl("y"), region), "redo");
  }
});

test("canvas keys need focus in the canvas", () => {
  const canvasKeys: [KeyLike, string][] = [
    [ctrl("c"), "copy"],
    [ctrl("x"), "cut"],
    [ctrl("v"), "paste"],
    [ctrl("d"), "duplicate"],
    [key("Delete"), "delete"],
    [key("Backspace"), "delete"],
    [ctrl("a"), "select-all"],
    [key("!", { shiftKey: true, code: "Digit1" }), "fit-view"],
    [ctrl("="), "zoom-in"],
    [ctrl("+", { shiftKey: true }), "zoom-in"],
    [ctrl("-"), "zoom-out"],
    [ctrl("0"), "zoom-reset"],
    [key("?", { shiftKey: true }), "help"],
    [key("A", { shiftKey: true }), "auto-arrange"],
  ];
  for (const [e, command] of canvasKeys) {
    assert.equal(route(e, "canvas"), command, `${e.key} in the canvas`);
    assert.equal(route(e, "node"), command, `${e.key} on a node`);
    assert.equal(route(e, "other"), null, `${e.key} outside the canvas`);
  }
});

test("Mod+F opens Go to node anywhere in the builder, text fields included", () => {
  for (const region of ALL_REGIONS) assert.equal(route(ctrl("f"), region), "go-to-node");
  assert.equal(route(cmd("f"), "text", true), "go-to-node");
});

test("arrow keys nudge in the canvas, with or without Shift, but not in a field", () => {
  for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
    for (const region of ["canvas", "node"] as const) {
      assert.equal(route(key(k), region), "nudge");
      assert.equal(route(key(k, { shiftKey: true }), region), "nudge");
    }
    assert.equal(route(key(k), "text"), null);
    assert.equal(route(key(k), "other"), null);
  }
});

test("Enter, Space, Shift+Space and the menu keys act on a focused node only", () => {
  const nodeKeys: [KeyLike, string][] = [
    [key("Enter"), "select"],
    [key(" "), "select"],
    [key(" ", { shiftKey: true }), "add-to-selection"],
    [key("F10", { shiftKey: true }), "context-menu"],
    [key("ContextMenu"), "context-menu"],
  ];
  for (const [e, command] of nodeKeys) {
    assert.equal(route(e, "node"), command, `${e.key} on a node`);
    // A palette button, a menu item or a chip keeps its own Enter and Space.
    assert.equal(route(e, "canvas"), null, `${e.key} elsewhere in the canvas`);
    assert.equal(route(e, "other"), null);
    assert.equal(route(e, "text"), null);
  }
  assert.equal(route(key("F10"), "node"), null, "F10 alone is not the menu key");
});

test("the builder never takes Quay's own keys", () => {
  for (const region of ALL_REGIONS) {
    assert.equal(route(ctrl("b"), region), null);
    assert.equal(route(ctrl("B", { shiftKey: true }), region), null);
    assert.equal(route(ctrl("k"), region), null);
    assert.equal(route(cmd("k"), region, true), null);
    for (let d = 1; d <= 9; d++) assert.equal(route(key(String(d), { altKey: true }), region), null);
  }
});

test("extra modifiers don't match: AltGr, Ctrl with Cmd, and Shift where it isn't asked for", () => {
  assert.equal(route(ctrl("z", { altKey: true }), "canvas"), null);
  assert.equal(route(ctrl("z", { metaKey: true }), "canvas"), null);
  assert.equal(route(ctrl("s", { shiftKey: true }), "canvas"), null);
  assert.equal(route(key("Delete", { shiftKey: true }), "canvas"), null);
  assert.equal(route(key("1"), "canvas"), null, "a plain 1 isn't Shift+1");
  assert.equal(route(key("a"), "canvas"), null, "a plain A isn't Shift+A");
  assert.equal(route(key("A", { shiftKey: true, altKey: true }), "canvas"), null);
});

test("each command appears in the table once, with at least one chord", () => {
  const commands = KEY_ENTRIES.map((e) => e.command);
  assert.equal(new Set(commands).size, commands.length);
  for (const entry of KEY_ENTRIES) assert.ok(entry.chords.length > 0, entry.command);
});

test("hints and aria-keyshortcuts come from the same table", () => {
  assert.equal(shortcutLabel("save", false), "Ctrl+S");
  assert.equal(shortcutLabel("save", true), "Cmd+S");
  assert.equal(shortcutLabel("redo", false), "Ctrl+Shift+Z");
  assert.equal(shortcutLabel("fit-view", false), "Shift+1");
  assert.equal(shortcutLabel("help", false), "?");
  assert.equal(shortcutLabel("auto-arrange", false), "Shift+A");
  assert.equal(ariaKeyShortcuts("redo", false), "Control+Shift+Z Control+Y");
  assert.equal(ariaKeyShortcuts("undo", true), "Meta+Z");
  assert.equal(shortcutLabel("go-to-node", false), "Ctrl+F");
  assert.equal(shortcutLabel("context-menu", false), "Shift+F10");
  assert.equal(ariaKeyShortcuts("select", false), "Enter Space");
  assert.equal(ariaKeyShortcuts("add-to-selection", false), "Shift+Space");
  assert.equal(ariaKeyShortcuts("nudge", false), "ArrowLeft ArrowRight ArrowUp ArrowDown");
});

test("the help names keys a person can read", () => {
  assert.equal(chordLabel({ key: " " }, false), "Space");
  assert.equal(chordLabel({ key: "ArrowLeft", shift: "any" }, false), "←");
  assert.equal(chordLabel({ key: "ContextMenu" }, false), "Menu");
});

// Duck-typed targets, as ctrlBPrefix's tests use.
const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, ...extra }) as unknown as EventTarget;

test("the focus region is text for typed-into fields, node on a card, canvas inside the canvas, other elsewhere", () => {
  const canvasChild = el("div");
  const card = el("div");
  const canvas = { contains: (t: unknown) => t === canvasChild || t === card, isNode: (t: unknown) => t === card };
  assert.equal(focusRegion(card, canvas), "node");
  assert.equal(focusRegion(el("input", { type: "text" }), canvas), "text");
  assert.equal(focusRegion(el("textarea"), canvas), "text");
  assert.equal(focusRegion(el("input", { type: "checkbox" }), canvas), "other");
  assert.equal(focusRegion(el("button"), canvas), "other");
  assert.equal(focusRegion(canvasChild, canvas), "canvas");
  assert.equal(focusRegion(canvasChild, null), "other");
});

test("of the chord prefixes the operator can pick, only Ctrl+A is also a builder key", () => {
  const taken = CHORD_PREFIXES.filter((prefix) => {
    const press = key(prefix.shift ? prefix.key.toUpperCase() : prefix.key, {
      ctrlKey: prefix.ctrl,
      shiftKey: prefix.shift,
      altKey: prefix.alt,
    });
    return ALL_REGIONS.some((region) => route(press, region) !== null);
  });
  // With Ctrl+A picked, the first press starts a chord and the second reaches the builder.
  assert.deepEqual(taken.map((prefix) => prefix.label), ["Ctrl+A"]);
  assert.equal(route(ctrl("a"), "canvas"), "select-all");
});
