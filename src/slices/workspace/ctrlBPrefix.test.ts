/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createCtrlBPrefix,
  createCtrlBKeyHandler as createKeyHandler,
  type CtrlBActions,
  type CtrlBPrefix,
  type PrefixClock,
} from "./ctrlBPrefix.ts";
import { CHORD_PREFIXES, DEFAULT_CHORD_PREFIX, chordPrefix, type ChordPrefix } from "./chordPrefix.ts";

/** The key handler, with the default chord prefix unless a test picks another. */
const createCtrlBKeyHandler = (
  prefix: CtrlBPrefix,
  actions: CtrlBActions,
  chosen: ChordPrefix = chordPrefix(DEFAULT_CHORD_PREFIX)
) => createKeyHandler(prefix, actions, chosen);

/** A clock the test advances by hand, so the 1.5 s prefix window runs instantly. */
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const pending = new Map<number, { due: number; fn: () => void }>();
  const clock: PrefixClock = {
    setTimeout(fn, ms) {
      const id = nextId++;
      pending.set(id, { due: now + ms, fn });
      return id;
    },
    clearTimeout(handle) {
      pending.delete(handle as number);
    },
  };
  return {
    clock,
    pendingTimers: () => pending.size,
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...pending]) {
        if (timer.due <= now) {
          pending.delete(id);
          timer.fn();
        }
      }
    },
  };
}

/** Records which action each chord ran. */
function recordingActions(calls: string[]): CtrlBActions {
  const record = (name: string) => () => calls.push(name);
  return {
    openNewTerminal: record("openNewTerminal"),
    splitHorizontal: record("splitHorizontal"),
    splitVertical: record("splitVertical"),
    splitGrid: record("splitGrid"),
    openSwarmBuilder: record("openSwarmBuilder"),
    openDiffs: record("openDiffs"),
    openNewWorktreeModal: record("openNewWorktreeModal"),
    openSourceControl: record("openSourceControl"),
    openPrePrAudit: record("openPrePrAudit"),
    openSessionHistory: record("openSessionHistory"),
    openThisProject: record("openThisProject"),
    openWorkflows: record("openWorkflows"),
    openEngineStrip: record("openEngineStrip"),
    openPraxisBuilder: record("openPraxisBuilder"),
    openTopos: record("openTopos"),
    openCheckForUpdates: record("openCheckForUpdates"),
    selectNextWaiting: record("selectNextWaiting"),
    openActivity: record("openActivity"),
    toggleCompanion: record("toggleCompanion"),
    focusNextPane: record("focusNextPane"),
    toggleZoom: record("toggleZoom"),
    unsplit: record("unsplit"),
    selectTerminalAt: (index) => calls.push(`selectTerminalAt(${index})`),
  };
}

/** A stand-in for the DOM element a keydown comes from; the tests run without a DOM. */
function element(
  tagName: string,
  { className = "", isContentEditable = false, type = undefined as string | undefined } = {}
): EventTarget {
  const classes = className.split(" ").filter(Boolean);
  const el = {
    tagName: tagName.toUpperCase(),
    type,
    isContentEditable,
    classList: { contains: (c: string) => classes.includes(c) },
  };
  return el as unknown as EventTarget;
}

/** The hidden textarea xterm.js focuses to take a pane's keystrokes. */
const xtermTextarea = element("textarea", { className: "xterm-helper-textarea" });

/** A keydown as the window listener sees it, recording whether it was swallowed. */
function keydown(
  key: string,
  {
    ctrlKey = false,
    shiftKey = false,
    altKey = false,
    repeat = false,
    target = xtermTextarea as EventTarget | null,
  } = {}
) {
  const event = {
    key,
    ctrlKey,
    shiftKey,
    altKey,
    metaKey: false,
    repeat,
    target,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
    stopPropagation() {
      event.propagationStopped = true;
    },
  };
  return event;
}

test("Ctrl+Shift+B then Z zooms even when Quay re-renders between the two keys", () => {
  const { clock } = fakeClock();
  // The hook keeps one prefix for its whole life; each render's effect builds a fresh handler.
  const prefix = createCtrlBPrefix(clock);
  const firstRenderCalls: string[] = [];
  const firstRender = createCtrlBKeyHandler(prefix, recordingActions(firstRenderCalls));

  assert.equal(firstRender(keydown("B", { ctrlKey: true, shiftKey: true })), true);

  // Terminal output arrives: the effect is torn down and set up again with new callbacks.
  const secondRenderCalls: string[] = [];
  const secondRender = createCtrlBKeyHandler(prefix, recordingActions(secondRenderCalls));

  const z = keydown("z");
  assert.equal(secondRender(z), true);
  assert.deepEqual(secondRenderCalls, ["toggleZoom"]);
  assert.deepEqual(firstRenderCalls, []);
  assert.equal(z.defaultPrevented, true);
  assert.equal(z.propagationStopped, true);
});

