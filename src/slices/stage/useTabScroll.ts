import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { hiddenSide, isTabInView, moreOn, stepTarget, tabsOverflow, type ScrollSide, type StripView, type TabSpan } from "./tabScroll.ts";

/** What the stage tab bar shows of its strip's scrolling. */
interface TabScrollState {
  /** Whether the tabs don't fit, so the arrows and the All tabs button show. */
  overflow: boolean;
  /** Whether tabs are hidden past each side. */
  more: Record<ScrollSide, boolean>;
  /** Whether a tab hidden past each side waits for the operator. */
  waits: Record<ScrollSide, boolean>;
}

const FITS: TabScrollState = { overflow: false, more: { left: false, right: false }, waits: { left: false, right: false } };

const same = (a: TabScrollState, b: TabScrollState) =>
  a.overflow === b.overflow &&
  a.more.left === b.more.left &&
  a.more.right === b.more.right &&
  a.waits.left === b.waits.left &&
  a.waits.right === b.waits.right;

const viewOf = (strip: HTMLElement): StripView => ({ left: strip.scrollLeft, width: strip.clientWidth, content: strip.scrollWidth });

/** The current tab, whole: a tool's holds its Close button beside the button marked current. */
const currentTabOf = (strip: HTMLElement): Element | null =>
  [...strip.children].find((tab) => tab.matches('[aria-current="true"]') || tab.querySelector('[aria-current="true"]') !== null) ?? null;

/** Focuses the current tab when the controls that hold the focus, or whose menu does, are about to go. */
function rescueFocus(group: HTMLElement, strip: HTMLElement): void {
  const focused = document.activeElement;
  const menuId = group.querySelector('[aria-haspopup="menu"]')?.getAttribute("aria-controls");
  const onControls = group.contains(focused) && !strip.contains(focused);
  if (!onControls && !(menuId && document.getElementById(menuId)?.contains(focused))) return;
  const tab = strip.querySelector<HTMLElement>('[aria-current="true"]') ?? strip.querySelector<HTMLElement>("button");
  tab?.focus({ preventScroll: true });
}

/** Where `el` lies along the strip's content. */
function spanOf(strip: HTMLElement, el: Element): TabSpan {
  const box = el.getBoundingClientRect();
  const start = box.left - strip.getBoundingClientRect().left + strip.scrollLeft;
  return { start, end: start + box.width };
}

export interface TabScroll extends TabScrollState {
  /** The strip that scrolls, whose children are the tabs. */
  stripRef: RefObject<HTMLDivElement | null>;
  /** What holds the strip and its controls. */
  groupRef: RefObject<HTMLDivElement | null>;
  /** The empty stretch of the bar, which the tabs could still grow into. */
  spareRef: RefObject<HTMLDivElement | null>;
  /** Scrolls one tab to `side`; false when there is nothing more there. */
  step: (side: ScrollSide) => boolean;
  /** Brings the current tab back into view, for one scrolled away and chosen again. */
  reveal: () => void;
}

/**
 * Scrolls the stage tab bar's strip and measures what is hidden. The current tab, which `currentKey`
 * tells apart, is brought into view when it changes, and kept there as the bar changes size, until
 * the operator scrolls it away.
 */
export function useTabScroll(currentKey: string): TabScroll {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const groupRef = useRef<HTMLDivElement | null>(null);
  const spareRef = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState(FITS);
  // Whether the current tab is to be kept in view.
  const follow = useRef(true);
  const lastKey = useRef<string | null>(null);
  // Where a smooth scroll under way is going, so that a next step goes on from there.
  const heading = useRef<number | null>(null);

  const measure = useCallback(() => {
    const strip = stripRef.current;
    const group = groupRef.current;
    const spare = spareRef.current;
    if (!strip || !group || !spare) return;
    const overflow = tabsOverflow(strip.scrollWidth, group.getBoundingClientRect().width + spare.getBoundingClientRect().width);
    if (!overflow) {
      rescueFocus(group, strip);
      setState(FITS);
      return;
    }
    const current = currentTabOf(strip);
    if (follow.current && current && !isTabInView(spanOf(strip, current), viewOf(strip))) {
      heading.current = null;
      current.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "instant" });
    }
    const view = viewOf(strip);
    const waits = { left: false, right: false };
    for (const dot of strip.querySelectorAll("[data-waiting-dot]")) {
      const { start, end } = spanOf(strip, dot);
      const side = hiddenSide((start + end) / 2, view);
      if (side) waits[side] = true;
    }
    const next = { overflow, more: { left: moreOn("left", view), right: moreOn("right", view) }, waits };
    setState((was) => (same(was, next) ? was : next));
  }, []);

  // After every render, since any of them can add, remove or resize a tab.
  useLayoutEffect(() => {
    if (lastKey.current !== currentKey) {
      lastKey.current = currentKey;
      follow.current = true;
    }
    measure();
  });

  useEffect(() => {
    const strip = stripRef.current;
    const group = groupRef.current;
    const spare = spareRef.current;
    if (!strip || !group || !spare) return;
    const onScroll = () => {
      const current = currentTabOf(strip);
      follow.current = !current || isTabInView(spanOf(strip, current), viewOf(strip));
      measure();
    };
    const onScrollEnd = () => {
      heading.current = null;
    };
    // Turning the wheel scrolls sideways. React's onWheel is passive and can't stop the browser's own
    // scroll, so this listens directly. A sideways wheel or trackpad already scrolls the strip.
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || strip.scrollWidth <= strip.clientWidth) return;
      e.preventDefault();
      heading.current = null;
      strip.scrollBy({ left: e.deltaY, behavior: "instant" });
    };
    strip.addEventListener("scroll", onScroll);
    strip.addEventListener("scrollend", onScrollEnd);
    strip.addEventListener("wheel", onWheel, { passive: false });
    const observer = new ResizeObserver(measure);
    for (const el of [strip, group, spare]) observer.observe(el);
    return () => {
      strip.removeEventListener("scroll", onScroll);
      strip.removeEventListener("scrollend", onScrollEnd);
      strip.removeEventListener("wheel", onWheel);
      observer.disconnect();
    };
  }, [measure]);

  const step = useCallback((side: ScrollSide) => {
    const strip = stripRef.current;
    if (!strip) return false;
    const view = viewOf(strip);
    const tabs = [...strip.children].map((tab) => spanOf(strip, tab));
    const target = stepTarget(side, tabs, { ...view, left: heading.current ?? view.left });
    if (target === null) return false;
    heading.current = target;
    // Glides or jumps by the strip's own `scroll-behavior`, which follows reduced motion.
    strip.scrollTo({ left: target });
    return true;
  }, []);

  const reveal = useCallback(() => {
    follow.current = true;
    measure();
  }, [measure]);

  return { ...state, stripRef, groupRef, spareRef, step, reveal };
}
