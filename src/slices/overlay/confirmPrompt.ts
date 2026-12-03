// Quay's own confirm prompt, for the whole app (#1008). The dialog plugin replaces `window.confirm`
// with an async function, so `if (!window.confirm(...)) return;` sees a truthy Promise and goes
// ahead unasked, and its `window.alert` shows nothing, since Quay doesn't grant the command it
// calls. Every question and notice goes through `askToConfirm` or `showNotice` instead, and lint
// refuses `confirm`, `alert` and `prompt`. The view is loaded when a prompt is first shown, so a
// plain module, such as `projectRemoval.ts`, can ask without importing React components.

/** What a confirm prompt asks. */
export interface ConfirmQuestion {
  /** The question, shown as written. It is the prompt's accessible name. */
  question: string;
  /** The confirm button's text, which names the action. */
  confirmLabel: string;
  /** The button that declines, "Cancel" unless given. */
  cancelLabel?: string;
  /** Drops or removes something: the confirm button takes the danger style. */
  destructive?: boolean;
}

/**
 * Asks the operator `question` with Quay's own prompt. Resolves to true only when they press the
 * confirm button; the button that declines and Escape resolve to false. It never rejects: when the
 * prompt can't be shown, it resolves to false, so nothing goes ahead unasked.
 */
export async function askToConfirm(question: ConfirmQuestion): Promise<boolean> {
  try {
    const { showPrompt } = await import("./ConfirmPromptView.tsx");
    return await showPrompt({ ...question, noticeOnly: false });
  } catch (err) {
    console.error("Couldn't show the confirm prompt:", err);
    return false;
  }
}

/**
 * Tells the operator `message` with Quay's own prompt, and resolves once they dismiss it with OK or
 * Escape. It never rejects: when the prompt can't be shown, the message goes to the console.
 */
export async function showNotice(message: string): Promise<void> {
  try {
    const { showPrompt } = await import("./ConfirmPromptView.tsx");
    await showPrompt({ question: message, confirmLabel: "OK", noticeOnly: true });
  } catch (err) {
    console.error(`Couldn't show the notice "${message}":`, err);
  }
}