test("the prefix lapses 1.5 s after Ctrl+Shift+B, and the next key goes to the terminal", () => {
  const { clock, advance } = fakeClock();
  const prefix = createCtrlBPrefix(clock);
  const calls: string[] = [];
  const handle = createCtrlBKeyHandler(prefix, recordingActions(calls));

  handle(keydown("B", { ctrlKey: true, shiftKey: true }));
  advance(1499);
  assert.equal(handle(keydown("o")), true, "still inside the window at 1499 ms");

  handle(keydown("B", { ctrlKey: true, shiftKey: true }));
  advance(1500);
  const z = keydown("z");
  assert.equal(handle(z), false);
  assert.equal(z.defaultPrevented, false);
  assert.equal(z.propagationStopped, false);
  assert.deepEqual(calls, ["focusNextPane"]);
});

test("unmounting clears the pending prefix and its timer", () => {
  const { clock, pendingTimers } = fakeClock();
  const prefix = createCtrlBPrefix(clock);
  const calls: string[] = [];
  const handle = createCtrlBKeyHandler(prefix, recordingActions(calls));

  handle(keydown("B", { ctrlKey: true, shiftKey: true }));
  assert.equal(pendingTimers(), 1);

  prefix.dispose();
  assert.equal(pendingTimers(), 0);
  assert.equal(handle(keydown("z")), false);
  assert.deepEqual(calls, []);
});

test("every Ctrl+Shift+B chord keeps its key and is swallowed", () => {
  // The chord table as it stood in useWorkspace before the prefix moved into this module, with
  // the targets the shell redesign moved (#644: `s`, `h`, `q`, `m`; #645: `r`, `f`; #647: `t`, `$`, `u`).
  const chords: [string, string][] = [
    ["n", "openNewTerminal"],
    ["%", "splitHorizontal"],
    ['"', "splitVertical"],
    ["'", "splitVertical"],
    ["g", "splitGrid"],
    ["s", "openSwarmBuilder"],
    ["d", "openDiffs"],
    ["w", "openNewWorktreeModal"],
    ["i", "openSourceControl"],
    ["a", "openPrePrAudit"],
    ["h", "openSessionHistory"],
    ["t", "openThisProject"],
    ["$", "openThisProject"],
    ["r", "openWorkflows"],
    ["f", "openEngineStrip"],
    ["p", "openPraxisBuilder"],
    ["P", "openPraxisBuilder"],
    ["c", "openTopos"],
    ["C", "openTopos"],
    ["u", "openCheckForUpdates"],
    ["q", "selectNextWaiting"],
    ["Q", "selectNextWaiting"],
    ["m", "openActivity"],
    ["o", "focusNextPane"],
    ["Z", "toggleZoom"],
    ["x", "unsplit"],
    ["b", "toggleCompanion"],
    ["B", "toggleCompanion"],
    ["1", "selectTerminalAt(0)"],
    ["9", "selectTerminalAt(8)"],
  ];
  for (const [key, action] of chords) {
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));
    const prefixKey = keydown("B", { ctrlKey: true, shiftKey: true });
    handle(prefixKey);
    assert.equal(prefixKey.defaultPrevented && prefixKey.propagationStopped, true, "Ctrl+Shift+B is swallowed");

    const chordKey = keydown(key);
    assert.equal(handle(chordKey), true, `Ctrl+Shift+B ${key}`);
    assert.deepEqual(calls, [action], `Ctrl+Shift+B ${key}`);
    assert.equal(chordKey.defaultPrevented && chordKey.propagationStopped, true, `Ctrl+Shift+B ${key} is swallowed`);
    assert.equal(handle(keydown(key)), false, `Ctrl+Shift+B ${key} uses up the prefix`);
  }
});

test("keys with no pending prefix reach the terminal", () => {
  const calls: string[] = [];
  const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));

  const z = keydown("z");
  assert.equal(handle(z), false);
  assert.equal(z.defaultPrevented || z.propagationStopped, false);
  assert.deepEqual(calls, []);
});

