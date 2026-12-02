import { useCallback, useEffect, useState } from "react";

/** Finds the element to focus once the render that draws it has been committed. */
type FocusTarget = () => HTMLElement | null | undefined;

/**
 * Moves focus to an element a press is about to draw. The returned function takes a lookup for the
 * element; once the next render is committed, the lookup runs and its element, if any, takes focus.
 * Each request is served once, so a later render leaves focus where the operator put it.
 */
export function useFocusRequest(): (target: FocusTarget) => void {
  const [pending, setPending] = useState<{ target: FocusTarget } | null>(null);
  useEffect(() => {
    if (pending === null) return;
    setPending(null);
    pending.target()?.focus();
  }, [pending]);
  return useCallback((target: FocusTarget) => setPending({ target }), []);
}
