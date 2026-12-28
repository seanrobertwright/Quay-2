// What the stage tab bar shows while its tabs overflow (P23): an arrow at each end of the strip, a
// fade over each clipped edge, and the All tabs menu.
import { useCallback, useEffect, useRef } from "react";
import { ChevronLeft, ChevronRight, List } from "lucide-react";
import type { ContextMenuItem } from "../overlay/ContextMenu.tsx";
import { MenuButton } from "../overlay/MenuButton.tsx";
import { TAB_FADE, type ScrollSide } from "./tabScroll.ts";

/** How long an arrow is held before it repeats, and how often it then does, in ms. */
export const HOLD_DELAY_MS = 400;
export const HOLD_REPEAT_MS = 220;

interface TabScrollArrowProps {
  side: ScrollSide;
  /** Whether tabs are hidden past this side. */
  more: boolean;
  /** Whether one of them waits for the operator. */
  waits: boolean;
  /** Scrolls one tab to the side; false when there is nothing more there. */
  onStep: (side: ScrollSide) => boolean;
}

/**
 * Scrolls the tabs one at a time, and on for as long as it is held. At its end of the strip it is
 * marked disabled but stays focusable, so it doesn't drop the focus of the key that got it there.
 */
export const TabScrollArrow = ({ side, more, waits, onStep }: TabScrollArrowProps) => {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Whether this press has repeated, so that letting go of it is not one more step.
  const repeated = useRef(false);
  const stop = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  useEffect(() => stop, [stop]);
  // The press ends off the button, so no click follows it.
  const abandon = () => {
    stop();
    repeated.current = false;
  };
  const hold = () => {
    stop();
    repeated.current = false;
    const repeat = () => {
      repeated.current = true;
      timer.current = onStep(side) ? setTimeout(repeat, HOLD_REPEAT_MS) : null;
    };
    timer.current = setTimeout(repeat, HOLD_DELAY_MS);
  };
  const name = `Scroll tabs ${side}`;
  const marked = more && waits;
  const Icon = side === "left" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      aria-label={marked ? `${name}, a tab is waiting` : name}
      title={name}
      aria-disabled={!more}
      onPointerDown={(e) => {
        if (e.button === 0) hold();
      }}
      onPointerUp={stop}
      onPointerLeave={abandon}
      onPointerCancel={abandon}
      onBlur={stop}
      onClick={() => {
        stop();
        if (!repeated.current) onStep(side);
        repeated.current = false;
      }}
      className={`relative shrink-0 w-6 grid place-items-center transition-colors ${
        more ? "text-[#8b949e] hover:text-white hover:bg-[#21262d]" : "text-[#484f58] cursor-default"
      }`}
    >
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
      {marked && <span aria-hidden="true" data-hidden-waiting-dot className="absolute right-0.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[#d29922]" />}
    </button>
  );
};

/** Fades the strip's edge while tabs are hidden past it. */
export const TabFade = ({ side }: { side: ScrollSide }) => (
  <span
    aria-hidden="true"
    data-tab-fade={side}
    style={{ width: TAB_FADE }}
    className={`pointer-events-none absolute inset-y-0 z-10 from-[#161b22] to-transparent ${
      side === "left" ? "left-0 bg-linear-to-r" : "right-0 bg-linear-to-l"
    }`}
  />
);

/** The button that lists every tab, in the strip's order, in a menu. Choosing one brings it to the front. */
export const AllTabsButton = ({ items }: { items: readonly ContextMenuItem[] }) => (
  <MenuButton
    label="All tabs"
    name="All tabs"
    items={items}
    className="shrink-0 w-7 grid place-items-center text-[#8b949e] hover:text-white hover:bg-[#21262d] transition-colors"
  >
    <List className="w-3.5 h-3.5" aria-hidden="true" />
  </MenuButton>
);