test("a non-chord key after Ctrl+Shift+B ends the prefix and reaches the terminal", () => {
  const calls: string[] = [];
  const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));

  handle(keydown("B", { ctrlKey: true, shiftKey: true }));
  for (const key of ["y", "z"]) {
    const event = keydown(key);
    assert.equal(handle(event), false, `${key} is left for the terminal`);
    assert.equal(event.defaultPrevented || event.propagationStopped, false, `${key} is not swallowed`);
  }
  assert.deepEqual(calls, []);
});

test("modifier keys keep the prefix pending, so Ctrl+Shift+B Shift+5 still splits", () => {
  const calls: string[] = [];
  const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));

  handle(keydown("B", { ctrlKey: true, shiftKey: true }));
  for (const key of ["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "NumLock", "Fn", "Dead"]) {
    assert.equal(handle(keydown(key)), false, `${key} is left alone`);
  }
  assert.equal(handle(keydown("%")), true);
  assert.deepEqual(calls, ["splitHorizontal"]);
});

test("a plain Ctrl+B is not the prefix: it reaches the terminal's shell", () => {
  const calls: string[] = [];
  const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));

  const ctrlB = keydown("b", { ctrlKey: true });
  assert.equal(handle(ctrlB), false);
  assert.equal(ctrlB.defaultPrevented || ctrlB.propagationStopped, false, "Ctrl+B is not swallowed");
  assert.equal(handle(keydown("z")), false, "Ctrl+B armed no prefix");
  assert.deepEqual(calls, []);
});

test("a Ctrl key after the prefix goes to the shell instead of running a chord", () => {
  for (const key of ["a", "x", "z", "n", "1"]) {
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));

    handle(keydown("B", { ctrlKey: true, shiftKey: true }));
    const event = keydown(key, { ctrlKey: true });
    assert.equal(handle(event), false, `Ctrl+${key} is left for the terminal`);
    assert.equal(event.defaultPrevented || event.propagationStopped, false, `Ctrl+${key} is not swallowed`);
    assert.equal(handle(keydown(key)), false, `Ctrl+${key} ended the prefix`);
    assert.deepEqual(calls, [], `Ctrl+${key}`);
  }
});

test("AltGr, which Windows reports as Ctrl+Alt, can still type a chord key", () => {
  const calls: string[] = [];
  const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));

  handle(keydown("B", { ctrlKey: true, shiftKey: true }));
  assert.equal(handle(keydown('"', { ctrlKey: true, altKey: true })), true);
  assert.deepEqual(calls, ["splitVertical"]);
});

test("holding Ctrl+Shift+B never sends anything to the terminal", () => {
  const { clock, advance } = fakeClock();
  const calls: string[] = [];
  const handle = createCtrlBKeyHandler(createCtrlBPrefix(clock), recordingActions(calls));

  assert.equal(handle(keydown("B", { ctrlKey: true, shiftKey: true })), true);
  for (let i = 0; i < 3; i++) {
    advance(1000);
    const held = keydown("B", { ctrlKey: true, shiftKey: true, repeat: true });
    assert.equal(handle(held), true);
    assert.equal(held.defaultPrevented && held.propagationStopped, true, "the repeat is swallowed");
  }
  assert.deepEqual(calls, []);
  assert.equal(handle(keydown("z")), true, "each repeat restarted the window");
  assert.deepEqual(calls, ["toggleZoom"]);

  // Pressing it twice keeps the prefix pending for one chord.
  handle(keydown("B", { ctrlKey: true, shiftKey: true }));
  handle(keydown("B", { ctrlKey: true, shiftKey: true }));
  assert.equal(handle(keydown("z")), true);
  assert.equal(handle(keydown("z")), false);
  assert.deepEqual(calls, ["toggleZoom", "toggleZoom"]);
});

test("chords still work from inputs that take no typed text", () => {
  for (const type of ["checkbox", "radio", "button", "range"]) {
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));
    const target = element("input", { type });

    assert.equal(handle(keydown("B", { ctrlKey: true, shiftKey: true, target })), true, `Ctrl+Shift+B on a ${type}`);
    assert.equal(handle(keydown("z", { target })), true, `Z on a ${type}`);
    assert.deepEqual(calls, ["toggleZoom"], type);
  }
});

test("Ctrl+Shift+B in a text field neither arms the prefix nor is swallowed", () => {
  const fields: [string, EventTarget][] = [
    ["input", element("input")],
    ["text input", element("input", { type: "text" })],
    ["search input", element("input", { type: "search" })],
    ["textarea", element("textarea")],
    ["select", element("select")],
    ["contenteditable", element("div", { isContentEditable: true })],
  ];
  for (const [name, target] of fields) {
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));

    const ctrlB = keydown("B", { ctrlKey: true, shiftKey: true, target });
    assert.equal(handle(ctrlB), false, `Ctrl+Shift+B in ${name}`);
    assert.equal(ctrlB.defaultPrevented || ctrlB.propagationStopped, false, `Ctrl+Shift+B in ${name} is not swallowed`);
    assert.equal(handle(keydown("n", { target })), false, `N in ${name} is typed, not a chord`);
    assert.equal(handle(keydown("n")), false, `Ctrl+Shift+B in ${name} left no prefix behind`);
    assert.deepEqual(calls, [], name);
  }
});

