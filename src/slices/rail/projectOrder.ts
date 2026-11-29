// The project order's pure rules (#853). A list of n projects has n + 1 slots: slot i is the gap
// above the project at index i, and slot n is the gap below the last one.

/** A project card's vertical extent, in any one coordinate space shared with the pointer. */
export interface CardSpan {
  top: number;
  bottom: number;
}

/** The slot a pointer at `y` points at: the gap above the first card whose midpoint is below it. */
export function dropSlot(cards: readonly CardSpan[], y: number): number {
  const below = cards.findIndex((card) => y < (card.top + card.bottom) / 2);
  return below === -1 ? cards.length : below;
}

/** `order` with `path` dropped in `slot`, or null when that changes nothing. */
export function movedToSlot(order: readonly string[], path: string, slot: number): string[] | null {
  const from = order.indexOf(path);
  if (from === -1 || slot === from || slot === from + 1) return null;
  const rest = order.filter((p) => p !== path);
  // Taking the project out shifts every slot below it up by one.
  rest.splice(slot > from ? slot - 1 : slot, 0, path);
  return rest;
}

/** `order` with `path` moved one place up (-1) or down (1), or null at the end of the list. */
export function movedBy(order: readonly string[], path: string, delta: -1 | 1): string[] | null {
  const from = order.indexOf(path);
  const to = from + delta;
  if (from === -1 || to < 0 || to >= order.length) return null;
  const next = [...order];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** How a project's place is read out after a move: "Quay-2, 2 of 5". */
export function placeLabel(name: string, index: number, count: number): string {
  return `${name}, ${index + 1} of ${count}`;
}
