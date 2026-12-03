// The words of a Topos confirm. The confirm button's look lives in the overlay slice's
// `confirmButton.ts`, which Quay's app-wide prompt shares.

/**
 * A confirm's words, which every Topos prompt builder returns and `ConfirmRequest` extends with its
 * controls.
 */
export interface ConfirmPrompt {
  title: string;
  detail: string;
  /** The confirm button's text, which names the action, so its color is never the only cue. */
  confirmLabel: string;
  /** Drops or overwrites work: the confirm button takes the danger style, never Stage's green. */
  destructive?: boolean;
}