test("a key typed into a text field ends a prefix armed in the terminal", () => {
  const calls: string[] = [];
  const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));

  handle(keydown("B", { ctrlKey: true, shiftKey: true }));
  assert.equal(handle(keydown("n", { target: element("input") })), false);
  assert.equal(handle(keydown("n")), false, "the prefix ended");
  assert.deepEqual(calls, []);
});

test("Ctrl+Shift+B from xterm's helper textarea, or from no element, arms the prefix", () => {
  for (const target of [xtermTextarea, null]) {
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls));

    assert.equal(handle(keydown("B", { ctrlKey: true, shiftKey: true, target })), true);
    assert.equal(handle(keydown("n", { target })), true);
    assert.deepEqual(calls, ["openNewTerminal"]);
  }
});

/** The keydown that presses `prefix`, as the browser reports it. */
function press(prefix: ChordPrefix, { repeat = false, target = xtermTextarea as EventTarget | null } = {}) {
  return keydown(prefix.shift ? prefix.key.toUpperCase() : prefix.key, {
    ctrlKey: prefix.ctrl,
    shiftKey: prefix.shift,
    altKey: prefix.alt,
    repeat,
    target,
  });
}

/** The chord prefixes other than the default. */
const PICKED_PREFIXES = CHORD_PREFIXES.filter((prefix) => prefix.id !== DEFAULT_CHORD_PREFIX);

test("every chord prefix is swallowed, arms the prefix and runs its chords", () => {
  for (const prefix of CHORD_PREFIXES) {
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls), prefix);

    const first = press(prefix);
    assert.equal(handle(first), true, prefix.label);
    assert.equal(first.defaultPrevented && first.propagationStopped, true, `${prefix.label} is swallowed`);
    assert.equal(handle(keydown("z")), true, `${prefix.label} z`);
    assert.equal(handle(press(prefix)), true, prefix.label);
    assert.equal(handle(keydown("3")), true, `${prefix.label} 3`);
    assert.deepEqual(calls, ["toggleZoom", "selectTerminalAt(2)"], prefix.label);
  }
});

test("with another prefix picked, Ctrl+Shift+B is left for the terminal and arms nothing", () => {
  for (const prefix of PICKED_PREFIXES) {
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls), prefix);

    const old = press(chordPrefix(DEFAULT_CHORD_PREFIX));
    assert.equal(handle(old), false, prefix.label);
    assert.equal(old.defaultPrevented || old.propagationStopped, false, `${prefix.label}: Ctrl+Shift+B is not swallowed`);
    assert.equal(handle(keydown("z")), false, `${prefix.label}: Ctrl+Shift+B armed no prefix`);
    assert.deepEqual(calls, [], prefix.label);
  }
});

test("a second press of a picked prefix ends it and reaches whatever has focus", () => {
  for (const prefix of PICKED_PREFIXES) {
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls), prefix);

    assert.equal(handle(press(prefix)), true, prefix.label);
    const second = press(prefix);
    assert.equal(handle(second), false, `the second ${prefix.label} is left alone`);
    assert.equal(second.defaultPrevented || second.propagationStopped, false, `the second ${prefix.label} is not swallowed`);
    assert.equal(handle(keydown("z")), false, `the second ${prefix.label} ended the prefix`);
    assert.deepEqual(calls, [], prefix.label);

    // A third press starts over.
    assert.equal(handle(press(prefix)), true, `a third ${prefix.label} arms the prefix again`);
    assert.equal(handle(keydown("z")), true);
    assert.deepEqual(calls, ["toggleZoom"], prefix.label);
  }
});

test("holding a picked prefix never sends it to the terminal", () => {
  for (const prefix of PICKED_PREFIXES) {
    const { clock, advance } = fakeClock();
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(createCtrlBPrefix(clock), recordingActions(calls), prefix);

    assert.equal(handle(press(prefix)), true, prefix.label);
    for (let i = 0; i < 3; i++) {
      advance(1000);
      const held = press(prefix, { repeat: true });
      assert.equal(handle(held), true, `a held ${prefix.label} is not a second press`);
      assert.equal(held.defaultPrevented && held.propagationStopped, true, `the held ${prefix.label} is swallowed`);
    }
    assert.equal(handle(keydown("z")), true, `each repeat of ${prefix.label} restarted the window`);
    assert.deepEqual(calls, ["toggleZoom"], prefix.label);
  }
});

