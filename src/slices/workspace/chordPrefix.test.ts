/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHORD_PREFIXES,
  DEFAULT_CHORD_PREFIX,
  chordHint,
  chordPrefix,
  isChordPrefixKey,
  type ChordPrefixId,
  type PrefixKeyEvent,
} from "./chordPrefix.ts";

/** A keydown with only the modifiers named. */
function key(key: string, mods: Partial<Omit<PrefixKeyEvent, "key">> = {}): PrefixKeyEvent {
  return { key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods };
}

/** The keydown each chord prefix is, as the browser reports it. */
const PRESS: Record<ChordPrefixId, PrefixKeyEvent> = {
  "ctrl-shift-b": key("B", { ctrlKey: true, shiftKey: true }),
  "ctrl-b": key("b", { ctrlKey: true }),
  "ctrl-a": key("a", { ctrlKey: true }),
  "alt-q": key("q", { altKey: true }),
  "ctrl-space": key(" ", { ctrlKey: true }),
};

test("the default chord prefix is Ctrl+Shift+B, listed first", () => {
  assert.equal(DEFAULT_CHORD_PREFIX, "ctrl-shift-b");
  assert.equal(CHORD_PREFIXES[0].id, DEFAULT_CHORD_PREFIX);
  assert.deepEqual(
    CHORD_PREFIXES.map((prefix) => prefix.label),
    ["Ctrl+Shift+B", "Ctrl+B", "Ctrl+A", "Alt+Q", "Ctrl+Space"]
  );
});

test("each chord prefix matches its own keydown and no other prefix's", () => {
  for (const prefix of CHORD_PREFIXES) {
    for (const other of CHORD_PREFIXES) {
      assert.equal(
        isChordPrefixKey(prefix, PRESS[other.id]),
        prefix.id === other.id,
        `${prefix.label} against a ${other.label} keydown`
      );
    }
  }
});

test("Caps Lock, which upper-cases the key, does not stop a prefix matching", () => {
  assert.equal(isChordPrefixKey(chordPrefix("ctrl-b"), key("B", { ctrlKey: true })), true);
  assert.equal(isChordPrefixKey(chordPrefix("alt-q"), key("Q", { altKey: true })), true);
});

test("AltGr, which Windows reports as Ctrl+Alt, is no chord prefix", () => {
  for (const prefix of CHORD_PREFIXES) {
    assert.equal(isChordPrefixKey(prefix, key(prefix.key, { ctrlKey: true, altKey: true })), false, prefix.label);
  }
});

test("a prefix's key with the Windows or Cmd key held is not the prefix", () => {
  for (const prefix of CHORD_PREFIXES) {
    assert.equal(isChordPrefixKey(prefix, { ...PRESS[prefix.id], metaKey: true }), false, prefix.label);
  }
});

test("only the default prefix keeps a second press; the others leave it for the terminal", () => {
  assert.deepEqual(
    CHORD_PREFIXES.filter((prefix) => !prefix.secondPressPasses).map((prefix) => prefix.id),
    [DEFAULT_CHORD_PREFIX]
  );
});

test("a chord hint names the chosen prefix and keeps the key as written", () => {
  assert.equal(chordHint("ctrl-shift-b")("z"), "Ctrl+Shift+B z");
  assert.equal(chordHint("ctrl-a")("N"), "Ctrl+A N");
  assert.equal(chordHint("alt-q")("1..9"), "Alt+Q 1..9");
  assert.equal(chordHint("ctrl-space")('"'), 'Ctrl+Space "');
});
