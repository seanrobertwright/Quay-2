// How the stage tab bar's strip of tabs scrolls: whether the tabs overflow it, which way there is
// more, and where one step of an arrow goes. All in CSS px along the strip, whose content starts at 0.

/** How wide the fade over a clipped edge of the strip is. A step stops short of it, so it covers no tab the step shows. */
export const TAB_FADE = 20;

/** Measured sizes are rounded, so a difference under this is none. */
const ROUNDING = 1;

/** What of the strip shows. */
export interface StripView {
  /** How far the strip is scrolled. */
  left: number;
  /** The strip's own width. */
  width: number;
  /** The width of all its tabs. */
  content: number;
}

/** Where a tab starts and ends. */
export interface TabSpan {
  start: number;
  end: number;
}

export type ScrollSide = "left" | "right";

/**
 * Whether the tabs need the scroll controls. `room` is the width the tabs would have without them,
 * so showing the controls, which narrows the strip, can't change the answer.
 */
export const tabsOverflow = (content: number, room: number): boolean => content > room + ROUNDING;

/** Whether tabs are hidden past the strip's `side`. */
export const moreOn = (side: ScrollSide, { left, width, content }: StripView): boolean =>
  side === "left" ? left > ROUNDING : left + width < content - ROUNDING;

/** Whether all of `tab` is in the strip's view, clear of a fade. */
export const isTabInView = ({ start, end }: TabSpan, view: StripView): boolean =>
  start >= view.left + (moreOn("left", view) ? TAB_FADE : 0) - ROUNDING &&
  end <= view.left + view.width - (moreOn("right", view) ? TAB_FADE : 0) + ROUNDING;

/** The side of the strip's view that a point on it is hidden past, or null while it shows. */
export const hiddenSide = (at: number, { left, width }: StripView): ScrollSide | null =>
  at < left ? "left" : at > left + width ? "right" : null;

/**
 * Where the strip scrolls to for one step to `side`: far enough to bring the next hidden or cut-off
 * tab fully into view, clear of the fade. Null when there is nothing more on that side.
 */
export function stepTarget(side: ScrollSide, tabs: readonly TabSpan[], { left, width, content }: StripView): number | null {
  const next =
    side === "left"
      ? [...tabs].reverse().find((tab) => tab.start < left + TAB_FADE - ROUNDING)
      : tabs.find((tab) => tab.end > left + width - TAB_FADE + ROUNDING);
  if (!next) return null;
  const wanted = side === "left" ? next.start - TAB_FADE : next.end - width + TAB_FADE;
  const target = Math.max(0, Math.min(wanted, content - width));
  return Math.abs(target - left) < ROUNDING ? null : target;
}
