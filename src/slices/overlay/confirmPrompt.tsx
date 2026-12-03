// Quay's own confirm prompt, for the whole app (#1008). The dialog plugin replaces `window.confirm`
// and `window.alert` with async functions, so `if (!window.confirm(...)) return;` sees a truthy
// Promise and goes ahead unasked. Every question and notice goes through `askToConfirm` or
// `showNotice` instead, and lint refuses `window.confirm`, `alert` and `prompt`.
import { useId, useRef, useState, type FC } from "react";
import { createRoot } from "react-dom/client";
import { confirmButtonClass } from "../git/topos/confirmStyle.ts";
import { useDialogFocus, usePopupLayer } from "./useOverlay.ts";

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

interface PromptProps extends ConfirmQuestion {
  /** No button that declines: a notice the operator only acknowledges. */
  noticeOnly: boolean;
  onAnswer: (confirmed: boolean) => void;
}

/**
 * `role="alertdialog"` over the whole window, named by its question. Focus starts on the button that
 * declines, the safe choice, Tab stays inside it, Escape declines, and on close focus goes back to
 * what had it.
 */
const ConfirmPrompt: FC<PromptProps> = ({ question, confirmLabel, cancelLabel, destructive, noticeOnly, onAnswer }) => {
  const questionId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [answered, setAnswered] = useState(false);
  const answer = (confirmed: boolean) => {
    if (answered) return;
    setAnswered(true);
    onAnswer(confirmed);
  };
  usePopupLayer(!answered, () => answer(false), panel);
  useDialogFocus(!answered, panel);
  return (
    // A press on the dimmed backdrop keeps focus in the prompt rather than moving it to the page.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer-only guard; keys stay in the prompt's trap
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-6" onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}>
      <div
        ref={panel}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={questionId}
        data-confirm-prompt=""
        className="w-full max-w-md bg-[#161b22] border border-[#30363d] rounded-lg shadow-2xl p-4 flex flex-col gap-3"
      >
        <p id={questionId} data-confirm-question="" className="text-sm text-[#c9d1d9] whitespace-pre-wrap break-words">
          {question}
        </p>
        <div className="flex justify-end gap-2">
          {!noticeOnly && (
            <button
              type="button"
              data-confirm-no=""
              onClick={() => answer(false)}
              className="px-3 py-1.5 rounded-md text-xs text-[#c9d1d9] hover:bg-[#21262d] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#06B6D4]/60"
            >
              {cancelLabel ?? "Cancel"}
            </button>
          )}
          <button type="button" data-confirm-yes="" onClick={() => answer(true)} className={confirmButtonClass(destructive === true)}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

/** Shows a prompt in its own root over the app, and resolves with its answer once it has closed. */
function showPrompt(props: Omit<PromptProps, "onAnswer">): Promise<boolean> {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onAnswer = (confirmed: boolean) => {
      // Unmounting runs the prompt's cleanups, which hand focus back, before the caller acts.
      queueMicrotask(() => {
        root.unmount();
        host.remove();
        resolve(confirmed);
      });
    };
    root.render(<ConfirmPrompt {...props} onAnswer={onAnswer} />);
  });
}

/**
 * Asks the operator `question` with Quay's own prompt. Resolves to true only when they press the
 * confirm button; the button that declines and Escape resolve to false. It never rejects.
 */
export function askToConfirm(question: ConfirmQuestion): Promise<boolean> {
  return showPrompt({ ...question, noticeOnly: false });
}

/** Tells the operator `message` with Quay's own prompt, and resolves once they dismiss it with OK or Escape. */
export async function showNotice(message: string): Promise<void> {
  await showPrompt({ question: message, confirmLabel: "OK", noticeOnly: true });
}
