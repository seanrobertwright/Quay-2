// The chord prefixes the operator can pick in Settings → General: the key combination that starts
// a chord. Quay keeps the prefix, so the terminal doesn't get it; each prefix says what that costs.

/** The parts of a keydown that say whether it is a chord prefix. */
export interface PrefixKeyEvent {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** One chord prefix the operator can pick. */
export interface ChordPrefix {
  /** The value the Chord prefix setting stores. */
  id: string;
  /** How hints and Settings write it, such as `Ctrl+Shift+B`. */
  label: string;
  /** Its short form for a tight spot, such as `^⇧b`. */
  short: string;
  /** The lower-cased `KeyboardEvent.key` of its key. */
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  /**
   * Whether a second press while the prefix is pending is left for whatever has focus, so the
   * terminal can still get the key. The default prefix restarts its window instead: a shell can't
   * tell `Ctrl+Shift+B` from `Ctrl+B`, which already reaches it.
   */
  secondPressPasses: boolean;
  /** What picking it takes from the terminal, as Settings says it. */
  detail: string;
}

/** The chord prefixes, in the order Settings lists them; the first is the default. */
export const CHORD_PREFIXES = [
  {
    id: "ctrl-shift-b",
    label: "Ctrl+Shift+B",
    short: "^⇧b",
    key: "b",
    ctrl: true,
    shift: true,
    alt: false,
    secondPressPasses: false,
    detail: "The default. It takes no key from the terminal: Ctrl+B still reaches the shell.",
  },
  {
    id: "ctrl-b",
    label: "Ctrl+B",
    short: "^b",
    key: "b",
    ctrl: true,
    shift: false,
    alt: false,
    secondPressPasses: true,
    detail:
      "tmux's prefix. The terminal gets Ctrl+B only when you press it twice: Claude Code's background key, and Ctrl+B in tmux, vim and readline.",
  },
  {
    id: "ctrl-a",
    label: "Ctrl+A",
    short: "^a",
    key: "a",
    ctrl: true,
    shift: false,
    alt: false,
    secondPressPasses: true,
    detail:
      "screen's prefix. The terminal gets Ctrl+A only when you press it twice: start of line in bash and agent prompts, Select all in PowerShell.",
  },
  {
    id: "alt-q",
    label: "Alt+Q",
    short: "Alt+q",
    key: "q",
    ctrl: false,
    shift: false,
    alt: true,
    secondPressPasses: true,
    detail: "The terminal gets Alt+Q only when you press it twice.",
  },
  {
    id: "ctrl-space",
    label: "Ctrl+Space",
    short: "^Space",
    key: " ",
    ctrl: true,
    shift: false,
    alt: false,
    secondPressPasses: true,
    detail:
      "The terminal gets Ctrl+Space only when you press it twice: PowerShell's menu completion. In Topos, Shift+Space still adds a commit to compare. Windows may use Ctrl+Space itself to switch input method.",
  },
] as const satisfies readonly ChordPrefix[];

export type ChordPrefixId = (typeof CHORD_PREFIXES)[number]["id"];

export const DEFAULT_CHORD_PREFIX: ChordPrefixId = CHORD_PREFIXES[0].id;

/** The chord prefix `id` names. */
export function chordPrefix(id: ChordPrefixId): ChordPrefix {
  // Every ChordPrefixId is the id of one entry.
  return CHORD_PREFIXES.find((prefix) => prefix.id === id) as ChordPrefix;
}

/**
 * Whether a keydown is `prefix`, with exactly its modifiers: `Ctrl+B` is not `Ctrl+Shift+B`, and
 * AltGr, which Windows reports as Ctrl+Alt, is neither a Ctrl nor an Alt prefix. With Shift or Caps
 * Lock the browser reports an upper-case key.
 */
export function isChordPrefixKey(prefix: ChordPrefix, e: PrefixKeyEvent): boolean {
  return (
    e.ctrlKey === prefix.ctrl &&
    e.shiftKey === prefix.shift &&
    e.altKey === prefix.alt &&
    !e.metaKey &&
    e.key.toLowerCase() === prefix.key
  );
}

/** Writes the chord for a key with the operator's chord prefix, such as `Ctrl+Shift+B z` for `z`. */
export type ChordHint = (key: string) => string;

/** The chord hints for the chord prefix `id`. */
export function chordHint(id: ChordPrefixId): ChordHint {
  const { label } = chordPrefix(id);
  return (key) => `${label} ${key}`;
}
