// Reordering projects in the Projects panel (#853): the drag of a project's header row, and the
// one-place moves behind the menu and Alt+Up and Alt+Down. The drag is built on pointer events,
// not native drag and drop, which Tauri's window takes for file drops on Windows.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Project } from "../workspace/types.ts";
import { dropSlot, movedBy, movedToSlot, placeLabel } from "./projectOrder.ts";

/** How far a press must move, in px, before it is a drag and no longer a click. */
const DRAG_THRESHOLD = 4;
/** The list scrolls while the pointer is within this many px of its top or bottom edge. */
const SCROLL_EDGE = 32;
/** How far the list scrolls in one frame, in px. */
const SCROLL_STEP = 8;
/** The gap between two cards, in px: the list's `space-y-2`. The line sits in its middle. */
const CARD_GAP = 8;
const LINE_HEIGHT = 2;

/** A drag in progress. */
export interface ProjectDrag {
  path: string;
  name: string;
  /** The pointer, in the window. */
  x: number;
  y: number;
  /** Where the line that marks the drop goes, from the top of the list's content, or null where a drop changes nothing. */
  lineTop: number | null;
}

interface Press {
  pointerId: number;
  project: Project;
  x: number;
  y: number;
  dragging: boolean;
}

interface Options {
  /** The projects the list shows, in order. */
  projects: readonly Project[];
  /** Saves a new order of `projects`. Without it, nothing can be reordered. */
  onReorder?: (order: string[]) => Promise<void>;
}

export function useProjectReorder({ projects, onReorder }: Options) {
  const listRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<ProjectDrag | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [error, setError] = useState<string | null>(null);
  const press = useRef<Press | null>(null);
  /** The order a drop would save now, or null where a drop changes nothing. */
  const target = useRef<string[] | null>(null);
  /** Set when a drag ends, so the click that follows the release does not select the project. */
  const swallowClick = useRef(false);
  /** The project whose row takes focus once the list shows the new order. */
  const refocus = useRef<string | null>(null);

  const canReorder = !!onReorder && projects.length > 1;
  const paths = projects.map((p) => p.path);

  const reorder = (order: string[], moved: Project) => {
    if (!onReorder) return;
    setError(null);
    setAnnouncement(placeLabel(moved.name, order.indexOf(moved.path), order.length));
    onReorder(order).catch(() => {
      setAnnouncement("");
      setError("Couldn't save the new project order");
    });
  };

  /** Moves a project one place up (-1) or down (1). `keepFocus` gives its row focus again once it has moved. */
  const moveBy = (project: Project, delta: -1 | 1, keepFocus = false) => {
    const order = movedBy(paths, project.path, delta);
    if (!order) return;
    if (keepFocus) refocus.current = project.path;
    reorder(order, project);
  };

  // A row React moves in the document loses focus, so it is given back once the new order shows.
  useLayoutEffect(() => {
    const path = refocus.current;
    if (path === null) return;
    refocus.current = null;
    headers(listRef.current).find((el) => el.dataset.projectHeader === path)?.focus();
  }, [projects]);

  /** Works out where a drop at the pointer would land, and shows it. */
  const track = useCallback(
    (p: Press, x: number, y: number) => {
      const list = listRef.current;
      if (!list) return;
      const cards = [...list.querySelectorAll<HTMLElement>("[data-project-card]")].map((el) => el.getBoundingClientRect());
      const slot = dropSlot(cards, y);
      const order = movedToSlot(projects.map((proj) => proj.path), p.project.path, slot);
      target.current = order && contains(list.getBoundingClientRect(), x, y) ? order : null;
      let lineTop: number | null = null;
      if (target.current && cards.length > 0) {
        const edge = slot < cards.length ? cards[slot].top - CARD_GAP / 2 : cards[cards.length - 1].bottom + CARD_GAP / 2;
        lineTop = edge - LINE_HEIGHT / 2 - list.getBoundingClientRect().top + list.scrollTop;
      }
      setDrag({ path: p.project.path, name: p.project.name, x, y, lineTop });
    },
    [projects]
  );

  const end = useCallback(() => {
    press.current = null;
    target.current = null;
    setDrag(null);
  }, []);

  const dragging = drag !== null;

  // Escape cancels the drag before anything else in the window hears the key.
  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      swallowClick.current = true;
      end();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [dragging, end]);

  // While the pointer rests near the list's top or bottom edge, the list scrolls under it.
  useEffect(() => {
    if (!dragging) return;
    let frame = requestAnimationFrame(function step() {
      const list = listRef.current;
      const p = press.current;
      if (list && p) {
        const box = list.getBoundingClientRect();
        const before = list.scrollTop;
        if (p.y < box.top + SCROLL_EDGE) list.scrollTop -= SCROLL_STEP;
        else if (p.y > box.bottom - SCROLL_EDGE) list.scrollTop += SCROLL_STEP;
        if (list.scrollTop !== before) track(p, p.x, p.y);
      }
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragging, track]);

  /** The handlers a project's header row takes for the drag. */
  const headerProps = (project: Project) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      swallowClick.current = false;
      if (!canReorder || e.button !== 0) return;
      // The row's own buttons and fields keep their presses.
      if ((e.target as Element).closest("button, input, textarea")) return;
      press.current = { pointerId: e.pointerId, project, x: e.clientX, y: e.clientY, dragging: false };
      // Captured at the press, not at the first move: a quick pointer can leave the row before any
      // move reaches it, and the drag would never start.
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const p = press.current;
      if (!p || p.pointerId !== e.pointerId) return;
      if (!p.dragging) {
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_THRESHOLD) return;
        p.dragging = true;
      }
      p.x = e.clientX;
      p.y = e.clientY;
      track(p, e.clientX, e.clientY);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const p = press.current;
      if (!p || p.pointerId !== e.pointerId) return;
      const order = target.current;
      if (p.dragging) swallowClick.current = true;
      end();
      if (p.dragging && order) reorder(order, p.project);
    },
    onPointerCancel: end,
    onClickCapture: (e: { stopPropagation: () => void; preventDefault: () => void }) => {
      if (!swallowClick.current) return;
      swallowClick.current = false;
      e.stopPropagation();
      e.preventDefault();
    },
  });

  return {
    listRef,
    drag,
    canReorder,
    headerProps,
    moveBy,
    announcement,
    /** Says `text` in the panel's announcement region, in place of the last move's place. */
    announce: setAnnouncement,
    error,
    dismissError: () => setError(null),
  };
}

const headers = (list: HTMLElement | null) => [...(list?.querySelectorAll<HTMLElement>("[data-project-header]") ?? [])];

const contains = (box: DOMRect, x: number, y: number) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