test("a held picked prefix with no prefix pending arms it instead of reaching the terminal", () => {
  for (const prefix of PICKED_PREFIXES) {
    const { clock, advance } = fakeClock();
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(createCtrlBPrefix(clock), recordingActions(calls), prefix);

    handle(press(prefix));
    advance(1500);
    assert.equal(handle(press(prefix, { repeat: true })), true, `${prefix.label} held past the window`);
    assert.equal(handle(keydown("z")), true);
    assert.deepEqual(calls, ["toggleZoom"], prefix.label);
  }
});

test("the prefix rules hold for every chord prefix", () => {
  for (const prefix of CHORD_PREFIXES) {
    const { clock, advance } = fakeClock();
    const pending = createCtrlBPrefix(clock);
    const calls: string[] = [];
    const handle = createCtrlBKeyHandler(pending, recordingActions(calls), prefix);

    // It survives a re-render between its two keys (#217).
    handle(press(prefix));
    const rerendered = createCtrlBKeyHandler(pending, recordingActions(calls), prefix);
    assert.equal(rerendered(keydown("o")), true, `${prefix.label} o across a re-render`);

    // A key that is not a chord ends it and reaches the terminal; a modifier key does not (#232).
    handle(press(prefix));
    const notAChord = keydown("e");
    assert.equal(handle(notAChord), false, `${prefix.label} e`);
    assert.equal(notAChord.defaultPrevented, false, `${prefix.label}: e is not swallowed`);
    assert.equal(handle(keydown("o")), false, `${prefix.label}: e ended the prefix`);
    handle(press(prefix));
    assert.equal(handle(keydown("Shift", { shiftKey: true })), false);
    assert.equal(handle(keydown("%", { shiftKey: true })), true, `${prefix.label} Shift+5`);

    // It lapses after 1.5 s.
    handle(press(prefix));
    advance(1500);
    assert.equal(handle(keydown("z")), false, `${prefix.label} lapsed`);

    // In a text field it neither arms nor is swallowed (#232).
    const input = element("input");
    const typed = press(prefix, { target: input });
    assert.equal(handle(typed), false, `${prefix.label} in an input`);
    assert.equal(typed.defaultPrevented || typed.propagationStopped, false, `${prefix.label} in an input is not swallowed`);
    assert.equal(handle(keydown("n")), false, `${prefix.label} in an input left no prefix behind`);

    assert.deepEqual(calls, ["focusNextPane", "splitHorizontal"], prefix.label);
  }
});

test("with Ctrl+A picked, A after the prefix still runs its chord", () => {
  const calls: string[] = [];
  const handle = createCtrlBKeyHandler(createCtrlBPrefix(fakeClock().clock), recordingActions(calls), chordPrefix("ctrl-a"));

  handle(keydown("a", { ctrlKey: true }));
  assert.equal(handle(keydown("a")), true);
  assert.deepEqual(calls, ["openPrePrAudit"]);
});

test("holding the second press of a picked prefix repeats it to whatever has focus and arms nothing", () => {
  for (const prefix of PICKED_PREFIXES) {
    const pending = createCtrlBPrefix(fakeClock().clock);
    const calls: string[] = [];
    let handle = createCtrlBKeyHandler(pending, recordingActions(calls), prefix);

    handle(press(prefix));
    assert.equal(handle(press(prefix)), false, `the second ${prefix.label}`);
    for (let i = 0; i < 3; i++) {
      // Quay re-renders while the key is held.
      handle = createCtrlBKeyHandler(pending, recordingActions(calls), prefix);
      const held = press(prefix, { repeat: true });
      assert.equal(handle(held), false, `the held second ${prefix.label} is left alone`);
      assert.equal(held.defaultPrevented || held.propagationStopped, false, `the held second ${prefix.label} is not swallowed`);
    }
    assert.equal(handle(keydown("x")), false, `x after the held second ${prefix.label} is no chord`);
    assert.deepEqual(calls, [], prefix.label);

    // A new press is a first press again, and so are its repeats.
    assert.equal(handle(press(prefix)), true);
    assert.equal(handle(press(prefix, { repeat: true })), true);
    assert.equal(handle(keydown("z")), true);
    assert.deepEqual(calls, ["toggleZoom"], prefix.label);
  }
});
