import { isChordPrefixKey, type ChordPrefix, type PrefixKeyEvent } from "./chordPrefix.ts";

/** How long the chord prefix waits for its second key before it lapses. */
export const CTRL_B_PREFIX_TIMEOUT_MS = 1500;

/** The timer functions the prefix uses, so tests can drive the timeout by hand. */
export interface PrefixClock {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const windowClock: PrefixClock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * The pending half of a chord (tmux/psmux style). The workspace hook owns one for its
 * whole life, so a re-render between the two keys, which tears down and rebuilds the keydown
 * listener, does not drop the prefix.
 */
export interface CtrlBPrefix {
  /** Whether the chord prefix was pressed and no later key has ended it, nor has it timed out. */
  readonly pending: boolean;
  /** Whether the last press of the chord prefix was left for whatever has focus, as its repeats then are. */
  readonly passing: boolean;
  /** Starts, or restarts, the prefix window. */
  arm(): void;
  /** Ends the prefix: a chord used it, or a key that is not a chord ended it. */
  end(): void;
  /** Ends the prefix because its second press goes to whatever has focus. */
  pass(): void;
  /** Ends the prefix and cancels its timer. Called when the hook unmounts. */
  dispose(): void;
}

export function createCtrlBPrefix(clock: PrefixClock = windowClock): CtrlBPrefix {
  let pending = false;
  let passing = false;
  let timer: unknown = null;

  const clearTimer = () => {
    if (timer !== null) {
      clock.clearTimeout(timer);
      timer = null;
    }
  };

  return {
    get pending() {
      return pending;
    },
    get passing() {
      return passing;
    },
    arm() {
      pending = true;
      passing = false;
      clearTimer();
      timer = clock.setTimeout(() => {
        pending = false;
        timer = null;
      }, CTRL_B_PREFIX_TIMEOUT_MS);
    },
    end() {
      pending = false;
      passing = false;
    },
    pass() {
      pending = false;
      passing = true;
    },
    dispose() {
      pending = false;
      passing = false;
      clearTimer();
    },
  };
}

/** What each chord does. */
export interface CtrlBActions {
  openNewTerminal(): void;
  splitHorizontal(): void;
  splitVertical(): void;
  splitGrid(): void;
  /** The swarm builder stage tab. */
  openSwarmBuilder(): void;
  /** The diff lens for the selected terminal's pull request, else the repo-wide Diffs in Source control. */
  openDiffs(): void;
  openNewWorktreeModal(): void;
  /** The Source control panel. */
  openSourceControl(): void;
  /** The Pre-PR Audit, from the Source control panel. */
  openPrePrAudit(): void;
  /** The Agents panel, on Session history. */
  openSessionHistory(): void;
  /** The Project panel, with its This project group focused. */
  openThisProject(): void;
  /** The Workflows panel. */
  openWorkflows(): void;
  /** The Workflows panel, with its engine strip focused. */
  openEngineStrip(): void;
  /** The Praxis Builder stage tab, opened and brought in front of the terminals. */
  openPraxisBuilder(): void;
  /** The Topos view in the companion, for the selected terminal's repository. */
  openTopos(): void;
  /** The Settings dialog, on the Quay section with Check for updates focused. */
  openCheckForUpdates(): void;
  /** Selects the next terminal waiting on the operator. */
  selectNextWaiting(): void;
  /** The Activity view in the companion, for the selected terminal. */
  openActivity(): void;
  /** Folds the companion, or unfolds it when it is folded. */
  toggleCompanion(): void;
  focusNextPane(): void;
  toggleZoom(): void;
  unsplit(): void;
  /** The chords `1`..`9`: the zero-based index of the visible terminal to select. */
  selectTerminalAt(index: number): void;
}

/** The parts of a `KeyboardEvent` the chord handler reads and calls. */
export interface ChordKeyEvent extends PrefixKeyEvent {
  /** True for the auto-repeat keydowns the OS sends while a key is held. */
  repeat: boolean;
  target: EventTarget | null;
  preventDefault(): void;
  stopPropagation(): void;
}

/** The action each lower-cased chord key runs. `1`..`9` are handled apart from this. */
const CHORD_ACTIONS = new Map<string, Exclude<keyof CtrlBActions, "selectTerminalAt">>([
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
  ["c", "openTopos"],
  ["u", "openCheckForUpdates"],
  ["q", "selectNextWaiting"],
  ["m", "openActivity"],
  ["b", "toggleCompanion"],
  ["o", "focusNextPane"],
  ["z", "toggleZoom"],
  ["x", "unsplit"],
]);

/**
 * Keys that only change the next key, such as `Shift` for `%`, so they leave the prefix pending.
 * `Dead` is a dead key on layouts such as US-International, where `"` starts as one.
 */
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "NumLock", "Fn", "Dead"]);

