import { useEffect, type RefObject } from "react";
import { trapTabTarget } from "../overlay/focusTrap.ts";

/** What Tab can reach inside a dialog: enabled controls and links, and anything given a place in the tab order. */
const TABBABLE =
  "input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled), a[href], [tabindex]";

/**
 * Keeps Tab inside the dialog panel `panelRef` while `isOpen`: from its last control Tab goes to
 * its first, Shift+Tab from its first to its last, and from the panel itself to the near end. Tab
 * between two controls inside is left to the browser. Focus on open and on close is left to the
 * overlay that draws the panel.
 */
export function useTabTrap(isOpen: boolean, panelRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const panel = panelRef.current;
    if (!isOpen || panel === null) return;
    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
      const controls = [...panel.querySelectorAll<HTMLElement>(TABBABLE)].filter(
        (el) => el.tabIndex >= 0 && el.closest("[hidden]") === null,
      );
      const target = trapTabTarget(controls, document.activeElement, e.shiftKey);
      if (target === null) return;
      e.preventDefault();
      target.focus();
    };
    panel.addEventListener("keydown", trap);
    return () => panel.removeEventListener("keydown", trap);
  }, [isOpen, panelRef]);
}