/** The class of the hidden textarea xterm.js focuses to take a pane's keystrokes. */
const XTERM_TEXTAREA_CLASS = "xterm-helper-textarea";

/** `<input>` types that take no typed text, so chords still work while one has focus. */
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * Whether a keydown came from a field the user types into, such as a modal's branch-name input,
 * rather than from a terminal pane. Duck-typed so the handler runs without a DOM in tests. The
 * Praxis Builder's key handler uses it too, so both agree on what a text field is.
 */
export function isTextField(target: EventTarget | null): boolean {
  const el = target as Partial<
    Pick<HTMLElement, "tagName" | "isContentEditable" | "classList"> & Pick<HTMLInputElement, "type">
  > | null;
  if (!el || typeof el.tagName !== "string") return false;
  if (el.classList?.contains(XTERM_TEXTAREA_CLASS)) return false;
  switch (el.tagName.toLowerCase()) {
    case "input":
      return !NON_TEXT_INPUT_TYPES.has((el.type ?? "text").toLowerCase());
    case "textarea":
    case "select":
      return true;
    default:
      return el.isContentEditable === true;
  }
}

function chordFor(key: string, actions: CtrlBActions): (() => void) | null {
  const action = CHORD_ACTIONS.get(key.toLowerCase());
  if (action) return actions[action];
  const num = parseInt(key, 10);
  if (!isNaN(num) && num >= 1 && num <= 9) return () => actions.selectTerminalAt(num - 1);
  return null;
}

/**
 * Builds the keydown handler for chords, tmux style, with `chosen` as the chord prefix:
 * `Ctrl+Shift+B` unless the operator picked another in Settings. Returns true when it handled, and
 * swallowed, the key; on false the key is left for the terminal or the focused field.
 *
 * - The chord prefix is swallowed and arms the prefix. Holding it restarts the window. No other key
 *   is the prefix: with `Ctrl+Shift+B` picked, a plain `Ctrl+B` goes to the terminal's shell.
 * - Pressing `Ctrl+Shift+B` again restarts the window too. Pressing any other chord prefix again
 *   ends the prefix and leaves that second press for whatever has focus, so the terminal can still
 *   get the key (`secondPressPasses`). Holding that second press repeats it there.
 * - A chord key runs its action and ends the prefix. The chord key is pressed without `Ctrl`, so a
 *   `Ctrl` key, such as `Ctrl+A` for the shell, ends the prefix and goes to the terminal instead of
 *   running the `a` chord. A modifier-only key leaves the prefix pending. Any other key ends it and
 *   is left for the terminal.
 * - A key from a text field outside the terminal is always left alone and ends any pending prefix.
 */
export function createCtrlBKeyHandler(
  prefix: CtrlBPrefix,
  actions: CtrlBActions,
  chosen: ChordPrefix
): (e: ChordKeyEvent) => boolean {
  const swallow = (e: ChordKeyEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (e) => {
    if (isTextField(e.target)) {
      prefix.end();
      return false;
    }

    if (isChordPrefixKey(chosen, e)) {
      // A repeat goes where its press went: a held first press keeps the prefix pending, and a
      // held second press keeps reaching whatever has focus.
      if (e.repeat && prefix.passing) return false;
      if (prefix.pending && chosen.secondPressPasses && !e.repeat) {
        prefix.pass();
        return false;
      }
      swallow(e);
      prefix.arm();
      return true;
    }

    if (!prefix.pending || MODIFIER_KEYS.has(e.key)) return false;

    // AltGr on Windows reports Ctrl+Alt and still types a chord key, so only Ctrl without Alt ends it.
    const chord = (e.ctrlKey && !e.altKey) || e.metaKey ? null : chordFor(e.key, actions);
    prefix.end();
    if (!chord) return false;

    swallow(e);
    chord();
    return true;
  };
}
